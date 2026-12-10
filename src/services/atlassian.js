import api, { route } from '@forge/api';
import {
  JIRA_PAGE_SIZE,
  JIRA_PAGE_CAP,
  CONFLUENCE_PAGE_SIZE,
  CONFLUENCE_PAGE_CAP,
  EXCERPT_CHARS,
  PAGE_KEY_CAP,
  CHANGELOG_ENTRY_CAP,
  PAGE_UPDATE_RETRIES
} from '../config.js';
import { UNLIMITED } from './budget.js';
const JIRA_FIELDS = ['summary', 'status', 'priority', 'assignee', 'duedate', 'labels', 'issuetype', 'parent', 'issuelinks', 'updated', 'created'];
/**
 * Escape backslashes and double quotes so user text is safe inside a JQL string.
 * @param {string} value Raw text.
 * @returns {string} Escaped text.
 */
function escapeJql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
/**
 * Escape backslashes and double quotes so user text is safe inside a CQL string.
 * @param {string} value Raw text.
 * @returns {string} Escaped text.
 */
function escapeCql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
/**
 * Read a fetch response as JSON and throw a readable error when the call failed.
 * The thrown error carries the HTTP status in `error.status` so callers can react to 404 or 409.
 * @param {Response} response Response from requestJira or requestConfluence.
 * @param {string} label Short name of the call, used in the error message.
 * @returns {Promise<object>} Parsed JSON body ({} when empty).
 */
async function readJson(response, label) {
  const body = await response.text();
  if (!response.ok) {
    const error = new Error(`${label} failed (${response.status}): ${body.slice(0, 500)}`);
    error.status = response.status;
    throw error;
  }
  return body ? JSON.parse(body) : {};
}
/**
 * Run a JQL search and follow Jira's `nextPageToken` until every issue is read.
 *
 * Jira's enhanced search (GET /rest/api/3/search/jql) returns one page of issues plus a
 * `nextPageToken` while more pages exist (and `isLast: true` on the final page).
 * We follow it up to JIRA_PAGE_CAP pages. If the cap (or `maxIssues`) stops us while more issues
 * exist, that is reported through `report` so the briefing can say the list is incomplete.
 *
 * @param {string} jql The JQL query.
 * @param {{maxIssues?: number, report?: function(string): void, label?: string}} [options]
 *   `maxIssues` stops early (used for small lookups); `report` receives truncation messages;
 *   `label` names the search in those messages.
 * @returns {Promise<object[]>} Raw Jira issues from all pages.
 */
async function runJiraSearch(jql, { maxIssues = Infinity, report, label = 'Jira search', budget = UNLIMITED } = {}) {
  const issues = [];
  let nextPageToken = null;
  let pages = 0;
  do {
    // The first page is always read; further pages only while the time budget lasts.
    if (pages > 0 && budget.expired()) {
      if (report) report(`${label}: stopped after ${issues.length} issues because the ${budget.seconds}-second time budget was used; more issues exist and are not included.`);
      return issues;
    }
    const pageSize = Math.min(JIRA_PAGE_SIZE, maxIssues - issues.length);
    // Forge only sends requests whose URL was built with the `route` tag (a plain string is
    // refused with "You must create your route using the 'route' export"). `route` also
    // URL-encodes every value placed after the "?", so the JQL and the token are not encoded here.
    const fields = JIRA_FIELDS.join(',');
    const path = nextPageToken
      ? route`/rest/api/3/search/jql?jql=${jql}&maxResults=${pageSize}&fields=${fields}&nextPageToken=${nextPageToken}`
      : route`/rest/api/3/search/jql?jql=${jql}&maxResults=${pageSize}&fields=${fields}`;
    const response = await api.asUser().requestJira(path, { headers: { Accept: 'application/json' } });
    const data = await readJson(response, label);
    issues.push(...(data.issues || []));
    pages += 1;
    nextPageToken = data.isLast === true ? null : data.nextPageToken || null;
  } while (nextPageToken && pages < JIRA_PAGE_CAP && issues.length < maxIssues);
  // A token left over means Jira has more issues than we were willing to read.
  if (nextPageToken && report) {
    report(`${label}: stopped after ${issues.length} issues because of the page limit; more issues exist and are not included.`);
  }
  return issues;
}
/**
 * Find Jira issues whose text matches the milestone and add the children of any matching epics.
 * This is the weakest discovery path ("text"), so it is capped at two pages.
 * @param {string} milestone Milestone name or phrase.
 * @param {{report?: function(string): void}} [options] `report` receives truncation messages.
 * @returns {Promise<object[]>} Normalized, de-duplicated issues.
 */
export async function searchJira(milestone, { report, budget } = {}) {
  const phrase = escapeJql(milestone);
  const cap = JIRA_PAGE_SIZE * 2;
  const initial = await runJiraSearch(`text ~ "${phrase}" ORDER BY updated DESC`, { maxIssues: cap, report, budget, label: 'Jira text search' });
  const epicKeys = initial
    .filter((issue) => /epic/i.test(issue.fields?.issuetype?.name || ''))
    .map((issue) => issue.key)
    .filter(Boolean);
  let children = [];
  if (epicKeys.length) {
    const parentJql = `parent in (${epicKeys.join(',')}) ORDER BY updated DESC`;
    children = await runJiraSearch(parentJql, { maxIssues: cap, report, budget, label: 'Jira epic children (text match)' }).catch((error) => {
      console.warn(`Could not expand epic children: ${error.message}`);
      return [];
    });
  }
  const unique = new Map([...initial, ...children].map((issue) => [issue.key, issue]));
  return [...unique.values()].map(normalizeIssue);
}
/**
 * List the issues that block this one, and say whether each blocker is finished.
 * A Jira issue link has a direction. For the standard "Blocks" link type the
 * `inwardIssue` is the issue that blocks us (the link reads "is blocked by").
 * Jira embeds the linked issue's status, including `statusCategory`, in the link.
 * If the category is missing we cannot prove the blocker is finished, so
 * `resolved` is false (the safe choice: the blocker still counts).
 * @param {object[]} links Raw `fields.issuelinks` from Jira.
 * @returns {{key: string, resolved: boolean}[]}
 */
function extractBlockers(links) {
  return links
    .filter((link) => link.inwardIssue && /blocked by|depends on|is required by/i.test(link.type?.inward || ''))
    .map((link) => ({
      key: link.inwardIssue.key,
      resolved: link.inwardIssue.fields?.status?.statusCategory?.key === 'done'
    }));
}
/**
 * Turn a raw Jira issue into the flat shape the rest of the app uses.
 * @param {object} issue Raw Jira issue.
 * @returns {object} Normalized issue.
 */
function normalizeIssue(issue) {
  const fields = issue.fields || {};
  const baseUrl = issue.self ? new URL(issue.self).origin : '';
  return {
    id: issue.id,
    key: issue.key,
    summary: fields.summary || '(No summary)',
    status: fields.status?.name || 'Unknown',
    priority: fields.priority?.name || 'Unknown',
    assignee: fields.assignee?.displayName || null,
    // The account id is what the saved snapshot keeps (never the name); see history.js.
    assigneeId: fields.assignee?.accountId || null,
    dueDate: fields.duedate || null,
    labels: fields.labels || [],
    issueType: fields.issuetype?.name || 'Issue',
    parentKey: fields.parent?.key || null,
    issueLinks: (fields.issuelinks || []).map((link) => ({
      type: link.type?.name,
      relationship: link.inwardIssue ? link.type?.inward : link.type?.outward,
      inward: link.inwardIssue?.key,
      outward: link.outwardIssue?.key
    })),
    statusCategory: fields.status?.statusCategory?.key || null,
    blockedByKeys: extractBlockers(fields.issuelinks || []),
    updated: fields.updated || null,
    created: fields.created || null,
    url: baseUrl ? `${baseUrl}/browse/${issue.key}` : null
  };
}
/** The Confluence fields every page read asks for (body, version, space and labels). */
const PAGE_EXPAND = 'body.storage,version,space,metadata.labels';
/**
 * Run a Confluence CQL search and follow the pagination.
 *
 * Confluence's content search returns `results` plus `_links.next` while more pages exist.
 * We move forward with the `start` offset and stop at CONFLUENCE_PAGE_CAP pages. If the cap
 * stops us while a next link exists, that is reported through `report`.
 *
 * @param {string} cql The CQL query.
 * @param {{maxPages?: number, report?: function(string): void, label?: string}} [options]
 * @returns {Promise<object[]>} Normalized pages (bounded excerpt only, never the full body).
 */
async function runConfluenceSearch(cql, { maxPages = CONFLUENCE_PAGE_CAP, report, label = 'Confluence search', budget = UNLIMITED } = {}) {
  const pages = [];
  let start = 0;
  let fetchedPages = 0;
  let hasNext = false;
  do {
    if (fetchedPages > 0 && budget.expired()) {
      if (report) report(`${label}: stopped after ${pages.length} pages because the ${budget.seconds}-second time budget was used; more pages exist and are not included.`);
      return pages;
    }
    // Built with `route` for the same reason as the Jira search; `route` encodes the CQL.
    const path = route`/wiki/rest/api/content/search?cql=${cql}&limit=${CONFLUENCE_PAGE_SIZE}&start=${start}&expand=${PAGE_EXPAND}`;
    const response = await api.asUser().requestConfluence(path, { headers: { Accept: 'application/json' } });
    const data = await readJson(response, label);
    const results = data.results || [];
    pages.push(...results.map(normalizePage));
    fetchedPages += 1;
    start += results.length;
    hasNext = Boolean(data._links?.next) && results.length > 0;
  } while (hasNext && fetchedPages < maxPages);
  if (hasNext && report) {
    report(`${label}: stopped after ${pages.length} pages because of the page limit; more pages exist and are not included.`);
  }
  return pages;
}
/**
 * Find current Confluence pages whose text matches the milestone (weak "text" evidence), with labels.
 * @param {string} milestone Milestone name or phrase.
 * @param {{report?: function(string): void}} [options] `report` receives truncation messages.
 * @returns {Promise<object[]>} Normalized pages (labels, version, editor and a bounded excerpt).
 */
// Note for every CQL query below: CQL has no `status` field (Confluence answers 400
// "No field exists with the name: 'status'"), and a CQL content search returns only
// current, published pages by default, so no status condition is needed.
export async function searchConfluence(milestone, { report, budget } = {}) {
  const cql = `type = page AND text ~ "${escapeCql(milestone)}" ORDER BY lastmodified DESC`;
  return runConfluenceSearch(cql, { maxPages: 2, report, budget, label: 'Confluence text search' });
}
/**
 * Collect every Jira issue key (such as MKT-12) written in a block of text.
 * @param {string} text Plain text.
 * @returns {string[]} Unique upper-case keys, at most PAGE_KEY_CAP.
 */
function findIssueKeys(text) {
  const keys = new Set((String(text).match(/\b[A-Z][A-Z0-9_]+-\d+\b/g) || []));
  return [...keys].slice(0, PAGE_KEY_CAP);
}
/**
 * Shrink a page's plain text to a short excerpt, so we never hold or send a whole page body.
 * Sentences about approvals (legal, finance, approved, rejected, pending...) come first because
 * they are the evidence we need. If none exist, the start of the page is used.
 * @param {string} text Plain text of the whole page.
 * @returns {string} At most EXCERPT_CHARS characters.
 */
function buildExcerpt(text) {
  if (text.length <= EXCERPT_CHARS) return text;
  const relevant = /\b(legal|privacy|compliance|regulatory|counsel|finance|budget|funding|approv\w*|reject\w*|declin\w*|pending|sign-?off|blocked)\b/i;
  const sentences = text.split(/(?<=[.!?])\s+/).filter((sentence) => relevant.test(sentence));
  const picked = sentences.length ? sentences.join(' ') : text;
  return picked.slice(0, EXCERPT_CHARS);
}
/**
 * Turn a raw Confluence page into the flat shape the rest of the app uses.
 * Labels are read from `metadata.labels`. The version number, last editor and
 * edit time are kept as "observed" evidence for approvals, because Confluence
 * does not say who added a label.
 *
 * The full body is NOT kept. We keep `text` (a bounded excerpt, see buildExcerpt), the issue keys
 * named on the page, the original length (`bodyChars`) and `truncated` (true when text was shortened).
 * @param {object} page Raw Confluence content object.
 * @returns {object} Normalized page.
 */
export function normalizePage(page) {
  const labels = page.metadata?.labels?.results?.map((label) => label.name) || [];
  const fullText = stripHtml(page.body?.storage?.value || '');
  const text = buildExcerpt(fullText);
  return {
    id: page.id,
    title: page.title,
    spaceKey: page.space?.key,
    labels,
    text,
    issueKeys: findIssueKeys(fullText),
    bodyChars: fullText.length,
    truncated: fullText.length > text.length,
    version: page.version?.number ?? null,
    lastEditor: page.version?.by?.displayName || null,
    // The account id is kept when no name is available (pages read through v2): the briefing
    // page shows it as a Confluence user mention, which Confluence renders as the current name.
    lastEditorId: page.version?.by?.accountId || null,
    changedAt: page.version?.when || null,
    owner: page.version?.by?.displayName || null,
    url: page._links?.webui ? `${page._links.base || ''}${page._links.webui}` : null
  };
}
/**
 * Turn a Confluence v2 page (GET /wiki/api/v2/pages/{id}) into the v1 search-result shape
 * that normalizePage reads, so every page goes through one normalizer.
 * v2 gives the editor only as an account id, not a name, so lastEditor stays empty for
 * pages read this way (pages found by CQL search still carry the name).
 * @param {object} page Raw v2 page.
 * @returns {object} v1-shaped page.
 */
export function fromV2Page(page) {
  return {
    id: page.id,
    title: page.title,
    version: { number: page.version?.number ?? null, when: page.version?.createdAt || null, by: page.version?.authorId ? { accountId: page.version.authorId } : null },
    metadata: { labels: { results: page.labels?.results || [] } },
    body: { storage: { value: page.body?.storage?.value || '' } },
    _links: { base: page._links?.base, webui: page._links?.webui }
  };
}

/**
 * The browser URL of a page returned by Confluence v2. v2 links are relative to /wiki
 * ("/spaces/LD/pages/123/Title"); `_links.base` ("https://site.atlassian.net/wiki") is
 * added when Confluence sends it, otherwise the link is returned as a same-site /wiki path.
 * @param {{_links?: {base?: string, webui?: string}}} page Raw page.
 * @returns {string|null}
 */
export function pageWebUrl(page) {
  const webui = page?._links?.webui;
  if (typeof webui !== 'string' || !webui.startsWith('/')) return null;
  const base = page._links.base;
  if (typeof base === 'string' && /^https:\/\//.test(base)) return `${base.replace(/\/+$/, '')}${webui}`;
  return webui.startsWith('/wiki/') ? webui : `/wiki${webui}`;
}

/**
 * Read one Confluence page by id, with labels, version and a bounded excerpt.
 * Uses the v2 API: Atlassian removed GET /wiki/rest/api/content/{id} for app tokens
 * (it answers 410 "This deprecated endpoint has been removed").
 * @param {string} pageId Numeric page id.
 * @returns {Promise<object|null>} Normalized page, or null when it is not found or not visible.
 */
export async function getPage(pageId) {
  if (!/^\d+$/.test(String(pageId))) return null;
  const response = await api.asUser().requestConfluence(
    route`/wiki/api/v2/pages/${String(pageId)}?body-format=storage&include-labels=true&include-version=true`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404 || response.status === 403) return null;
  return normalizePage(fromV2Page(await readJson(response, `Confluence page ${pageId}`)));
}
/**
 * Find current Confluence pages whose TITLE matches a phrase (used to pick a seed page).
 * @param {string} phrase Title text.
 * @param {number} [limit=5] Maximum pages.
 * @returns {Promise<object[]>} Normalized pages.
 */
export async function findPagesByTitle(phrase, limit = 5) {
  const cql = `type = page AND title ~ "${escapeCql(phrase)}" ORDER BY lastmodified DESC`;
  const pages = await runConfluenceSearch(cql, { maxPages: 1, label: 'Confluence title search' });
  return pages.slice(0, limit);
}
/**
 * Find current Confluence pages whose text mentions any of the given Jira keys.
 * @param {string[]} keys Issue keys such as "MKT-1". Anything that is not a valid key is ignored.
 * @param {{report?: function(string): void}} [options] `report` receives truncation messages.
 * @returns {Promise<{page: object, key: string}[]>} Each page with the first key it mentions.
 */
export async function findPagesMentioningKeys(keys, { report, budget } = {}) {
  const valid = keys.filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/i.test(key));
  if (!valid.length) return [];
  const cql = `type = page AND (${valid.map((key) => `text ~ "${key}"`).join(' OR ')}) ORDER BY lastmodified DESC`;
  const pages = await runConfluenceSearch(cql, { maxPages: 2, report, budget, label: 'Confluence mention search' });
  return pages.map((page) => {
    const named = new Set(page.issueKeys.map((key) => key.toUpperCase()));
    return { page, key: valid.find((key) => named.has(key.toUpperCase())) || valid[0] };
  });
}
/**
 * Find current Confluence pages that carry any of the given labels (CQL `label in (...)`).
 * Confluence stores labels in lower case, so the labels are lower-cased first. A label with a
 * space or quote is not a valid Confluence label and is ignored.
 * @param {string[]} labels Label names, for example the labels of a Jira epic.
 * @param {{report?: function(string): void, budget?: object}} [options] `report` receives truncation messages.
 * @returns {Promise<{page: object, label: string}[]>} Each page with the first given label it carries.
 */
export async function findPagesByLabels(labels, { report, budget } = {}) {
  const valid = [...new Set(labels.map((label) => String(label).trim().toLowerCase()).filter((label) => /^[^\s"\\]+$/.test(label)))];
  if (!valid.length) return [];
  const cql = `type = page AND label in (${valid.map((label) => `"${escapeCql(label)}"`).join(',')}) ORDER BY lastmodified DESC`;
  const pages = await runConfluenceSearch(cql, { maxPages: 2, report, budget, label: 'Confluence label search' });
  return pages.map((page) => {
    const carried = new Set(page.labels.map((label) => String(label).toLowerCase()));
    return { page, label: valid.find((label) => carried.has(label)) || valid[0] };
  });
}
/**
 * Read one Jira issue by key. Returns null when it does not exist or the app cannot see it.
 * @param {string} key Issue key.
 * @returns {Promise<object|null>} Normalized issue.
 */
export async function getIssue(key) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(String(key))) return null;
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${String(key)}?fields=${JIRA_FIELDS.join(',')}`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404 || response.status === 403) return null;
  return normalizeIssue(await readJson(response, `Jira issue ${key}`));
}
/**
 * Find Jira epics whose summary contains the phrase (used to pick a seed epic).
 * @param {string} phrase Epic summary text.
 * @param {number} [maxResults=5] Maximum epics.
 * @returns {Promise<object[]>} Normalized issues.
 */
export async function findEpics(phrase, maxResults = 5) {
  const raw = await runJiraSearch(`issuetype = Epic AND summary ~ "${escapeJql(phrase)}" ORDER BY updated DESC`, { maxIssues: maxResults, label: 'Jira epic search' });
  return raw.map(normalizeIssue);
}
/**
 * Read ALL child issues of an epic (issues whose `parent` is the epic), page by page.
 * @param {string} epicKey Epic key.
 * @param {{report?: function(string): void}} [options] `report` receives a message when the page limit cuts the list short.
 * @returns {Promise<object[]>} Normalized issues.
 */
export async function getEpicChildren(epicKey, { report, budget } = {}) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(String(epicKey))) return [];
  const raw = await runJiraSearch(`parent = ${epicKey} ORDER BY updated DESC`, { report, budget, label: `Children of ${epicKey}` });
  return raw.map(normalizeIssue);
}
/**
 * Read several issues by key (paged, so any number of keys works).
 * @param {string[]} keys Issue keys. Invalid keys are ignored.
 * @param {{report?: function(string): void}} [options] `report` receives truncation messages.
 * @returns {Promise<object[]>} Normalized issues.
 */
export async function getIssuesByKeys(keys, { report, budget } = {}) {
  const valid = [...new Set(keys.filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/i.test(key)))];
  if (!valid.length) return [];
  const raw = await runJiraSearch(`key in (${valid.join(',')}) ORDER BY updated DESC`, { report, budget, label: 'Linked issues' });
  return raw.map(normalizeIssue);
}
/**
 * Read the remote links of a Jira issue. A Confluence page pasted into an issue
 * as a smart link or "Web link" is stored here.
 * Jira endpoint: GET /rest/api/3/issue/{issueIdOrKey}/remotelink.
 * @param {string} key Issue key.
 * @returns {Promise<{url: string, title: string}[]>}
 */
export async function getRemoteLinks(key) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(String(key))) return [];
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${String(key)}/remotelink`, { headers: { Accept: 'application/json' } });
  const links = await readJson(response, `Jira remote links ${key}`);
  return (Array.isArray(links) ? links : [])
    .map((link) => ({ url: link.object?.url || '', title: link.object?.title || '' }))
    .filter((link) => link.url);
}
/**
 * Add (or refresh) a link on a Jira issue to the briefing page, so people find the briefing from
 * the epic. POST /rest/api/3/issue/{key}/remotelink with a fixed `globalId` per page: Jira then
 * updates the existing link instead of adding a second one on every publish. Runs as the user,
 * so it needs that user's permission to link issues (write:jira-work scope).
 * @param {{issueKey: string, pageId: string, pageUrl: string, title: string}} args The epic and the published page.
 * @returns {Promise<{id: number|null}>} The remote link id.
 */
export async function linkBriefingToIssue({ issueKey, pageId, pageUrl, title }) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(String(issueKey))) throw new Error(`"${String(issueKey).slice(0, 20)}" is not a Jira issue key.`);
  if (!/^https:\/\//.test(String(pageUrl))) throw new Error('The briefing page has no absolute URL to link to.');
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${String(issueKey)}/remotelink`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      globalId: `decision-briefing:confluence-page:${String(pageId)}`,
      relationship: 'Decision briefing',
      object: { url: pageUrl, title, summary: 'Green, Amber and Red briefing published by Decision Briefing Agent' }
    })
  });
  const data = await readJson(response, `Jira remote link on ${issueKey}`);
  return { id: data?.id ?? null };
}
/**
 * Remove tags and common entities from Confluence storage HTML to get plain text.
 * @param {string} html Storage-format HTML.
 * @returns {string} Plain text.
 */
function stripHtml(html) {
  return String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
/**
 * Fetch the most recent changelog entries of a Jira issue, as structured data.
 * Each entry says who changed what, from which value to which value, and when, so the briefing
 * can write a plain sentence such as "Moved from In Review to Blocked on 3 Dec by Dana".
 * @param {string} key Issue key, for example "PROJ-12".
 * @param {{since?: Date}} [options] When given, only entries created at or after this moment are kept.
 * @returns {Promise<{key: string, at: string, author: string, items: {field: string, from: string|null, to: string|null}[]}[]>}
 *   At most CHANGELOG_ENTRY_CAP entries, oldest first.
 */
export async function getIssueChangelog(key, { since } = {}) {
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?expand=changelog&fields=summary,status,updated`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, `Jira issue ${key}`);
  const histories = (data.changelog?.histories || []).filter((history) => !since || new Date(history.created) >= since);
  histories.sort((a, b) => String(a.created).localeCompare(String(b.created)));
  return histories.slice(-CHANGELOG_ENTRY_CAP).map((history) => ({
    key,
    at: history.created,
    author: history.author?.displayName || 'Unknown',
    items: (history.items || []).map((item) => ({ field: item.field, from: item.fromString || null, to: item.toString || null }))
  }));
}
/**
 * Look up a space's numeric id from its key. Confluence v2 creates pages by space id.
 * @param {string} spaceKey Space key, for example "LD".
 * @returns {Promise<string>} The space id.
 * @throws {Error} With status 404 when the space does not exist or the user cannot see it.
 */
export async function getSpaceId(spaceKey) {
  const key = String(spaceKey || '').trim();
  const data = await readJson(
    await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${key}&limit=1`, { headers: { Accept: 'application/json' } }),
    `Confluence space ${key}`
  );
  const id = data?.results?.[0]?.id;
  if (!id) {
    const error = new Error(`Confluence space "${key}" was not found, or you do not have permission to see it.`);
    error.status = 404;
    throw error;
  }
  return String(id);
}

/**
 * Find the current page with an exact title in a space (GET /wiki/api/v2/pages?space-id=&title=).
 * Confluence allows one page per title in a space, so there is at most one.
 * @param {{spaceKey: string, title: string}} args Space key and exact title.
 * @returns {Promise<{id: string, title: string}|null>} The page, or null when there is none or it is not visible.
 */
export async function findPageInSpace({ spaceKey, title }) {
  const spaceId = await getSpaceId(spaceKey);
  const data = await readJson(
    await api.asUser().requestConfluence(route`/wiki/api/v2/pages?space-id=${spaceId}&title=${String(title)}&status=current&limit=1`, { headers: { Accept: 'application/json' } }),
    'Confluence page lookup by title'
  );
  const page = data?.results?.[0];
  return page?.id ? { id: String(page.id), title: page.title } : null;
}

/**
 * Create a published Confluence page in storage format (POST /wiki/api/v2/pages).
 * The v1 endpoint (POST /wiki/rest/api/content) answers 410 for app tokens.
 * @param {{spaceKey: string, title: string, html: string, parentPageId?: string}} args Page details.
 * @returns {Promise<object>} The created page as returned by Confluence (v2 shape).
 */
export async function createConfluencePage({ spaceKey, title, html, parentPageId }) {
  const body = {
    spaceId: await getSpaceId(spaceKey),
    status: 'current',
    title,
    body: { representation: 'storage', value: html }
  };
  if (parentPageId) body.parentId = String(parentPageId);
  const response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return readJson(response, 'Confluence page creation');
}

/**
 * Update an existing Confluence page in place (same page id, new version).
 *
 * Confluence requires the new body to carry `version.number` = current version + 1
 * (PUT /wiki/api/v2/pages/{id}; the v1 endpoint answers 410 for app tokens). If someone
 * edits the page between our read and our write,
 * Confluence answers HTTP 409 (conflict). We then read the version again and retry
 * PAGE_UPDATE_RETRIES time(s).
 *
 * @param {{pageId: string, title: string, html: string}} args Page id, title and new storage-format body.
 * @returns {Promise<object>} The updated page as returned by Confluence.
 * @throws {Error} With `error.status === 404` when the page no longer exists (the caller can recreate it).
 */
export async function updateConfluencePage({ pageId, title, html }) {
  const id = String(pageId);
  for (let attempt = 0; ; attempt += 1) {
    // 1. Read the current version number.
    const current = await readJson(
      await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}`, { headers: { Accept: 'application/json' } }),
      `Confluence page ${id}`
    );
    // 2. Write the new body with version + 1.
    const response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        status: 'current',
        title,
        version: { number: (current.version?.number || 0) + 1 },
        body: { representation: 'storage', value: html }
      })
    });
    if (response.status === 409 && attempt < PAGE_UPDATE_RETRIES) continue;
    return readJson(response, 'Confluence page update');
  }
}
