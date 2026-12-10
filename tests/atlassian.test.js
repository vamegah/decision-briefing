import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { getRemoteLinks, getPage, getEpicChildren, normalizePage, searchConfluence, findPagesByTitle, findPagesMentioningKeys, findPagesByLabels, updateConfluencePage, createConfluencePage, getSpaceId, pageWebUrl, getIssueChangelog } from '../src/services/atlassian.js';
import { readFileSync, readdirSync } from 'node:fs';
import { EXCERPT_CHARS, JIRA_PAGE_SIZE, JIRA_PAGE_CAP } from '../src/config.js';
import { routePath } from './helpers/forge-route.js';
/** A fake fetch Response with the three members atlassian.js uses. */
function reply(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: async () => text };
}
/**
 * Replace api.asUser for the duration of one test (api.asApp throws, so any app-level call fails the test). `handlers` receives the request path and options.
 * The default export of @forge/api is a plain object, so its asUser function can be swapped and restored.
 */
async function withFakeApi(handlers, run) {
  const original = api.asUser;
  const originalAsApp = api.asApp;
  const calls = [];
  api.asApp = () => { throw new Error('asApp must not be used for Jira or Confluence calls'); };
  api.asUser = () => ({
    requestJira: async (url, options) => { const path = routePath(url); calls.push({ product: 'jira', path, options }); return handlers.jira(path, options); },
    requestConfluence: async (url, options) => { const path = routePath(url); calls.push({ product: 'confluence', path, options }); return handlers.confluence(path, options); }
  });
  try {
    await run(calls);
  } finally {
    api.asUser = original;
    api.asApp = originalAsApp;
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
  await withFakeApi({ confluence }, async (calls) => {
    const page = await updateConfluencePage({ pageId: '77', title: 'Decision Briefing: Q1', html: '<p>x</p>' });
    assert.equal(page.version.number, 7);
    assert.equal(puts, 2);
    // Every read and write goes to the v2 pages API.
    assert.ok(calls.every((call) => call.path === '/wiki/api/v2/pages/77'), calls.map((call) => call.path).join(', '));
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

test('remote links (smart links) are read with url and title, and entries without a url are dropped', async () => {
  const jira = () => reply(200, [
    { object: { url: 'https://s.atlassian.net/wiki/spaces/M/pages/501', title: 'Campaign copy' } },
    { object: { title: 'No url here' } }
  ]);
  await withFakeApi({ jira }, async (calls) => {
    const links = await getRemoteLinks('MKT-1');
    assert.deepEqual(links, [{ url: 'https://s.atlassian.net/wiki/spaces/M/pages/501', title: 'Campaign copy' }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].product, 'jira');
  });
  // A key that is not a valid issue key makes no request at all.
  await withFakeApi({ jira: () => { throw new Error('must not be called'); } }, async () => {
    assert.deepEqual(await getRemoteLinks('not a key'), []);
  });
});

test('a Confluence page read uses the v2 API and returns labels, version and time; a 404 or 403 returns null', async () => {
  // The v2 shape (GET /wiki/api/v2/pages/{id}?body-format=storage&include-labels=true&include-version=true).
  const page = { id: '501', title: 'Copy', labels: { results: [{ name: 'legal-approved' }, { name: 'finance-pending' }] }, version: { number: 3, createdAt: '2026-11-29T10:00:00Z', authorId: 'abc' }, body: { storage: { value: '<p>ok</p>' } }, _links: { base: 'https://s.atlassian.net/wiki', webui: '/spaces/M/pages/501' } };
  await withFakeApi({ confluence: () => reply(200, page) }, async (calls) => {
    const result = await getPage('501');
    assert.deepEqual(result.labels, ['legal-approved', 'finance-pending']);
    assert.equal(result.version, 3);
    assert.equal(result.changedAt, '2026-11-29T10:00:00Z');
    // v2 gives only an account id, so no editor name is invented.
    assert.equal(result.lastEditor, null);
    assert.equal(result.url, 'https://s.atlassian.net/wiki/spaces/M/pages/501');
    assert.equal(calls[0].path, '/wiki/api/v2/pages/501?body-format=storage&include-labels=true&include-version=true');
  });
  for (const status of [404, 403]) {
    await withFakeApi({ confluence: () => reply(status, { message: 'no' }) }, async () => {
      assert.equal(await getPage('501'), null);
    });
  }
});

test('API errors carry the call name, the HTTP status and the response text', async () => {
  await withFakeApi({ jira: () => reply(500, 'Jira is down') }, async () => {
    await assert.rejects(getEpicChildren('MKT-0'), (error) => error.status === 500 && /Children of MKT-0 failed \(500\)/.test(error.message) && /Jira is down/.test(error.message));
  });
  await withFakeApi({ confluence: () => reply(400, { message: 'bad cql' }) }, async () => {
    await assert.rejects(searchConfluence('launch'), (error) => error.status === 400 && /Confluence text search failed \(400\)/.test(error.message));
  });
});

test('a page is created through the v2 API in the space looked up from its key', async () => {
  const sent = [];
  const confluence = (path, options) => {
    sent.push({ path, method: options?.method || 'GET', body: options?.body ? JSON.parse(options.body) : null });
    if (path.startsWith('/wiki/api/v2/spaces')) return reply(200, { results: [{ id: '360449', key: 'LD' }] });
    return reply(200, { id: '900', title: 'T', version: { number: 1 }, _links: { webui: '/spaces/LD/pages/900/T' } });
  };
  await withFakeApi({ confluence }, async () => {
    const page = await createConfluencePage({ spaceKey: 'LD', title: 'Decision Briefing: Q1', html: '<p>x</p>', parentPageId: 12 });
    assert.equal(page.id, '900');
  });
  assert.equal(sent[0].path, '/wiki/api/v2/spaces?keys=LD&limit=1');
  assert.deepEqual({ path: sent[1].path, method: sent[1].method }, { path: '/wiki/api/v2/pages', method: 'POST' });
  assert.deepEqual(sent[1].body, { spaceId: '360449', status: 'current', title: 'Decision Briefing: Q1', body: { representation: 'storage', value: '<p>x</p>' }, parentId: '12' });
});

test('an unknown space key fails with a readable 404 and creates nothing', async () => {
  const sent = [];
  const confluence = (path, options) => { sent.push(options?.method || 'GET'); return reply(200, { results: [] }); };
  await withFakeApi({ confluence }, async () => {
    await assert.rejects(getSpaceId('NOPE'), (error) => error.status === 404 && /Confluence space "NOPE" was not found/.test(error.message));
    await assert.rejects(createConfluencePage({ spaceKey: 'NOPE', title: 't', html: 'h' }), /was not found/);
  });
  assert.ok(sent.every((method) => method === 'GET'), 'no POST was sent');
});

test('page links: base + webui when Confluence sends a base, otherwise a same-site /wiki path', () => {
  assert.equal(pageWebUrl({ _links: { base: 'https://s.atlassian.net/wiki/', webui: '/spaces/LD/pages/9' } }), 'https://s.atlassian.net/wiki/spaces/LD/pages/9');
  assert.equal(pageWebUrl({ _links: { webui: '/spaces/LD/pages/9' } }), '/wiki/spaces/LD/pages/9');
  assert.equal(pageWebUrl({ _links: { webui: '/wiki/spaces/LD/pages/9' } }), '/wiki/spaces/LD/pages/9');
  // A base that is not https, or a webui that is not a path, is not trusted.
  assert.equal(pageWebUrl({ _links: { base: 'javascript:alert(1)', webui: '/x' } }), '/wiki/x');
  assert.equal(pageWebUrl({ _links: { webui: 'https://evil.example/x' } }), null);
  assert.equal(pageWebUrl({}), null);
});

test('no code calls the removed Confluence v1 content endpoints (only CQL search stays on v1)', () => {
  // Atlassian answers 410 "This deprecated endpoint has been removed" to app tokens on
  // /wiki/rest/api/content/{id} and POST /wiki/rest/api/content. Seen live on 2026-12-10.
  const dir = new URL('../src/', import.meta.url);
  const files = readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith('.js'));
  for (const name of files) {
    const code = readFileSync(new URL(String(name).replace(/\\/g, '/'), dir), 'utf8')
      .split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line)).join('\n');
    const uses = code.match(/\/wiki\/rest\/api\/content[^`'"\s]*/g) || [];
    for (const use of uses) {
      assert.ok(use.startsWith('/wiki/rest/api/content/search'), `${name} calls a removed v1 endpoint: ${use}`);
    }
  }
});

test('Confluence searches send CQL without a status field (Confluence rejects it with 400)', async () => {
  // Seen live 2026-12-10: "No field exists with the name: 'status'" on every search.
  const cqls = [];
  const confluence = (path) => {
    cqls.push(new URL(`https://x${path}`).searchParams.get('cql'));
    return reply(200, { results: [], _links: {} });
  };
  await withFakeApi({ confluence }, async () => {
    await searchConfluence('Q1 launch');
    await findPagesByTitle('Q1 launch');
    await findPagesMentioningKeys(['MKT-1', 'MKT-2']);
  });
  assert.equal(cqls.length, 3);
  for (const cql of cqls) {
    assert.match(cql, /^type = page AND /);
    assert.doesNotMatch(cql, /\bstatus\s*[=!~]/, cql);
  }
  assert.match(cqls[2], /text ~ "MKT-1" OR text ~ "MKT-2"/);
});

test('a label search asks CQL for the lower-cased labels and pairs each page with its label', async () => {
  const confluence = () => reply(200, { results: [{ id: '301', title: 'Brief', metadata: { labels: { results: [{ name: 'q1-campaign' }] } }, version: { number: 1 } }] });
  await withFakeApi({ confluence }, async (calls) => {
    const found = await findPagesByLabels(['Q1-Campaign', 'has space', 'bad"quote', 'q1-campaign']);
    assert.equal(calls.length, 1);
    const cql = new URL(`https://x${calls[0].path}`).searchParams.get('cql');
    assert.equal(cql, 'type = page AND label in ("q1-campaign") ORDER BY lastmodified DESC');
    assert.deepEqual(found.map((item) => [item.page.id, item.label]), [['301', 'q1-campaign']]);
    assert.deepEqual(await findPagesByLabels(['has space']), []);
    assert.equal(calls.length, 1);
  });
});
test('a used-up time budget stops Jira and Confluence paging after the first page and says so', async () => {
  const used = { seconds: 40, left: () => 0, expired: () => true };
  const jira = () => reply(200, { issues: [rawIssue(1)], nextPageToken: 'more', isLast: false });
  const confluence = () => reply(200, { results: [{ id: '1', title: 'A' }], _links: { next: '/more' } });
  await withFakeApi({ jira, confluence }, async (calls) => {
    const report = [];
    const children = await getEpicChildren('MKT-0', { report: (message) => report.push(message), budget: used });
    const pages = await searchConfluence('Q1', { report: (message) => report.push(message), budget: used });
    assert.equal(children.length, 1);
    assert.equal(pages.length, 1);
    assert.equal(calls.length, 2);
    assert.match(report[0], /stopped after 1 issues because the 40-second time budget was used/);
    assert.match(report[1], /stopped after 1 pages because the 40-second time budget was used/);
  });
});
