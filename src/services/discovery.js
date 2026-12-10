/**
 * Discovery: find the Jira work and Confluence pages that belong to a milestone,
 * and record HOW each item was found.
 *
 * Every item returned carries `discovery: { source, via }`:
 *   source "link"  : an explicit Jira or Confluence relationship (epic child, issue link,
 *                    Jira remote link to a page, a page that names an issue key, a page that
 *                    carries one of the epic's own labels).
 *   source "graph" : the Teamwork Graph (related work items, linked pages, goals, or the
 *                    optional persisted query).
 *
 * Reads that take one call per issue or page run while the run's time budget lasts
 * (options.budget, see budget.js) and report how much they read when it runs out.
 *   source "text"  : a plain text search. This is the weakest evidence and is only a fallback.
 *   via            : a short plain-language sentence, for example "Child of epic MKT-1".
 *
 * The first path that finds an item wins, in the order link, graph, text.
 *
 * The Atlassian reads are passed in as `ctx` so tests can replace them with fakes.
 * By default the real functions from atlassian.js and teamwork-graph.js are used.
 *
 * Canonical milestone id: `epic:KEY` (Jira epic), `page:ID` (Confluence page) or
 * `text:<normalized phrase>` when nothing better exists.
 */

import {
  findEpics,
  findPagesByLabels,
  findPagesByTitle,
  findPagesMentioningKeys,
  getEpicChildren,
  getIssue,
  getIssuesByKeys,
  getPage,
  getRemoteLinks,
  searchJira,
  searchConfluence
} from './atlassian.js';
import {
  getLinkedConfluencePages,
  getPersistedLinkedPages,
  getWorkItemGoals,
  getWorkItemHierarchy,
  pageIdFromAri
} from './teamwork-graph.js';
import { APPROVAL_STATES, BRIEFING_TITLE_PREFIX, MENTION_KEY_BATCH, MAX_POSSIBLE_MATCHES, SHARED_LABEL_CAP } from '../config.js';
import { UNLIMITED } from './budget.js';

/**
 * True for a label that never links an epic to pages: "blocked", and any approval label of any
 * team (`<team>-approved`, `-rejected`, `-pending`), which would pull in every approval page.
 * @param {string} label Lower-case label.
 * @returns {boolean}
 */
function notShared(label) {
  return label === 'blocked' || APPROVAL_STATES.some((state) => label.endsWith(`-${state}`));
}

/** The real readers. Tests pass their own object with the same names. */
export const defaultContext = Object.freeze({
  findEpics,
  findPagesByLabels,
  findPagesByTitle,
  findPagesMentioningKeys,
  getEpicChildren,
  getIssue,
  getIssuesByKeys,
  getPage,
  getRemoteLinks,
  searchJira,
  searchConfluence,
  getLinkedConfluencePages,
  getPersistedLinkedPages,
  getWorkItemGoals,
  getWorkItemHierarchy
});

/** A Jira issue key such as MKT-12. */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/i;

/**
 * Lower-case a phrase and collapse everything that is not a letter or digit into "-".
 * @param {string} text Any text.
 * @returns {string}
 */
function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Turn a milestone phrase (and optional exact key) into ONE seed to traverse from.
 *
 * - `seedKey` is an issue key (`MKT-1`) or a numeric Confluence page id. It is used as is.
 * - Otherwise Jira epics are searched by summary. One epic, or one exact name match, is the seed.
 * - If no epic matches, Confluence page titles are searched the same way.
 * - Two or more plausible seeds return `{ needsInput: 'seed', candidates }` so the agent can ask
 *   the user one clarifying question.
 * - Nothing matches: a `text:` seed, so the text fallback still runs.
 *
 * @param {string} milestone Milestone name or phrase.
 * @param {string} [seedKey] Optional exact epic key or page id.
 * @param {object} [ctx] Readers (see defaultContext).
 * @returns {Promise<{seed: object}|{needsInput: 'seed', candidates: object[]}>}
 */
/**
 * True for a briefing page this app published (its title starts with BRIEFING_TITLE_PREFIX).
 * Such a page is output, not evidence, so discovery never uses it as a seed or a source.
 * A page chosen explicitly by its id (seedKey) is still allowed: that is the user's choice.
 * @param {{title?: string}} page Normalized page.
 * @returns {boolean}
 */
export function isBriefingPage(page) {
  return String(page?.title || '').trim().toLowerCase().startsWith(BRIEFING_TITLE_PREFIX.toLowerCase());
}

export async function resolveSeed(milestone, seedKey, ctx = defaultContext) {
  const key = String(seedKey || '').trim();

  if (key && ISSUE_KEY.test(key)) {
    const issue = await ctx.getIssue(key.toUpperCase());
    if (issue) return { seed: { type: 'epic', id: `epic:${issue.key}`, key: issue.key, issue, title: issue.summary, url: issue.url } };
  }
  if (key && /^\d+$/.test(key)) {
    const page = await ctx.getPage(key);
    if (page) return { seed: { type: 'page', id: `page:${page.id}`, pageId: page.id, page, title: page.title, url: page.url } };
  }

  const wanted = String(milestone).trim().toLowerCase();
  const epics = await ctx.findEpics(milestone);
  const exactEpics = epics.filter((epic) => String(epic.summary).trim().toLowerCase() === wanted);
  const epicPick = epics.length === 1 ? epics[0] : exactEpics.length === 1 ? exactEpics[0] : null;
  if (epicPick) {
    return { seed: { type: 'epic', id: `epic:${epicPick.key}`, key: epicPick.key, issue: epicPick, title: epicPick.summary, url: epicPick.url } };
  }
  if (epics.length > 1) {
    return {
      needsInput: 'seed',
      candidates: epics.map((epic) => ({ type: 'epic', key: epic.key, title: epic.summary, url: epic.url }))
    };
  }

  const pages = (await ctx.findPagesByTitle(milestone)).filter((page) => !isBriefingPage(page));
  const exactPages = pages.filter((page) => String(page.title).trim().toLowerCase() === wanted);
  const pagePick = pages.length === 1 ? pages[0] : exactPages.length === 1 ? exactPages[0] : null;
  if (pagePick) {
    return { seed: { type: 'page', id: `page:${pagePick.id}`, pageId: pagePick.id, page: pagePick, title: pagePick.title, url: pagePick.url } };
  }
  if (pages.length > 1) {
    return {
      needsInput: 'seed',
      candidates: pages.map((page) => ({ type: 'page', pageId: page.id, title: page.title, url: page.url }))
    };
  }

  return { seed: { type: 'text', id: `text:${slug(milestone)}`, title: String(milestone) } };
}

/**
 * Pull the Confluence page id out of a link URL such as
 * `https://site.atlassian.net/wiki/spaces/MKT/pages/123456/Title`.
 * @param {string} url Link URL.
 * @returns {string|null}
 */
function pageIdFromUrl(url) {
  const match = /\/wiki\/.*?\/pages\/(\d+)/.exec(String(url));
  return match ? match[1] : null;
}

/**
 * Collect every Jira issue key written in a block of text.
 * @param {string} text Plain text.
 * @returns {string[]} Unique upper-case keys.
 */
function keysInText(text) {
  return [...new Set((String(text).match(/\b[A-Z][A-Z0-9_]+-\d+\b/g) || []))];
}

/**
 * Follow the seed through every available path and return the items found.
 *
 * Never throws for a Teamwork Graph problem. A Teamwork Graph failure, or an empty answer
 * (which can also mean a missing scope), is added to `evidenceLimitations` instead.
 * Failures of the plain Jira or Confluence reads are recorded there too, so one bad call
 * does not lose the whole briefing.
 *
 * @param {object} seed A seed from resolveSeed.
 * @param {{milestone?: string, cloudId?: string}} [options] `milestone` enables the text fallback; `cloudId` enables the Teamwork Graph.
 * @param {object} [ctx] Readers (see defaultContext).
 * @returns {Promise<{seed: object, issues: object[], pages: object[], goals: object[], possibleMatches: object[], evidenceLimitations: string[], sources: object}>}
 */
export async function discoverLinkedWork(seed, options = {}, ctx = defaultContext) {
  const issues = new Map();
  const pages = new Map();
  const goals = [];
  const limitations = [];
  const sources = { link: 'not run', graph: 'not run', text: 'not run' };
  // The run's time budget (see budget.js). Readers stop when it is used and say how much they read.
  const budget = options.budget || UNLIMITED;
  const out = () => budget.expired();
  const budgetNote = (what) => limitations.push(`${what} because the ${budget.seconds}-second time budget was used.`);

  // Weak text-only hits go here when a real seed exists (see the text fallback below).
  const textIssues = [];
  const textPages = [];
  /** Tell the briefing that a read was cut short (page limit or time budget). */
  const report = (message) => limitations.push(message);
  /** Options every paged reader gets. */
  const paged = { report, budget };
  /**
   * Add an issue unless an earlier path already found it.
   * `distance` is how far the item is from the seed (0 = the seed, 1 = one hop, 3 = text match only).
   * It is used to rank items, closest first.
   */
  const addIssue = (issue, source, via, distance) => {
    if (issue && !issues.has(issue.key)) issues.set(issue.key, { ...issue, discovery: { source, via, distance } });
  };
  /** Add a page unless an earlier path already found it. */
  const addPage = (page, source, via, distance) => {
    // The app's own briefing pages are output, not evidence (see isBriefingPage).
    if (page && !pages.has(page.id) && !isBriefingPage(page)) pages.set(page.id, { ...page, discovery: { source, via, distance } });
  };
  /** Run a read; on failure record a limitation and return the fallback. */
  const safely = async (label, run, fallback) => {
    try {
      return await run();
    } catch (error) {
      limitations.push(`${label} could not be read: ${error?.message || String(error)}`);
      return fallback;
    }
  };

  // ---- 1. Explicit links ----
  sources.link = 'checked';
  if (seed.type === 'epic') {
    addIssue(seed.issue, 'link', `Seed epic ${seed.key}`, 0);

    const children = await safely(`Children of ${seed.key}`, () => ctx.getEpicChildren(seed.key, paged), []);
    for (const child of children) addIssue(child, 'link', `Child of epic ${seed.key}`, 1);

    // One hop along issue links (blocks, relates, ...), for the seed and its children.
    const known = [seed.issue, ...children].filter(Boolean);
    const linkedKeys = new Map();
    for (const issue of known) {
      for (const link of issue.issueLinks || []) {
        for (const other of [link.inward, link.outward]) {
          if (other && !issues.has(other) && !linkedKeys.has(other)) {
            linkedKeys.set(other, `Linked from ${issue.key} (${link.relationship || link.type || 'issue link'})`);
          }
        }
      }
    }
    const linkedIssues = await safely('Linked issues', () => ctx.getIssuesByKeys([...linkedKeys.keys()], paged), []);
    for (const linked of linkedIssues) addIssue(linked, 'link', linkedKeys.get(linked.key), 2);

    // Jira remote links (smart links) that point at Confluence pages. One call per issue,
    // so they are read seed first, then children, while the time budget lasts.
    let remoteRead = 0;
    for (const issue of known) {
      if (remoteRead > 0 && out()) break;
      remoteRead += 1;
      const remoteLinks = await safely(`Remote links of ${issue.key}`, () => ctx.getRemoteLinks(issue.key), []);
      for (const remote of remoteLinks) {
        const id = pageIdFromUrl(remote.url);
        if (!id || pages.has(id)) continue;
        const page = await safely(`Page ${id}`, () => ctx.getPage(id), null);
        addPage(page, 'link', `Jira remote link on ${issue.key}`, 1);
      }
    }
    if (remoteRead < known.length) budgetNote(`Remote links were read for ${remoteRead} of ${known.length} issues`);

    // Confluence pages that name one of the issue keys in their text, in batches of keys.
    const allKeys = known.map((issue) => issue.key);
    let keysSearched = 0;
    while (keysSearched < allKeys.length) {
      if (keysSearched > 0 && out()) {
        budgetNote(`Pages were searched for mentions of ${keysSearched} of ${allKeys.length} issue keys`);
        break;
      }
      const batch = allKeys.slice(keysSearched, keysSearched + MENTION_KEY_BATCH);
      keysSearched += batch.length;
      const mentions = await safely('Pages that mention issue keys', () => ctx.findPagesMentioningKeys(batch, paged), []);
      for (const { page, key } of mentions) addPage(page, 'link', `Page mentions ${key}`, 2);
    }

    // Confluence pages that carry one of the epic's own Jira labels (a shared label is a
    // deliberate tag by a person, so it counts as a link). Approval labels are left out.
    const sharedLabels = [...new Set((seed.issue?.labels || []).map((label) => String(label).toLowerCase()))]
      .filter((label) => !notShared(label));
    const labelsUsed = sharedLabels.slice(0, SHARED_LABEL_CAP);
    if (sharedLabels.length > labelsUsed.length) {
      limitations.push(`Pages were searched for the first ${labelsUsed.length} of the ${sharedLabels.length} labels on ${seed.key}.`);
    }
    if (labelsUsed.length && out()) {
      budgetNote(`Pages with the same labels as ${seed.key} were not searched`);
    } else if (labelsUsed.length) {
      const labelled = await safely('Pages with the epic labels', () => ctx.findPagesByLabels(labelsUsed, paged), []);
      for (const { page, label } of labelled) addPage(page, 'link', `Shares the label "${label}" with ${seed.key}`, 2);
    }
  } else if (seed.type === 'page') {
    addPage(seed.page, 'link', `Seed page "${seed.title}"`, 0);
    // Issue keys written on the seed page.
    const keys = seed.page?.issueKeys || keysInText(seed.page?.text || '');
    const pageIssues = await safely('Issues named on the seed page', () => ctx.getIssuesByKeys(keys, paged), []);
    for (const issue of pageIssues) addIssue(issue, 'link', `Key ${issue.key} named on page "${seed.title}"`, 1);
  }

  // ---- 2. Teamwork Graph (best effort, never fatal) ----
  const graphFailures = [];
  let graphRows = 0;
  if (!options.cloudId) {
    sources.graph = 'skipped (no cloudId)';
    limitations.push('Teamwork Graph was not queried because the site cloud id was not provided.');
  } else {
    sources.graph = 'checked';
    const cloudId = options.cloudId;

    const graphDeps = { budget };

    // Work items related to the seed epic (parent, children, blockers, issue links). Jira is
    // then read for the new keys, so every item has the same fields and permission check.
    if (seed.type === 'epic' && seed.issue?.id) {
      const hierarchy = await ctx.getWorkItemHierarchy(`ari:cloud:jira:${cloudId}:issue/${seed.issue.id}`, graphDeps);
      if (!hierarchy.ok) graphFailures.push(`related work items: ${hierarchy.error}`);
      const nodes = hierarchy.data || [];
      graphRows += nodes.length;
      const newKeys = [...new Set(nodes.map((node) => String(node?.key || '').toUpperCase()).filter((key) => ISSUE_KEY.test(key) && !issues.has(key)))];
      if (newKeys.length) {
        const related = await safely('Work items from the Teamwork Graph', () => ctx.getIssuesByKeys(newKeys, paged), []);
        for (const item of related) addIssue(item, 'graph', `Teamwork Graph: work item related to ${seed.key}`, 1);
      }
    }

    // Pages linked from every page found so far, while the time budget lasts.
    const pageSources = [...pages.values()];
    let pagesFollowed = 0;
    for (const source of pageSources) {
      if (pagesFollowed > 0 && out()) {
        budgetNote(`Teamwork Graph page links were followed for ${pagesFollowed} of ${pageSources.length} pages`);
        break;
      }
      pagesFollowed += 1;
      const result = await ctx.getLinkedConfluencePages(`ari:cloud:confluence:${cloudId}:page/${source.id}`, graphDeps);
      if (!result.ok) { graphFailures.push(`pages linked from a page: ${result.error}`); continue; }
      for (const node of result.data || []) {
        // `id` is normally the page ARI; `pageId` is the plain id the schema also offers.
        const id = pageIdFromAri(node.id) || (/^\d+$/.test(String(node.pageId || '')) ? String(node.pageId) : null);
        graphRows += 1;
        if (!id || pages.has(id)) continue;
        const page = await safely(`Page ${id}`, () => ctx.getPage(id), null);
        addPage(page, 'graph', `Teamwork Graph: page linked from "${source.title}"`, 1);
      }
    }

    if (seed.type === 'epic' && seed.issue?.id) {
      const issueAri = `ari:cloud:jira:${cloudId}:issue/${seed.issue.id}`;

      const goalResult = await ctx.getWorkItemGoals(issueAri, graphDeps);
      if (!goalResult.ok) graphFailures.push(`goals: ${goalResult.error}`);
      for (const goal of goalResult.data || []) {
        graphRows += 1;
        goals.push({ id: goal.id || null, key: goal.key || null, name: goal.name || null, url: goal.url || null, discovery: { source: 'graph', via: `Teamwork Graph: goal linked to ${seed.key}` } });
      }

      // Optional persisted query: Confluence pages linked to the epic (needs manual registration).
      const persisted = await ctx.getPersistedLinkedPages(issueAri, graphDeps);
      if (!persisted.ok) graphFailures.push(`persisted query: ${persisted.error}`);
      for (const ari of persisted.data || []) {
        const id = pageIdFromAri(ari);
        if (!id) continue;
        graphRows += 1;
        if (pages.has(id)) continue;
        const page = await safely(`Page ${id}`, () => ctx.getPage(id), null);
        addPage(page, 'graph', `Teamwork Graph persisted query: page linked to ${seed.key}`, 1);
      }
    }

    if (graphFailures.length) {
      limitations.push(`Teamwork Graph unavailable or incomplete: ${[...new Set(graphFailures)].join(' | ')}`);
    } else if (graphRows === 0) {
      // Empty can mean "nothing linked" or "scope not granted". We cannot tell the two apart.
      limitations.push('Teamwork Graph returned no results. This can also mean the graph scopes were not granted or the preview API is unavailable.');
    }
  }

  // ---- 3. Text search, labelled as the weakest evidence ----
  // With a real seed (an epic or page) a text-only hit is only a POSSIBLE match: it is listed
  // separately and is NOT counted in the Green/Amber/Red sections. With no seed, text is all we have.
  const phrase = options.milestone || seed.title;
  const textIsWeak = seed.type !== 'text';
  if (phrase && textIsWeak && out()) {
    // With a real seed, text hits are only possible matches, so they are the first thing to drop.
    sources.text = 'skipped (time budget)';
    budgetNote('The text search for possible matches did not run');
  } else if (phrase) {
    sources.text = 'checked';
    const foundIssues = await safely('Jira text search', () => ctx.searchJira(phrase, paged), []);
    for (const issue of foundIssues) {
      if (issues.has(issue.key)) continue;
      const tagged = { ...issue, discovery: { source: 'text', via: `Text match for "${phrase}"`, distance: 3 } };
      if (textIsWeak) textIssues.push(tagged);
      else issues.set(issue.key, tagged);
    }
    const foundPages = await safely('Confluence text search', () => ctx.searchConfluence(phrase, paged), []);
    for (const page of foundPages) {
      if (pages.has(page.id) || isBriefingPage(page)) continue;
      const tagged = { ...page, discovery: { source: 'text', via: `Text match for "${phrase}"`, distance: 3 } };
      if (textIsWeak) textPages.push(tagged);
      else pages.set(page.id, tagged);
    }
  }
  const possibleMatches = [
    ...textIssues.map((issue) => ({ type: 'issue', key: issue.key, title: issue.summary, url: issue.url, via: issue.discovery.via })),
    ...textPages.map((page) => ({ type: 'page', key: page.id, title: page.title, url: page.url, via: page.discovery.via }))
  ];
  if (possibleMatches.length > MAX_POSSIBLE_MATCHES) {
    limitations.push(`${possibleMatches.length - MAX_POSSIBLE_MATCHES} more possible matches (text-only hits) are not listed.`);
  }
  // A page body is never kept in full. Tell the reader when only an excerpt was used.
  const shortened = [...pages.values()].filter((page) => page.truncated).length;
  if (shortened) {
    limitations.push(`${shortened} Confluence page(s) were longer than the excerpt limit; only a bounded excerpt of each was read. Approval decisions use page labels first.`);
  }  return {
    seed,
    issues: [...issues.values()],
    pages: [...pages.values()],
    goals,
    possibleMatches: possibleMatches.slice(0, MAX_POSSIBLE_MATCHES),
    evidenceLimitations: limitations,
    sources
  };
}
