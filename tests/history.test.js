import test from 'node:test';
import assert from 'node:assert/strict';
import { getPreviousBriefing, getPublishedPage, saveBriefing } from '../src/storage/history.js';
import { MAX_SNAPSHOTS } from '../src/config.js';
/**
 * A tiny in-memory stand-in for @forge/kvs. It supports the calls history.js makes:
 * set, get, delete and query().where().limit().cursor().getMany() with a "begins with" filter.
 * Pages are 20 entries, like the real service, so cursor handling is exercised.
 */
function makeStore() {
  const data = new Map();
  return {
    data,
    async set(key, value) { await Promise.resolve(); data.set(key, structuredClone(value)); },
    async get(key) { return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    async delete(key) { data.delete(key); },
    query() {
      const state = { prefix: '', limit: 20, cursor: 0 };
      const query = {
        where(_field, condition) { state.prefix = condition.values[0]; return query; },
        limit(n) { state.limit = Math.min(n, 20); return query; },
        cursor(c) { state.cursor = Number(c); return query; },
        async getMany() {
          const keys = [...data.keys()].filter((key) => key.startsWith(state.prefix)).sort();
          const slice = keys.slice(state.cursor, state.cursor + state.limit);
          const next = state.cursor + state.limit < keys.length ? String(state.cursor + state.limit) : undefined;
          return { results: slice.map((key) => ({ key, value: structuredClone(data.get(key)) })), nextCursor: next };
        }
      };
      return query;
    }
  };
}
const briefing = (generatedAt) => ({ generatedAt, summary: { overall: 'AMBER' }, counts: { green: 1, amber: 2, red: 0 } });
const issue = (key, status) => ({ key, summary: key, status, priority: 'High', assignee: 'Dana', dueDate: null, updated: '2026-12-01T00:00:00Z' });
test('a renamed milestone with the same seed id keeps its baseline', async () => {
  const store = makeStore();
  await saveBriefing('epic:MKT-1', briefing('2026-12-01T10:00:00.000Z'), { milestone: 'Q1 launch', issues: [issue('MKT-2', 'To Do')], store });
  // The user now calls the milestone something else, but the seed (epic:MKT-1) is the same.
  const previous = await getPreviousBriefing('epic:MKT-1', { legacyMilestone: 'Q1 campaign launch', store });
  assert.equal(previous.milestone, 'Q1 launch');
  assert.equal(previous.issueSnapshot[0].key, 'MKT-2');
  assert.equal(await getPreviousBriefing('epic:OTHER-1', { store }), null);
});
test('history is bounded: only the newest MAX_SNAPSHOTS snapshots remain', async () => {
  const store = makeStore();
  for (let day = 1; day <= MAX_SNAPSHOTS + 5; day += 1) {
    await saveBriefing('epic:MKT-1', briefing(`2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`), { store });
  }
  assert.equal(store.data.size, MAX_SNAPSHOTS);
  const newest = await getPreviousBriefing('epic:MKT-1', { store });
  assert.equal(newest.generatedAt, `2026-11-${MAX_SNAPSHOTS + 5}T10:00:00.000Z`);
});
test('since-last-briefing returns the newest snapshot, since-date the newest one at or before the date', async () => {
  const store = makeStore();
  for (const day of ['01', '05', '10']) await saveBriefing('epic:MKT-1', briefing(`2026-11-${day}T10:00:00.000Z`), { store });
  assert.equal((await getPreviousBriefing('epic:MKT-1', { store })).generatedAt, '2026-11-10T10:00:00.000Z');
  assert.equal((await getPreviousBriefing('epic:MKT-1', { sinceDate: '2026-11-07', store })).generatedAt, '2026-11-05T10:00:00.000Z');
  assert.equal(await getPreviousBriefing('epic:MKT-1', { sinceDate: '2026-10-01', store }), null);
});
test('two concurrent saves both persist', async () => {
  const store = makeStore();
  const sameMoment = briefing('2026-12-01T10:00:00.000Z');
  await Promise.all([
    saveBriefing('epic:MKT-1', sameMoment, { issues: [issue('A-1', 'To Do')], store }),
    saveBriefing('epic:MKT-1', sameMoment, { issues: [issue('B-1', 'To Do')], store })
  ]);
  const saved = [...store.data.values()];
  assert.equal(saved.length, 2);
  assert.deepEqual(saved.map((snapshot) => snapshot.issueSnapshot[0].key).sort(), ['A-1', 'B-1']);
});
test('the old single-key format is still read as a baseline, and the stored page id is found', async () => {
  const store = makeStore();
  await store.set('briefing:q1-campaign-launch', { milestone: 'Q1 campaign launch', generatedAt: '2026-11-01T00:00:00.000Z', issueSnapshot: [] });
  const legacy = await getPreviousBriefing('epic:MKT-1', { legacyMilestone: 'Q1 Campaign Launch!', store });
  assert.equal(legacy.generatedAt, '2026-11-01T00:00:00.000Z');
  await saveBriefing('epic:MKT-1', briefing('2026-12-01T10:00:00.000Z'), { pageId: 77, pageUrl: 'https://s/wiki/77', store });
  assert.deepEqual(await getPublishedPage('epic:MKT-1', { store }), { pageId: '77', pageUrl: 'https://s/wiki/77' });
});
