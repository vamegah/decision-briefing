import test from 'node:test';
import assert from 'node:assert/strict';
import { getPreviousBriefing, getPublishedPage, isWithinRetention, saveBriefing } from '../src/storage/history.js';
import { MAX_SNAPSHOTS, SNAPSHOT_RETENTION_DAYS } from '../src/config.js';
/**
 * A tiny in-memory stand-in for @forge/kvs. It supports the calls history.js makes:
 * set, get, delete and query().where().limit().cursor().getMany() with a "begins with" filter.
 * Pages are 20 entries, like the real service, so cursor handling is exercised.
 */
function makeStore() {
  const data = new Map();
  return {
    data,
    sets: [],
    async set(key, value, options) { await Promise.resolve(); this.sets.push({ key, options }); data.set(key, structuredClone(value)); },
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
const issue = (key, status) => ({ key, summary: key, status, priority: 'High', assignee: 'Dana', assigneeId: 'acc-dana', dueDate: null, updated: '2026-12-01T00:00:00Z' });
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

test('every snapshot is written with a 365-day TTL', async () => {
  const store = makeStore();
  await saveBriefing('epic:MKT-1', briefing('2026-12-01T10:00:00.000Z'), { milestone: 'Q1 launch', store });
  assert.equal(SNAPSHOT_RETENTION_DAYS, 365);
  assert.deepEqual(store.sets.at(-1).options, { ttl: { value: 365, unit: 'DAYS' } });
});

test('a snapshot older than the retention period is not used as a baseline, even if Forge has not deleted it yet', async () => {
  const store = makeStore();
  const old = new Date(Date.now() - (SNAPSHOT_RETENTION_DAYS + 3) * 86400000).toISOString();
  await saveBriefing('epic:MKT-1', briefing(old), { milestone: 'Q1 launch', pageId: '77', store });
  assert.equal(await getPreviousBriefing('epic:MKT-1', { store }), null);
  // The page id from an expired snapshot is not reused either.
  assert.equal(await getPublishedPage('epic:MKT-1', { store }), null);
  // A snapshot inside the period is still found.
  const recent = new Date(Date.now() - 5 * 86400000).toISOString();
  await saveBriefing('epic:MKT-1', briefing(recent), { milestone: 'Q1 launch', store });
  assert.equal((await getPreviousBriefing('epic:MKT-1', { store })).generatedAt, recent);
});

test('an old-format snapshot past the retention period is ignored too', async () => {
  const store = makeStore();
  const old = new Date(Date.now() - 400 * 86400000).toISOString();
  store.data.set('briefing:q1-launch', { generatedAt: old, overall: 'GREEN' });
  assert.equal(await getPreviousBriefing('epic:MKT-1', { legacyMilestone: 'Q1 launch', store }), null);
});

test('the retention check keeps a snapshot whose date cannot be read rather than hiding it', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  assert.equal(isWithinRetention({ generatedAt: 'not a date' }, now), true);
  assert.equal(isWithinRetention({}, now), true);
  assert.equal(isWithinRetention({ generatedAt: '2025-12-09T00:00:00Z' }, now), true);
  assert.equal(isWithinRetention({ generatedAt: '2025-12-08T23:59:00Z' }, now), false);
});

test('a saved snapshot holds assignee account ids, never display names', async () => {
  const store = makeStore();
  await saveBriefing('epic:MKT-1', briefing('2026-12-01T10:00:00.000Z'), { milestone: 'Q1 launch', issues: [issue('MKT-2', 'To Do')], store });
  const [saved] = [...store.data.values()];
  assert.equal(saved.issueSnapshot[0].assigneeId, 'acc-dana');
  assert.equal('assignee' in saved.issueSnapshot[0], false);
  assert.doesNotMatch(JSON.stringify(saved), /Dana/);
});

test('a saved snapshot keeps the briefing page version, and only an integer', async () => {
  const store = makeStore();
  await saveBriefing('epic:MKT-1', briefing('2026-12-01T10:00:00.000Z'), { milestone: 'Q1', pageId: '900', pageVersion: 7, store });
  await saveBriefing('epic:MKT-2', briefing('2026-12-01T10:00:00.000Z'), { milestone: 'Q1', pageId: '901', pageVersion: '7"', store });
  const values = [...store.data.values()];
  assert.equal(values.find((v) => v.pageId === '900').pageVersion, 7);
  assert.equal(values.find((v) => v.pageId === '901').pageVersion, null);
});
