import api, { route } from '@forge/api';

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
 * @param {Response} response Response from requestJira or requestConfluence.
 * @param {string} label Short name of the call, used in the error message.
 * @returns {Promise<object>} Parsed JSON body ({} when empty).
 */
async function readJson(response, label) {
  const body = await response.text();
  if (!response.ok) throw new Error(`${label} failed (${response.status}): ${body.slice(0, 500)}`);
  return body ? JSON.parse(body) : {};
}

/**
 * Run one JQL search against Jira and return the raw issues.
 * @param {string} jql The JQL query.
 * @param {number} [maxResults=50] Maximum issues to return.
 * @returns {Promise<object[]>} Raw Jira issues.
 */
async function runJiraSearch(jql, maxResults = 50) {
  const path = `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=${maxResults}&fields=${encodeURIComponent(JIRA_FIELDS.join(','))}`;
  const response = await api.asApp().requestJira(path, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Jira search');
  return data.issues || [];
}

/**
 * Find Jira issues whose text matches the milestone and add the children of any matching epics.
 * @param {string} milestone Milestone name or phrase.
 * @param {number} [maxResults=50] Maximum issues per search.
 * @returns {Promise<object[]>} Normalized, de-duplicated issues.
 */
export async function searchJira(milestone, maxResults = 50) {
  const phrase = escapeJql(milestone);
  const initial = await runJiraSearch(`text ~ "${phrase}" ORDER BY updated DESC`, maxResults);
  const epicKeys = initial
    .filter((issue) => /epic/i.test(issue.fields?.issuetype?.name || ''))
    .map((issue) => issue.key)
    .filter(Boolean);
  let children = [];
  if (epicKeys.length) {
    const parentJql = `parent in (${epicKeys.join(',')}) ORDER BY updated DESC`;
    children = await runJiraSearch(parentJql, maxResults).catch((error) => {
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

/**
 * Find current Confluence pages whose text matches the milestone, including body text and labels.
 * @param {string} milestone Milestone name or phrase.
 * @param {number} [limit=20] Maximum pages to return.
 * @returns {Promise<object[]>} Normalized pages (labels, version, editor and body text).
 */
export async function searchConfluence(milestone, limit = 20) {
  const phrase = escapeCql(milestone);
  const cql = `type = page AND status = current AND text ~ "${phrase}" ORDER BY lastmodified DESC`;
  const path = `/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=${encodeURIComponent('body.storage,version,space,metadata.labels')}`;
  const response = await api.asApp().requestConfluence(path, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Confluence search');
  return (data.results || []).map(normalizePage);
}

/** The Confluence fields every page read asks for (body, version, space and labels). */
const PAGE_EXPAND = 'body.storage,version,space,metadata.labels';

/**
 * Turn a raw Confluence page into the flat shape the rest of the app uses.
 * Labels are read from `metadata.labels`. The version number, last editor and
 * edit time are kept as "observed" evidence for approvals, because Confluence
 * does not say who added a label.
 * @param {object} page Raw Confluence content object.
 * @returns {object} Normalized page.
 */
export function normalizePage(page) {
  const labels = page.metadata?.labels?.results?.map((label) => label.name) || [];
  const text = stripHtml(page.body?.storage?.value || '');
  return {
    id: page.id,
    title: page.title,
    spaceKey: page.space?.key,
    labels,
    text: text.slice(0, 12000),
    version: page.version?.number ?? null,
    lastEditor: page.version?.by?.displayName || null,
    changedAt: page.version?.when || null,
    owner: page.version?.by?.displayName || null,
    url: page._links?.webui ? `${page._links.base || ''}${page._links.webui}` : null
  };
}

/**
 * Read one Confluence page by id, with labels, version and body text.
 * @param {string} pageId Numeric page id.
 * @returns {Promise<object|null>} Normalized page, or null when it is not found or not visible.
 */
export async function getPage(pageId) {
  if (!/^\d+$/.test(String(pageId))) return null;
  const response = await api.asApp().requestConfluence(
    route`/wiki/rest/api/content/${String(pageId)}?expand=${PAGE_EXPAND}`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404 || response.status === 403) return null;
  return normalizePage(await readJson(response, `Confluence page ${pageId}`));
}

/**
 * Find current Confluence pages whose TITLE matches a phrase (used to pick a seed page).
 * @param {string} phrase Title text.
 * @param {number} [limit=5] Maximum pages.
 * @returns {Promise<object[]>} Normalized pages.
 */
export async function findPagesByTitle(phrase, limit = 5) {
  const cql = `type = page AND status = current AND title ~ "${escapeCql(phrase)}" ORDER BY lastmodified DESC`;
  const path = `/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=${encodeURIComponent(PAGE_EXPAND)}`;
  const response = await api.asApp().requestConfluence(path, { headers: { Accept: 'application/json' } });
  return ((await readJson(response, 'Confluence title search')).results || []).map(normalizePage);
}

/**
 * Find current Confluence pages whose text mentions any of the given Jira keys.
 * @param {string[]} keys Issue keys such as "MKT-1". Anything that is not a valid key is ignored.
 * @param {number} [limit=10] Maximum pages.
 * @returns {Promise<{page: object, key: string}[]>} Each page with the first key it mentions.
 */
export async function findPagesMentioningKeys(keys, limit = 10) {
  const valid = keys.filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/i.test(key));
  if (!valid.length) return [];
  const cql = `type = page AND status = current AND (${valid.map((key) => `text ~ "${key}"`).join(' OR ')}) ORDER BY lastmodified DESC`;
  const path = `/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=${encodeURIComponent(PAGE_EXPAND)}`;
  const response = await api.asApp().requestConfluence(path, { headers: { Accept: 'application/json' } });
  const pages = ((await readJson(response, 'Confluence mention search')).results || []).map(normalizePage);
  return pages.map((page) => ({
    page,
    key: valid.find((key) => page.text.toUpperCase().includes(key.toUpperCase())) || valid[0]
  }));
}

/**
 * Read one Jira issue by key. Returns null when it does not exist or the app cannot see it.
 * @param {string} key Issue key.
 * @returns {Promise<object|null>} Normalized issue.
 */
export async function getIssue(key) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(String(key))) return null;
  const response = await api.asApp().requestJira(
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
  const raw = await runJiraSearch(`issuetype = Epic AND summary ~ "${escapeJql(phrase)}" ORDER BY updated DESC`, maxResults);
  return raw.map(normalizeIssue);
}

/**
 * Read the child issues of an epic (issues whose `parent` is the epic).
 * @param {string} epicKey Epic key.
 * @param {number} [maxResults=50] Maximum children (pagination arrives in a later step).
 * @returns {Promise<object[]>} Normalized issues.
 */
export async function getEpicChildren(epicKey, maxResults = 50) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(String(epicKey))) return [];
  const raw = await runJiraSearch(`parent = ${epicKey} ORDER BY updated DESC`, maxResults);
  return raw.map(normalizeIssue);
}

/**
 * Read several issues by key in one search.
 * @param {string[]} keys Issue keys. Invalid keys are ignored.
 * @returns {Promise<object[]>} Normalized issues.
 */
export async function getIssuesByKeys(keys) {
  const valid = [...new Set(keys.filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/i.test(key)))];
  if (!valid.length) return [];
  const raw = await runJiraSearch(`key in (${valid.join(',')}) ORDER BY updated DESC`, valid.length);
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
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${String(key)}/remotelink`, { headers: { Accept: 'application/json' } });
  const links = await readJson(response, `Jira remote links ${key}`);
  return (Array.isArray(links) ? links : [])
    .map((link) => ({ url: link.object?.url || '', title: link.object?.title || '' }))
    .filter((link) => link.url);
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
 * Fetch the last five changelog entries of a Jira issue.
 * @param {string} key Issue key, for example "PROJ-12".
 * @returns {Promise<object[]>} Change entries with author, time and summary.
 */
export async function getIssueChangelog(key) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${key}?expand=changelog&fields=summary,status,updated`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, `Jira issue ${key}`);
  const histories = data.changelog?.histories || [];
  return histories.slice(-5).map((history) => ({
    key,
    at: history.created,
    author: history.author?.displayName || 'Unknown',
    changeSummary: (history.items || []).map((item) => `${item.field}: ${item.fromString || 'empty'} â†’ ${item.toString || 'empty'}`).join('; ') || 'Issue updated'
  }));
}

/**
 * Create a Confluence page in storage format.
 * @param {{spaceKey: string, title: string, html: string, parentPageId?: string}} args Page details.
 * @returns {Promise<object>} The created page as returned by Confluence.
 */
export async function createConfluencePage({ spaceKey, title, html, parentPageId }) {
  const body = {
    type: 'page',
    title,
    space: { key: spaceKey },
    body: { storage: { value: html, representation: 'storage' } }
  };
  if (parentPageId) body.ancestors = [{ id: String(parentPageId) }];
  const response = await api.asApp().requestConfluence(route`/wiki/rest/api/content`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return readJson(response, 'Confluence page creation');
}
