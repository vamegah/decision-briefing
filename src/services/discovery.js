/**
 * Discovery: find the Jira work and Confluence pages that belong to a milestone,
 * and record HOW each item was found.
 *
 * Every item returned carries `discovery: { source, via }`:
 *   source "link"  : an explicit Jira or Confluence relationship (epic child, issue link,
 *                    Jira remote link to a page, a page that names an issue key).
 *   source "graph" : the Teamwork Graph (curated queries or the optional persisted query).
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
  pageIdFromAri
} from './teamwork-graph.js';
import { REMOTE_LINK_ISSUE_CAP, MENTION_KEY_CAP } from '../config.js';

/** The real readers. Tests pass their own object with the same names. */
export const defaultContext = Object.freeze({
  findEpics,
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
  getWorkItemGoals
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

  const pages = await ctx.findPagesByTitle(milestone);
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
 * @returns {Promise<{seed: object, issues: object[], pages: object[], goals: object[], evidenceLimitations: string[], sources: object}>}
 */
export async function discoverLinkedWork(seed, options = {}, ctx = defaultContext) {
  const issues = new Map();
  const pages = new Map();
  const goals = [];
  const limitations = [];
  const sources = { link: 'not run', graph: 'not run', text: 'not run' };

  /** Add an issue unless an earlier path already found it. */
  const addIssue = (issue, source, via) => {
    if (issue && !issues.has(issue.key)) issues.set(issue.key, { ...issue, discovery: { source, via } });
  };
  /** Add a page unless an earlier path already found it. */
  const addPage = (page, source, via) => {
    if (page && !pages.has(page.id)) pages.set(page.id, { ...page, discovery: { source, via } });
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
    addIssue(seed.issue, 'link', `Seed epic ${seed.key}`);

    const children = await safely(`Children of ${seed.key}`, () => ctx.getEpicChildren(seed.key), []);
    for (const child of children) addIssue(child, 'link', `Child of epic ${seed.key}`);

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
    const linkedIssues = await safely('Linked issues', () => ctx.getIssuesByKeys([...linkedKeys.keys()]), []);
    for (const linked of linkedIssues) addIssue(linked, 'link', linkedKeys.get(linked.key));

    // Jira remote links (smart links) that point at Confluence pages.
    const linkSources = known.slice(0, REMOTE_LINK_ISSUE_CAP);
    if (known.length > linkSources.length) {
      limitations.push(`Remote links were read for the first ${linkSources.length} of ${known.length} issues.`);
    }
    for (const issue of linkSources) {
      const remoteLinks = await safely(`Remote links of ${issue.key}`, () => ctx.getRemoteLinks(issue.key), []);
      for (const remote of remoteLinks) {
        const id = pageIdFromUrl(remote.url);
        if (!id || pages.has(id)) continue;
        const page = await safely(`Page ${id}`, () => ctx.getPage(id), null);
        addPage(page, 'link', `Jira remote link on ${issue.key}`);
      }
    }

    // Confluence pages that name one of the issue keys in their text.
    const mentionKeys = known.map((issue) => issue.key).slice(0, MENTION_KEY_CAP);
    const mentions = await safely('Pages that mention issue keys', () => ctx.findPagesMentioningKeys(mentionKeys), []);
    for (const { page, key } of mentions) addPage(page, 'link', `Page mentions ${key}`);
  } else if (seed.type === 'page') {
    addPage(seed.page, 'link', `Seed page "${seed.title}"`);
    // Issue keys written on the seed page.
    const keys = keysInText(seed.page?.text || '');
    const pageIssues = await safely('Issues named on the seed page', () => ctx.getIssuesByKeys(keys), []);
    for (const issue of pageIssues) addIssue(issue, 'link', `Key ${issue.key} named on page "${seed.title}"`);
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

    // Pages linked from the seed page and from pages found through remote links (capped at 5).
    const pageSources = [...pages.values()].slice(0, 5);
    for (const source of pageSources) {
      const result = await ctx.getLinkedConfluencePages(`ari:cloud:confluence:${cloudId}:page/${source.id}`);
      if (!result.ok) { graphFailures.push(result.error); continue; }
      for (const node of result.data || []) {
        const id = pageIdFromAri(node.id);
        graphRows += 1;
        if (!id || pages.has(id)) continue;
        const page = await safely(`Page ${id}`, () => ctx.getPage(id), null);
        addPage(page, 'graph', `Teamwork Graph: page linked from "${source.title}"`);
      }
    }

    if (seed.type === 'epic' && seed.issue?.id) {
      const issueAri = `ari:cloud:jira:${cloudId}:issue/${seed.issue.id}`;

      const goalResult = await ctx.getWorkItemGoals(issueAri);
      if (!goalResult.ok) graphFailures.push(goalResult.error);
      for (const goal of goalResult.data || []) {
        graphRows += 1;
        goals.push({ id: goal.id || null, name: goal.name || null, discovery: { source: 'graph', via: `Teamwork Graph: goal linked to ${seed.key}` } });
      }

      // Optional persisted query: Confluence pages linked to the epic (needs manual registration).
      const persisted = await ctx.getPersistedLinkedPages(issueAri);
      if (!persisted.ok) graphFailures.push(persisted.error);
      for (const ari of persisted.data || []) {
        const id = pageIdFromAri(ari);
        if (!id) continue;
        graphRows += 1;
        if (pages.has(id)) continue;
        const page = await safely(`Page ${id}`, () => ctx.getPage(id), null);
        addPage(page, 'graph', `Teamwork Graph persisted query: page linked to ${seed.key}`);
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
  const phrase = options.milestone || seed.title;
  if (phrase) {
    sources.text = 'checked';
    const textIssues = await safely('Jira text search', () => ctx.searchJira(phrase), []);
    for (const issue of textIssues) addIssue(issue, 'text', `Text match for "${phrase}"`);
    const textPages = await safely('Confluence text search', () => ctx.searchConfluence(phrase), []);
    for (const page of textPages) addPage(page, 'text', `Text match for "${phrase}"`);
  }

  return {
    seed,
    issues: [...issues.values()],
    pages: [...pages.values()],
    goals,
    evidenceLimitations: limitations,
    sources
  };
}
