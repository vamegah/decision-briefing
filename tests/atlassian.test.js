import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { getEpicChildren, normalizePage, searchConfluence, updateConfluencePage, getIssueChangelog } from '../src/services/atlassian.js';
import { EXCERPT_CHARS, JIRA_PAGE_SIZE, JIRA_PAGE_CAP } from '../src/config.js';
/** A fake fetch Response with the three members atlassian.js uses. */
function reply(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: async () => text };
}
/**
 * Replace api.asApp for the duration of one test. `handlers` receives the request path and options.
 * The default export of @forge/api is a plain object, so its asApp function can be swapped and restored.
 */
async function withFakeApi(handlers, run) {
  const original = api.asApp;
  const calls = [];
  api.asApp = () => ({
    requestJira: async (path, options) => { calls.push({ product: 'jira', path: String(path), options }); return handlers.jira(String(path), options); },
    requestConfluence: async (path, options) => { calls.push({ product: 'confluence', path: String(path), options }); return handlers.confluence(String(path), options); }
  });
  try {
    await run(calls);
  } finally {
    api.asApp = original;
  }
}
const rawIssue = (n) => ({ id: String(n), key: `MKT-${n}`, self: 'https://s.atlassian.net/rest/api/3/issue/1', fields: { summary: `Issue ${n}`, status: { name: 'To Do', statusCategory: { key: 'new' } } } });
test('a 120-issue epic is read across three pages by following nextPageToken', async () => {
  const all = Array.from({ length: 120 }, (_, i) => rawIssue(i + 1));
  const jira = (path) => {
    const token = new URL(`https://x${path}`).searchParams.get('nextPageToken');
    const start = token ? Number(token) : 0;
    const issues = all.slice(start, start + JIRA_PAGE_SIZE);
    const end = start + JIRA_PAGE_SIZE;
    return reply(200, end < all.length ? { issues, nextPageToken: String(end), isLast: false } : { issues, isLast: true });
  };
  await withFakeApi({ jira }, async (calls) => {
    const report = [];
    const children = await getEpicChildren('MKT-0', { report: (message) => report.push(message) });
    assert.equal(children.length, 120);
    assert.equal(new Set(children.map((issue) => issue.key)).size, 120);
    assert.equal(calls.length, 3);
    assert.deepEqual(report, []);
  });
});
test('when the page cap stops a Jira search, the truncation is reported with the number read', async () => {
  // Jira always says "there is another page".
  const jira = () => reply(200, { issues: Array.from({ length: JIRA_PAGE_SIZE }, (_, i) => rawIssue(i + 1)), nextPageToken: 'more', isLast: false });
  await withFakeApi({ jira }, async (calls) => {
    const report = [];
    const children = await getEpicChildren('MKT-0', { report: (message) => report.push(message) });
    assert.equal(calls.length, JIRA_PAGE_CAP);
    assert.equal(children.length, JIRA_PAGE_CAP * JIRA_PAGE_SIZE);
    assert.equal(report.length, 1);
    assert.match(report[0], new RegExp(String(JIRA_PAGE_CAP * JIRA_PAGE_SIZE)));
  });
});
test('a 50 KB page body is reduced to a bounded excerpt, issue keys and labels are kept', () => {
  const filler = 'Lorem ipsum dolor sit amet. '.repeat(1900);
  const body = `<p>${filler}</p><p>Legal has approved the copy for MKT-12.</p><p>${filler}</p>`;
  assert.ok(body.length > 50000);
  const page = normalizePage({
    id: '9', title: 'Big page', body: { storage: { value: body } },
    metadata: { labels: { results: [{ name: 'legal-approved' }] } }, version: { number: 4 }
  });
  assert.ok(page.text.length <= EXCERPT_CHARS);
  assert.equal(page.truncated, true);
  assert.ok(page.bodyChars > 50000);
  assert.deepEqual(page.labels, ['legal-approved']);
  // The excerpt prefers the sentence about approval over the filler.
  assert.match(page.text, /Legal has approved/);
  assert.deepEqual(page.issueKeys, ['MKT-12']);
});
test('Confluence search follows the next link and reports when the page cap stops it', async () => {
  const confluence = () => reply(200, { results: [{ id: '1', title: 'P', body: { storage: { value: '<p>x</p>' } } }], _links: { next: '/rest/api/content/search?start=1' } });
  await withFakeApi({ confluence }, async (calls) => {
    const report = [];
    const pages = await searchConfluence('launch', { report: (message) => report.push(message) });
    assert.equal(calls.length, 2);
    assert.equal(pages.length, 2);
    assert.match(report[0], /stopped after 2 pages/);
  });
});
test('updateConfluencePage writes version + 1 and retries once after a 409', async () => {
  let versionNow = 5;
  let puts = 0;
  const confluence = (path, options) => {
    if (options?.method === 'PUT') {
      puts += 1;
      const sent = JSON.parse(options.body);
      // First attempt: somebody else edited in between, so Confluence answers 409.
      if (puts === 1) { versionNow = 6; return reply(409, { message: 'conflict' }); }
      assert.equal(sent.version.number, 7);
      assert.equal(sent.title, 'Decision Briefing: Q1');
      return reply(200, { id: '77', version: { number: 7 }, _links: { base: 'https://s/wiki', webui: '/spaces/M/pages/77' } });
    }
    return reply(200, { id: '77', version: { number: versionNow } });
  };
  await withFakeApi({ confluence }, async () => {
    const page = await updateConfluencePage({ pageId: '77', title: 'Decision Briefing: Q1', html: '<p>x</p>' });
    assert.equal(page.version.number, 7);
    assert.equal(puts, 2);
  });
});
test('updateConfluencePage reports a missing page with status 404', async () => {
  await withFakeApi({ confluence: () => reply(404, { message: 'gone' }) }, async () => {
    await assert.rejects(updateConfluencePage({ pageId: '5', title: 't', html: 'h' }), (error) => error.status === 404);
  });
});
test('the changelog is returned as structured entries, filtered by date and limited', async () => {
  const history = (day, to) => ({ created: `2026-11-${day}T10:00:00.000+0000`, author: { displayName: 'Dana' }, items: [{ field: 'status', fromString: 'In Review', toString: to }] });
  const jira = () => reply(200, { changelog: { histories: [history('01', 'A'), history('20', 'Blocked'), history('25', 'Done')] } });
  await withFakeApi({ jira }, async () => {
    const entries = await getIssueChangelog('MKT-1', { since: new Date('2026-11-10T00:00:00Z') });
    assert.equal(entries.length, 2);
    assert.deepEqual(entries[0].items[0], { field: 'status', from: 'In Review', to: 'Blocked' });
    assert.equal(entries[0].author, 'Dana');
  });
});
