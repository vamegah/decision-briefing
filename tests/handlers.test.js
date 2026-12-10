// Tests for the four Rovo/MCP action handlers in src/index.js, run end to end.
//
// Nothing in the app is stubbed: the handlers call the real discovery, briefing and
// rendering code. Only the edges are fake:
//   - api.asUser() returns a fake Jira and Confluence client that answers like a small
//     site (one epic, four child issues, two labelled Confluence pages), and it rejects a
//     plain-string URL the way Forge does (see helpers/forge-route.js);
//   - the methods of the @forge/kvs `kvs` object are replaced by an in-memory map.
// No payload carries a cloudId, so the Teamwork Graph path is skipped (it has its own tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { checkBlockers, findLinkedWork, generateBriefing, recentChanges } from '../src/index.js';
import { routePath } from './helpers/forge-route.js';

const SITE = 'https://example.atlassian.net';
const DAY = 86400000;
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

/** A fake fetch Response with the members atlassian.js reads. */
function reply(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: async () => text, json: async () => JSON.parse(text) };
}

/** One raw Jira issue in the REST shape (the fields JIRA_FIELDS asks for). */
function rawIssue(key, summary, { type = 'Task', status = 'To Do', category = 'new', due = null, parent = 'MKT-1', links = [] } = {}) {
  return {
    id: String(1000 + Number(key.split('-')[1])),
    key,
    self: `${SITE}/rest/api/3/issue/${key}`,
    fields: {
      summary,
      status: { name: status, statusCategory: { key: category } },
      priority: { name: 'High' },
      assignee: { displayName: 'Dana', accountId: 'acc-dana' },
      duedate: due,
      labels: [],
      issuetype: { name: type },
      parent: type === 'Epic' ? undefined : { key: parent },
      issuelinks: links,
      updated: new Date(Date.now() - DAY).toISOString(),
      created: new Date(Date.now() - 30 * DAY).toISOString()
    }
  };
}

/** One raw Confluence page in the REST shape (PAGE_EXPAND: body, version, space, labels). */
function rawPage(id, title, labels, body) {
  return {
    id,
    title,
    space: { key: 'LD' },
    version: { number: 1, when: new Date(Date.now() - DAY).toISOString(), by: { displayName: 'Lee' } },
    metadata: { labels: { results: labels.map((name) => ({ name })) } },
    body: { storage: { value: `<p>${body}</p>` } },
    _links: { base: `${SITE}/wiki`, webui: `/spaces/LD/pages/${id}` }
  };
}

/**
 * A small launch: the epic MKT-1, one Done task, one overdue task, one task blocked by an
 * unresolved one, and two Confluence pages that name the epic (Legal approved, Finance pending).
 * `epics` can add a second matching epic to test the "which one?" question.
 */
function buildSite({ extraEpic = false } = {}) {
  const epic = rawIssue('MKT-1', 'Q1 Campaign Launch', { type: 'Epic' });
  const epics = extraEpic ? [epic, rawIssue('MKT-9', 'Q1 Campaign Launch EMEA', { type: 'Epic' })] : [epic];
  const children = [
    rawIssue('MKT-2', 'Paid media creative delivered', { status: 'Done', category: 'done', due: isoDay(-2) }),
    rawIssue('MKT-3', 'Press kit and launch announcement', { due: isoDay(-3) }),
    rawIssue('MKT-4', 'Promo-code checkout integration', {
      due: isoDay(9),
      links: [{ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'MKT-5', fields: { status: { statusCategory: { key: 'new' } } } } }]
    }),
    rawIssue('MKT-5', 'Get promo-code vendor API access', { due: isoDay(4) })
  ];
  const pages = [
    rawPage('501', 'Legal Review: Campaign Copy', ['legal-approved'], 'Legal review of the copy for MKT-1. Approved.'),
    rawPage('502', 'Finance Approval: Campaign Budget', ['finance-pending'], 'Budget for MKT-1. Not yet approved.')
  ];
  const all = [...epics, ...children];
  const writes = [];
  let nextPageId = 900;

  const jira = (path) => {
    const url = new URL(`${SITE}${path}`);
    if (url.pathname === '/rest/api/3/search/jql') {
      const jql = url.searchParams.get('jql');
      if (jql.startsWith('issuetype = Epic')) return reply(200, { issues: epics, isLast: true });
      if (jql.startsWith('parent = MKT-1')) return reply(200, { issues: children, isLast: true });
      if (jql.startsWith('key in (')) {
        const keys = jql.slice(jql.indexOf('(') + 1, jql.indexOf(')')).split(',');
        return reply(200, { issues: all.filter((issue) => keys.includes(issue.key)), isLast: true });
      }
      return reply(200, { issues: [], isLast: true });
    }
    if (url.pathname.endsWith('/remotelink')) return reply(200, []);
    const issueMatch = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/.exec(url.pathname);
    if (issueMatch) {
      const issue = all.find((item) => item.key === issueMatch[1]);
      if (!issue) return reply(404, { errorMessages: ['Issue does not exist'] });
      return reply(200, url.searchParams.get('expand') === 'changelog' ? { ...issue, changelog: { histories: [] } } : issue);
    }
    return reply(404, {});
  };

  const confluence = (path, options = {}) => {
    const url = new URL(`${SITE}${path}`);
    const method = options.method || 'GET';
    // CQL search stays on v1; page reads and writes use v2 (v1 answers 410 for app tokens).
    if (url.pathname === '/wiki/rest/api/content/search') return reply(200, { results: pages, _links: {} });
    if (url.pathname === '/wiki/api/v2/spaces') {
      return reply(200, { results: url.searchParams.get('keys') === 'LD' ? [{ id: '360449', key: 'LD' }] : [] });
    }
    if (url.pathname === '/wiki/api/v2/pages' && method === 'POST') {
      const body = JSON.parse(options.body);
      const id = String(nextPageId++);
      writes.push({ method, id, title: body.title, spaceId: body.spaceId, status: body.status });
      return reply(200, { id, title: body.title, status: 'current', version: { number: 1 }, _links: { base: `${SITE}/wiki`, webui: `/spaces/LD/pages/${id}` } });
    }
    const pageMatch = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(url.pathname);
    if (pageMatch) {
      if (method === 'PUT') {
        writes.push({ method, id: pageMatch[1] });
        return reply(200, { id: pageMatch[1], version: { number: 2 }, _links: { base: `${SITE}/wiki`, webui: `/spaces/LD/pages/${pageMatch[1]}` } });
      }
      const existing = pages.find((page) => page.id === pageMatch[1]);
      const v2 = existing
        ? { id: existing.id, title: existing.title, labels: existing.metadata.labels, version: { number: 1, createdAt: existing.version.when }, body: existing.body, _links: existing._links }
        : { id: pageMatch[1], title: 'Decision Briefing: Q1 Campaign Launch', version: { number: 1 }, _links: {} };
      return reply(200, v2);
    }
    return reply(404, {});
  };

  return { jira, confluence, writes };
}

/**
 * Run `body` with the fake site and an empty in-memory key-value store, then restore
 * everything. api.asApp throws, so any app-level product call fails the test. Console
 * output from the handlers' diagnostics is captured, not printed.
 */
async function withFakeSite(t, options, body) {
  const site = buildSite(options);
  const store = new Map();
  const calls = [];
  const logged = { log: [], error: [] };

  t.mock.method(api, 'asApp', () => { throw new Error('asApp must not be used'); });
  t.mock.method(api, 'asUser', () => ({
    requestJira: async (url, init) => { const path = routePath(url); calls.push(`jira ${path}`); return site.jira(path, init); },
    requestConfluence: async (url, init) => { const path = routePath(url); calls.push(`confluence ${init?.method || 'GET'} ${path}`); return site.confluence(path, init); }
  }));
  t.mock.method(kvs, 'get', async (key) => (store.has(key) ? structuredClone(store.get(key)) : undefined));
  t.mock.method(kvs, 'set', async (key, value) => { store.set(key, structuredClone(value)); });
  t.mock.method(kvs, 'delete', async (key) => { store.delete(key); });
  t.mock.method(kvs, 'query', () => {
    const state = { prefix: '', limit: 20, cursor: 0 };
    const query = {
      where(_field, condition) { state.prefix = condition.values[0]; return query; },
      limit(n) { state.limit = Math.min(n, 20); return query; },
      cursor(c) { state.cursor = Number(c); return query; },
      async getMany() {
        const keys = [...store.keys()].filter((key) => key.startsWith(state.prefix)).sort();
        const slice = keys.slice(state.cursor, state.cursor + state.limit);
        const next = state.cursor + state.limit < keys.length ? String(state.cursor + state.limit) : undefined;
        return { results: slice.map((key) => ({ key, value: structuredClone(store.get(key)) })), nextCursor: next };
      }
    };
    return query;
  });
  t.mock.method(console, 'log', (...args) => logged.log.push(args));
  t.mock.method(console, 'error', (...args) => logged.error.push(args));

  await body({ site, store, calls, logged });
}

// ---------------------------------------------------------------------------
// Input checks: every handler fails clearly before touching Jira or Confluence.
// ---------------------------------------------------------------------------

test('every handler refuses an empty milestone with a readable error and makes no product call', async (t) => {
  await withFakeSite(t, {}, async ({ calls, logged }) => {
    for (const handler of [findLinkedWork, checkBlockers, recentChanges, generateBriefing]) {
      await assert.rejects(() => handler({ milestone: '   ' }), /Provide a milestone name or phrase\./, handler.name);
    }
    assert.deepEqual(calls, []);
    // The failure is logged with the action name, then re-thrown for Rovo to show.
    assert.equal(logged.error.length, 4);
    assert.match(String(logged.error[0][0]), /\[DecisionBriefing\] find-linked-work FAILED/);
  });
});

test('a "since" value that is not a date is refused before any product call', async (t) => {
  await withFakeSite(t, {}, async ({ calls }) => {
    await assert.rejects(() => recentChanges({ milestone: 'Q1 Campaign Launch', since: 'last week' }), /"since" must be a date such as 2026-12-01/);
    await assert.rejects(() => generateBriefing({ milestone: 'Q1 Campaign Launch', spaceKey: 'LD', since: '2026-13-45' }), /"since" must be a date/);
    assert.deepEqual(calls, []);
  });
});

// ---------------------------------------------------------------------------
// find-linked-work
// ---------------------------------------------------------------------------

test('find-linked-work returns the epic, its children and the pages that name it, without page text', async (t) => {
  await withFakeSite(t, {}, async () => {
    const result = await findLinkedWork({ milestone: 'Q1 Campaign Launch' });
    assert.equal(result.milestoneId, 'epic:MKT-1');
    assert.equal(result.seed.type, 'epic');
    for (const key of ['MKT-2', 'MKT-3', 'MKT-4', 'MKT-5']) {
      assert.ok(result.jira.items.some((item) => item.key === key), `${key} is found`);
    }
    // Every item says how it was found.
    for (const item of [...result.jira.items, ...result.confluence.items]) {
      assert.ok(item.discovery?.source, `${item.key || item.id} has a discovery source`);
    }
    assert.deepEqual(result.confluence.items.map((page) => page.id).sort(), ['501', '502']);
    // Page excerpts never go back to the agent: only metadata.
    for (const page of result.confluence.items) assert.equal('text' in page, false);
    // No cloudId in the payload, so the Teamwork Graph is skipped and the reply says so.
    assert.match(JSON.stringify(result.sources), /skipped \(no cloudId\)/);
  });
});

test('find-linked-work asks which epic is meant when two match, instead of guessing', async (t) => {
  await withFakeSite(t, { extraEpic: true }, async () => {
    const result = await findLinkedWork({ milestone: 'Q1 launch' });
    assert.equal(result.needsInput, 'seed');
    assert.deepEqual(result.candidates.map((candidate) => candidate.key), ['MKT-1', 'MKT-9']);
    // With the chosen key the same call resolves.
    const chosen = await findLinkedWork({ milestone: 'Q1 launch', seedKey: 'mkt-1' });
    assert.equal(chosen.milestoneId, 'epic:MKT-1');
  });
});

// ---------------------------------------------------------------------------
// check-blockers
// ---------------------------------------------------------------------------

test('check-blockers puts overdue and blocked work in Red, done work out of both lists, and returns the briefing', async (t) => {
  await withFakeSite(t, {}, async ({ site }) => {
    const result = await checkBlockers({ milestone: 'Q1 Campaign Launch' });
    const red = result.blockers.map((issue) => issue.key);
    assert.ok(red.includes('MKT-3'), 'the overdue press kit is Red');
    assert.ok(red.includes('MKT-4'), 'the task blocked by an unresolved issue is Red');
    for (const list of [result.blockers, result.watch]) {
      assert.equal(list.some((issue) => issue.key === 'MKT-2'), false, 'the Done task is neither Red nor Amber');
    }
    assert.ok(result.blockers.every((issue) => issue.decisionStatus === 'RED'));
    assert.ok(result.watch.every((issue) => issue.decisionStatus === 'AMBER'));
    // Legal is approved by its label, so only Finance (pending) is a gap.
    assert.deepEqual(result.approvalGaps.map((gap) => String(gap.team || gap.name || gap.approver).toLowerCase()), ['finance']);
    assert.equal(result.totals.blockers, result.blockers.length);
    assert.equal(result.totals.approvalGaps, 1);
    // The structured briefing is included, with the three sections, and nothing is published.
    assert.ok(result.briefing?.sections?.red && result.briefing.sections.amber && result.briefing.sections.green);
    assert.deepEqual(site.writes, []);
  });
});

// ---------------------------------------------------------------------------
// recent-changes
// ---------------------------------------------------------------------------

test('recent-changes clamps the lookback to 1-90 days and reports no previous briefing on a first run', async (t) => {
  await withFakeSite(t, {}, async () => {
    const long = await recentChanges({ milestone: 'Q1 Campaign Launch', sinceDays: 400 });
    assert.equal(long.sinceDays, 90);
    assert.equal(long.previousBriefing, null);
    assert.equal(long.count, long.changes.length);
    const none = await recentChanges({ milestone: 'Q1 Campaign Launch' });
    assert.equal(none.sinceDays, null);
    assert.equal(none.since, null);
  });
});

// ---------------------------------------------------------------------------
// generate-briefing
// ---------------------------------------------------------------------------

test('generate-briefing without a space key asks for one and makes no product call at all', async (t) => {
  await withFakeSite(t, {}, async ({ calls, site }) => {
    const result = await generateBriefing({ milestone: 'Q1 Campaign Launch', spaceKey: '  ' });
    assert.equal(result.published, false);
    assert.equal(result.needsInput, 'spaceKey');
    assert.match(result.message, /No page has been created/);
    assert.deepEqual(calls, []);
    assert.deepEqual(site.writes, []);
  });
});

test('generate-briefing creates the page once, then updates the same page and compares with the first briefing', async (t) => {
  await withFakeSite(t, {}, async ({ site, store }) => {
    const first = await generateBriefing({ milestone: 'Q1 Campaign Launch', spaceKey: 'LD' });
    assert.equal(first.published, true);
    // Created in the space whose id was looked up from the key, as a published page.
    assert.deepEqual(site.writes.map((write) => `${write.method} ${write.spaceId} ${write.status}`), ['POST 360449 current']);
    const createdId = site.writes[0].id;
    assert.match(String(first.pageUrl), new RegExp(`/pages/${createdId}$`));
    // The briefing is saved under the canonical milestone id.
    assert.ok([...store.keys()].some((key) => key.includes('epic:MKT-1')), 'a snapshot is stored for epic:MKT-1');
    // App storage keeps no display names (the Developer Console personal-data answer is "No").
    for (const value of store.values()) assert.doesNotMatch(JSON.stringify(value), /Dana|Lee/);

    // Second run: the same page is updated in place, no second page is created.
    const second = await generateBriefing({ milestone: 'Q1 campaign launch (renamed)', seedKey: 'MKT-1', spaceKey: 'LD' });
    assert.equal(second.published, true);
    assert.deepEqual(site.writes.map((write) => write.method), ['POST', 'PUT']);
    assert.equal(site.writes[1].id, createdId);

    // The comparison now has a baseline: the first briefing.
    const changes = await recentChanges({ milestone: 'anything', seedKey: 'MKT-1' });
    assert.ok(changes.previousBriefing, 'the first briefing is the baseline');
    // Only when and where it was published goes to the agent, never the saved snapshot,
    // which holds page titles and issue summaries from the publisher's view.
    assert.deepEqual(Object.keys(changes.previousBriefing).sort(), ['generatedAt', 'pageUrl', 'pageVersion']);
    // The second publish updated the page to version 2; that snapshot is now the baseline.
    assert.equal(changes.previousBriefing.pageVersion, 2);
    assert.doesNotMatch(JSON.stringify(changes), /Finance Approval: Campaign Budget|issueSnapshot/);
  });
});
