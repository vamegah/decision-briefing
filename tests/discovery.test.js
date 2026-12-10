import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSeed, discoverLinkedWork, isBriefingPage } from '../src/services/discovery.js';
import { briefingTitle } from '../src/services/briefing.js';

const issue = (key, extra = {}) => ({ id: key.replace(/\D/g, ''), key, summary: `Summary ${key}`, status: 'In Progress', statusCategory: 'indeterminate', issueLinks: [], ...extra });
const page = (id, title, extra = {}) => ({ id, title, labels: [], text: '', ...extra });

/** A fake set of readers. Each can be overridden per test. */
function makeCtx(overrides = {}) {
  return {
    findEpics: async () => [],
    findPagesByTitle: async () => [],
    findPagesMentioningKeys: async () => [],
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
    findPagesByLabels: async () => [],
    ...overrides
  };
}

test('one matching epic becomes the seed with a canonical id', async () => {
  const ctx = makeCtx({ findEpics: async () => [issue('MKT-1')] });
  const result = await resolveSeed('Q1 launch', undefined, ctx);
  assert.equal(result.seed.id, 'epic:MKT-1');
});

test('two matching seeds return needsInput seed with candidates', async () => {
  const ctx = makeCtx({ findEpics: async () => [issue('MKT-1'), issue('MKT-2')] });
  const result = await resolveSeed('Q1 launch', undefined, ctx);
  assert.equal(result.needsInput, 'seed');
  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates[0].key, 'MKT-1');
});

test('an exact name match or a seedKey resolves an otherwise ambiguous milestone', async () => {
  const epics = [{ ...issue('MKT-1'), summary: 'Q1 launch' }, { ...issue('MKT-2'), summary: 'Q1 launch retro' }];
  const ctx = makeCtx({ findEpics: async () => epics, getIssue: async (key) => issue(key) });
  assert.equal((await resolveSeed('Q1 launch', undefined, ctx)).seed.key, 'MKT-1');
  assert.equal((await resolveSeed('anything', 'mkt-2', ctx)).seed.key, 'MKT-2');
});

test('page seeds and the text fallback seed are supported', async () => {
  const pageCtx = makeCtx({ findPagesByTitle: async () => [page('55', 'Launch plan')] });
  assert.equal((await resolveSeed('Launch plan', undefined, pageCtx)).seed.id, 'page:55');
  assert.equal((await resolveSeed('Nothing Here', undefined, makeCtx())).seed.id, 'text:nothing-here');
});

test('discovery finds items through link, graph and text, each with discovery.source and via', async () => {
  const epic = issue('MKT-1', { issueLinks: [{ type: 'Blocks', relationship: 'is blocked by', inward: 'ENG-7', outward: undefined }] });
  const ctx = makeCtx({
    getEpicChildren: async () => [issue('MKT-2')],
    getIssuesByKeys: async () => [issue('ENG-7')],
    getRemoteLinks: async (key) => (key === 'MKT-2' ? [{ url: 'https://s.atlassian.net/wiki/spaces/MKT/pages/101/Copy', title: 'Copy' }] : []),
    getPage: async (id) => page(id, `Page ${id}`),
    findPagesMentioningKeys: async () => [{ page: page('102', 'Notes'), key: 'MKT-2' }],
    getLinkedConfluencePages: async () => ({ ok: true, data: [{ id: 'ari:cloud:confluence:c1:page/103' }], error: null }),
    getWorkItemGoals: async () => ({ ok: true, data: [{ id: 'g1', name: 'Grow' }], error: null }),
    searchJira: async () => [issue('MKT-9')],
    searchConfluence: async () => [page('104', 'Text only')]
  });
  const seed = { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: epic, title: 'Q1' };
  const result = await discoverLinkedWork(seed, { milestone: 'Q1', cloudId: 'c1' }, ctx);

  const bySource = (items, source) => items.filter((item) => item.discovery.source === source).map((item) => item.key || item.id);
  assert.deepEqual(bySource(result.issues, 'link').sort(), ['ENG-7', 'MKT-1', 'MKT-2']);
  // With a real seed, text-only hits are only POSSIBLE matches: not in the sections.
  assert.deepEqual(bySource(result.issues, 'text'), []);
  assert.deepEqual(result.possibleMatches.map((match) => match.key).sort(), ['104', 'MKT-9']);
  assert.deepEqual(bySource(result.pages, 'link').sort(), ['101', '102']);
  assert.deepEqual(bySource(result.pages, 'graph'), ['103']);
  assert.deepEqual(bySource(result.pages, 'text'), []);
  assert.equal(result.issues.find((item) => item.key === 'MKT-1').discovery.distance, 0);
  assert.equal(result.issues.find((item) => item.key === 'MKT-2').discovery.distance, 1);
  assert.ok([...result.issues, ...result.pages].every((item) => item.discovery.source && item.discovery.via));
  assert.equal(result.goals[0].name, 'Grow');
  assert.equal(result.evidenceLimitations.length, 0);
});

test('Teamwork Graph errors and empty results never throw and appear in evidenceLimitations', async () => {
  const seed = { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: issue('MKT-1'), title: 'Q1' };

  const failing = makeCtx({
    getWorkItemGoals: async () => ({ ok: false, data: null, error: 'Teamwork Graph returned errors: boom' }),
    getPage: async (id) => page(id, 'p')
  });
  const failed = await discoverLinkedWork(seed, { cloudId: 'c1' }, failing);
  assert.match(failed.evidenceLimitations.join(' '), /Teamwork Graph unavailable or incomplete: .*boom/);

  const empty = await discoverLinkedWork(seed, { cloudId: 'c1' }, makeCtx());
  assert.match(empty.evidenceLimitations.join(' '), /returned no results/);

  const noCloud = await discoverLinkedWork(seed, {}, makeCtx());
  assert.match(noCloud.evidenceLimitations.join(' '), /cloud id/);
});

test('a failing Jira read is reported as a limitation instead of throwing', async () => {
  const seed = { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: issue('MKT-1'), title: 'Q1' };
  const ctx = makeCtx({ getEpicChildren: async () => { throw new Error('Jira search failed (500)'); } });
  const result = await discoverLinkedWork(seed, { cloudId: 'c1' }, ctx);
  assert.match(result.evidenceLimitations.join(' '), /Children of MKT-1 could not be read: Jira search failed/);
});
test('with no seed (text seed) text hits stay in the evidence, with distance 3', async () => {
  const ctx = makeCtx({ searchJira: async () => [issue('MKT-9')] });
  const result = await discoverLinkedWork({ type: 'text', id: 'text:q1', title: 'Q1' }, { milestone: 'Q1' }, ctx);
  assert.equal(result.issues[0].discovery.source, 'text');
  assert.equal(result.issues[0].discovery.distance, 3);
  assert.equal(result.possibleMatches.length, 0);
});
test('a page that was longer than the excerpt limit is reported in evidenceLimitations', async () => {
  const seed = { type: 'page', id: 'page:5', pageId: '5', title: 'Plan', page: page('5', 'Plan', { truncated: true, issueKeys: [] }) };
  const result = await discoverLinkedWork(seed, {}, makeCtx());
  assert.ok(result.evidenceLimitations.some((line) => /excerpt limit/.test(line)));
});

test('the app never uses its own published briefing page as a seed or as evidence', async () => {
  // Seen live 2026-12-10 once search worked: the briefing names the epic's keys, so the
  // mention and text searches found it. It must not cite itself or show as "changed".
  const own = page('7569410', briefingTitle('Q1 campaign launch', 'update', new Date()), { text: 'MKT-1' });
  const stamped = page('7569411', briefingTitle('Q1 campaign launch', 'new', new Date()), { text: 'MKT-1' });
  const plan = page('501', 'Q1 campaign launch plan', { text: 'Plan for MKT-1' });
  assert.equal(isBriefingPage(own), true);
  assert.equal(isBriefingPage(stamped), true);
  assert.equal(isBriefingPage(plan), false);

  // As a seed: the title search finds the briefing and the plan; only the plan is used.
  const seedCtx = makeCtx({ findPagesByTitle: async () => [own, plan] });
  assert.equal((await resolveSeed('Q1 campaign launch', undefined, seedCtx)).seed.id, 'page:501');

  // As evidence: mention search and text search both return it; it is left out.
  const epic = issue('MKT-1', { issueType: 'Epic', summary: 'Q1 campaign launch' });
  const ctx = makeCtx({
    // The real reader returns { page, key } pairs.
    findPagesMentioningKeys: async () => [{ page: own, key: 'MKT-1' }, { page: plan, key: 'MKT-1' }],
    searchConfluence: async () => [stamped],
    getIssue: async () => epic
  });
  const found = await discoverLinkedWork({ type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: epic, title: epic.summary }, { milestone: 'Q1 campaign launch' }, ctx);
  const ids = [...found.pages.map((item) => item.id), ...found.possibleMatches.map((item) => item.key)];
  assert.ok(ids.includes('501'), 'the plan page is found');
  assert.equal(ids.includes('7569410'), false, 'the published briefing is not evidence');
  assert.equal(ids.includes('7569411'), false, 'a time-stamped briefing is not evidence either');
});
