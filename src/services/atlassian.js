import api, { route } from '@forge/api';

const JIRA_FIELDS = ['summary', 'status', 'priority', 'assignee', 'duedate', 'labels', 'issuetype', 'parent', 'issuelinks', 'updated', 'created'];

function escapeJql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapeCql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function readJson(response, label) {
  const body = await response.text();
  if (!response.ok) throw new Error(`${label} failed (${response.status}): ${body.slice(0, 500)}`);
  return body ? JSON.parse(body) : {};
}

async function runJiraSearch(jql, maxResults = 50) {
  const path = `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=${maxResults}&fields=${encodeURIComponent(JIRA_FIELDS.join(','))}`;
  const response = await api.asApp().requestJira(path, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Jira search');
  return data.issues || [];
}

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
    blockedBy: (fields.issuelinks || []).some((link) => link.inwardIssue && /blocked by|depends on|is required by/i.test(link.type?.inward || '')),
    updated: fields.updated || null,
    created: fields.created || null,
    url: baseUrl ? `${baseUrl}/browse/${issue.key}` : null
  };
}

export async function searchConfluence(milestone, limit = 20) {
  const phrase = escapeCql(milestone);
  const cql = `type = page AND status = current AND text ~ "${phrase}" ORDER BY lastmodified DESC`;
  const path = `/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=${limit}&expand=${encodeURIComponent('body.storage,version,space,metadata.labels')}`;
  const response = await api.asApp().requestConfluence(path, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, 'Confluence search');
  return (data.results || []).map((page) => {
    const labels = page.metadata?.labels?.results?.map((label) => label.name) || [];
    const text = stripHtml(page.body?.storage?.value || '');
    const approvalSummary = summarizeApproval(page.title, text, labels);
    return {
      id: page.id,
      title: page.title,
      spaceKey: page.space?.key,
      labels,
      text: text.slice(0, 12000),
      approvalSummary,
      changedAt: page.version?.when || null,
      owner: page.version?.by?.displayName || null,
      url: page._links?.webui ? `${page._links.base || ''}${page._links.webui}` : null
    };
  });
}

function stripHtml(html) {
  return String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

function summarizeApproval(title, text, labels) {
  const combined = `${title} ${text} ${labels.join(' ')}`;
  const matches = combined.match(/.{0,80}(approved|approval granted|signed off|rejected|denied|not approved|legal|compliance|finance|budget).{0,100}/gi) || [];
  return matches.slice(0, 3).join(' | ') || 'No explicit approval or rejection statement found';
}

export async function getIssueChangelog(key) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${key}?expand=changelog&fields=summary,status,updated`, { headers: { Accept: 'application/json' } });
  const data = await readJson(response, `Jira issue ${key}`);
  const histories = data.changelog?.histories || [];
  return histories.slice(-5).map((history) => ({
    key,
    at: history.created,
    author: history.author?.displayName || 'Unknown',
    changeSummary: (history.items || []).map((item) => `${item.field}: ${item.fromString || 'empty'} → ${item.toString || 'empty'}`).join('; ') || 'Issue updated'
  }));
}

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
