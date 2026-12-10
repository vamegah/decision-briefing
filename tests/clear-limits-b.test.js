// PR B of the README "limits" work:
//  1b. Discovery finds more: Confluence pages that share a label with the epic, and work items
//      the Teamwork Graph relates to the epic (jiraWorkItemHierarchy).
//  4.  A time budget replaces the fixed caps on per-issue reads; when it runs out the briefing
//      says how much it read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverLinkedWork } from '../src/services/discovery.js';
import { collectEvidence } from '../src/services/briefing.js';
import { createBudget, UNLIMITED } from '../src/services/budget.js';
import { getWorkItemHierarchy } from '../src/services/teamwork-graph.js';
import { MENTION_KEY_BATCH, CHANGELOG_CONCURRENCY } from '../src/config.js';

const issue = (key, extra = {}) => ({ id: key.replace(/\D/g, ''), key, summary: `Summary ${key}`, status: 'In Progress', statusCategory: 'indeterminate', issueLinks: [], labels: [], ...extra });
const page = (id, title, extra = {}) => ({ id, title, labels: [], text: '', ...extra });
const epicSeed = (extra = {}) => {
  const epic = issue('MKT-1', { issueType: 'Epic', ...extra });
  return { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: epic, title: 'Q1' };
};
function makeCtx(overrides = {}) {
  return {
    findEpics: async () => [],
    findPagesByTitle: async () => [],
    findPagesMentioningKeys: async () => [],
    findPagesByLabels: async () => [],
    getEpicChildren: async () => [],
    getIssue: async () => null,
    getIssuesByKeys: async () => [],
    getPage: async () => null,
    getRemoteLinks: async () => [],
    searchJira: async () => [],
    searchConfluence: async () => [],
    getLinkedConfluencePages: async () => ({ ok: true, data: [], error: null }),
    getPersistedLinkedPages: async () => ({ ok: true, data: [], error: null, skipped: true }),
    getWorkItemGoals: async () => ({ ok: true, data: [], error: null }),
    getWorkItemHierarchy: async () => ({ ok: true, data: [], error: null }),
    ...overrides
  };
}
/** A budget that is used up after `calls` checks of expired(). */
function budgetFor(calls) {
  let checks = 0;
  return { seconds: 40, left: () => 0, expired: () => (checks += 1) > calls };
}

test('1b: pages that carry one of the epic labels are found as links; approval labels are not used', async () => {
  let asked = null;
  const ctx = makeCtx({
    findPagesByLabels: async (labels) => {
      asked = labels;
      return [{ page: page('301', 'Campaign brief', { labels: ['q1-campaign'] }), label: 'q1-campaign' }];
    }
  });
  const result = await discoverLinkedWork(epicSeed({ labels: ['Q1-Campaign', 'legal-pending', 'blocked'] }), {}, ctx);
  assert.deepEqual(asked, ['q1-campaign']);
  const found = result.pages.find((item) => item.id === '301');
  assert.equal(found.discovery.source, 'link');
  assert.equal(found.discovery.via, 'Shares the label "q1-campaign" with MKT-1');
});

test('1b: an epic with no usable labels makes no label search', async () => {
  let called = false;
  const ctx = makeCtx({ findPagesByLabels: async () => { called = true; return []; } });
  await discoverLinkedWork(epicSeed({ labels: ['finance-approved'] }), {}, ctx);
  assert.equal(called, false);
});

test('1b: work items related in the Teamwork Graph are read from Jira and marked graph', async () => {
  let readKeys = null;
  const ctx = makeCtx({
    getEpicChildren: async () => [issue('MKT-2')],
    getWorkItemHierarchy: async (ari) => {
      assert.equal(ari, 'ari:cloud:jira:c1:issue/1');
      return { ok: true, data: [{ key: 'MKT-2' }, { key: 'ops-4' }, { key: 'not a key' }], error: null };
    },
    getIssuesByKeys: async (keys) => { readKeys = keys; return keys.map((key) => issue(key)); }
  });
  const result = await discoverLinkedWork(epicSeed(), { cloudId: 'c1' }, ctx);
  // MKT-2 was already found as a child; only the new key is read, through Jira (as the user).
  assert.deepEqual(readKeys, ['OPS-4']);
  const ops = result.issues.find((item) => item.key === 'OPS-4');
  assert.equal(ops.discovery.source, 'graph');
  assert.equal(ops.discovery.via, 'Teamwork Graph: work item related to MKT-1');
  assert.equal(result.issues.find((item) => item.key === 'MKT-2').discovery.source, 'link');
});

test('1b: a failing hierarchy query is an evidence limit, not an error', async () => {
  const ctx = makeCtx({ getWorkItemHierarchy: async () => ({ ok: false, data: null, error: 'Teamwork Graph returned errors: nope' }) });
  const result = await discoverLinkedWork(epicSeed(), { cloudId: 'c1' }, ctx);
  assert.match(result.evidenceLimitations.join(' '), /Teamwork Graph unavailable or incomplete: related work items: .*nope/);
});

test('1b: the hierarchy query sends no kinds filter, so every relationship kind comes back', async () => {
  // With `kinds` the live API failed: "In evaluation not implemented yet" (production 2026-12-10).
  let variables = null;
  const client = { asUser: () => ({ requestTeamworkGraph: async (query, vars) => { variables = vars; return { ok: true, status: 200, text: async () => JSON.stringify({ data: { jiraWorkItemHierarchy: { edges: [], pageInfo: { hasNextPage: false } } } }) }; } }) };
  const result = await getWorkItemHierarchy('ari:cloud:jira:c:issue/1', { client, sleep: async () => {} });
  assert.equal(result.ok, true);
  assert.equal('kinds' in variables, false);
  assert.deepEqual(Object.keys(variables).sort(), ['after', 'id']);
});

test('4: with time left, remote links are read for every issue (no fixed cap of 25)', async () => {
  const children = Array.from({ length: 40 }, (_, index) => issue(`MKT-${index + 2}`));
  const read = [];
  const ctx = makeCtx({ getEpicChildren: async () => children, getRemoteLinks: async (key) => { read.push(key); return []; } });
  const result = await discoverLinkedWork(epicSeed(), { budget: UNLIMITED }, ctx);
  assert.equal(read.length, 41);
  assert.equal(result.evidenceLimitations.some((line) => /time budget/.test(line)), false);
});

test('4: mention searches run in batches over every key while time is left', async () => {
  const children = Array.from({ length: 25 }, (_, index) => issue(`MKT-${index + 2}`));
  const batches = [];
  const ctx = makeCtx({ getEpicChildren: async () => children, findPagesMentioningKeys: async (keys) => { batches.push(keys.length); return []; } });
  await discoverLinkedWork(epicSeed(), {}, ctx);
  assert.equal(batches.reduce((sum, size) => sum + size, 0), 26);
  assert.ok(batches.every((size) => size <= MENTION_KEY_BATCH));
});

test('4: when the budget runs out, discovery stops and says how much it read', async () => {
  const children = Array.from({ length: 9 }, (_, index) => issue(`MKT-${index + 2}`));
  const read = [];
  const ctx = makeCtx({
    getEpicChildren: async () => children,
    getRemoteLinks: async (key) => { read.push(key); return []; },
    searchJira: async () => { throw new Error('text search should be skipped'); }
  });
  // The first remote-link read is free; the budget allows two more checks, then it is used.
  const result = await discoverLinkedWork(epicSeed(), { milestone: 'Q1', budget: budgetFor(2) }, ctx);
  assert.equal(read.length, 3);
  const limits = result.evidenceLimitations.join(' ');
  assert.match(limits, /Remote links were read for 3 of 10 issues because the 40-second time budget was used\./);
  assert.match(limits, /text search for possible matches did not run/);
  assert.equal(result.sources.text, 'skipped (time budget)');
});

test('4: changelogs are read in batches while time is left, then the briefing says how many', async () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const recent = '2026-12-10T10:00:00Z';
  const issues = Array.from({ length: 12 }, (_, index) => issue(`MKT-${index + 1}`, { updated: recent }));
  const read = [];
  const deps = {
    resolveSeed: async () => ({ seed: epicSeed() }),
    discoverLinkedWork: async () => ({ issues, pages: [], goals: [], evidenceLimitations: [], seed: epicSeed() }),
    getPreviousBriefing: async () => null,
    getIssueChangelog: async (key) => { read.push(key); return []; },
    now: () => now,
    createBudget: () => budgetFor(1)
  };
  const evidence = await collectEvidence('Q1', 7, {}, deps);
  assert.equal(read.length, CHANGELOG_CONCURRENCY * 2);
  assert.match(evidence.evidenceLimitations.join(' '), new RegExp(`Changelogs were read for ${CHANGELOG_CONCURRENCY * 2} of 12 recently changed issues before the 40-second time budget was used`));

  read.length = 0;
  const all = await collectEvidence('Q1', 7, {}, { ...deps, createBudget: () => UNLIMITED });
  assert.equal(read.length, 12);
  assert.equal(all.evidenceLimitations.length, 0);
});

test('4: the budget is passed to discovery and counts down on its clock', () => {
  let now = 1000;
  const budget = createBudget(40000, () => now);
  assert.equal(budget.seconds, 40);
  assert.equal(budget.expired(), false);
  now += 39999;
  assert.equal(budget.left(), 1);
  now += 1;
  assert.equal(budget.expired(), true);
  assert.equal(budget.left(), 0);
});
