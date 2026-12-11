// Two additions: the "Agenda for the launch meeting" on the briefing, and the "Decision
// briefing" card on Jira epics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { renderBriefingHtml } from '../src/domain/render.js';
import { epicCardStatus } from '../src/epic-card.js';
import { MAX_AGENDA_ITEMS } from '../src/config.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const issue = (key, extra = {}) => ({ key, summary: `Task ${key}`, status: 'In Progress', statusCategory: 'indeterminate', priority: 'Medium', assignee: 'Dana', updated: '2026-12-09T10:00:00Z', url: `https://s.atlassian.net/browse/${key}`, issueLinks: [], blockedByKeys: [], labels: [], ...extra });
const page = (id, title, labels) => ({ id, title, labels, text: '', version: 2, url: `https://s.atlassian.net/wiki/pages/${id}` });

test('the agenda lists the decisions in order with what to ask, the owner and the citation', () => {
  const briefing = buildDecisionBriefing({
    milestone: 'Q1',
    generatedAt: NOW,
    issues: [
      issue('MKT-2', { dueDate: '2026-12-01' }),
      issue('MKT-3', { dueDate: '2026-12-12' }),
      issue('MKT-4', { status: 'Done', statusCategory: 'done' })
    ],
    pages: [page('1', 'Promo Terms', ['legal-rejected']), page('2', 'Budget', ['finance-pending'])],
    changes: [{ key: 'MKT-3', at: '2026-12-09T10:00:00Z', changeSummary: 'Status changed' }]
  });
  const asks = briefing.agenda.items.map((item) => [item.ask, item.topic]);
  assert.deepEqual(asks.find(([, topic]) => topic.startsWith('MKT-2')), ['Decide how to proceed', 'MKT-2: Task MKT-2']);
  assert.deepEqual(asks.find(([, topic]) => topic.startsWith('MKT-3')), ['Confirm it is on track', 'MKT-3: Task MKT-3']);
  assert.equal(asks.find(([, topic]) => /Legal approval rejected/.test(topic))[0], 'Resolve the rejection');
  assert.equal(asks.find(([, topic]) => /Finance approval pending/.test(topic))[0], 'Get the decision');
  // Done work is not on the agenda; Red comes first; every point is cited.
  assert.equal(asks.some(([, topic]) => topic.startsWith('MKT-4')), false);
  assert.ok(briefing.agenda.items.every((item) => Number.isInteger(item.citation)));
  assert.equal(briefing.agenda.changesToReview, 1);

  const html = renderBriefingHtml(briefing);
  assert.ok(html.indexOf('<h2>Agenda for the launch meeting</h2>') < html.indexOf('<h2>Changed since last briefing</h2>'));
  assert.match(html, /<li><strong>Decide how to proceed:<\/strong> MKT-2: Task MKT-2 \[\d+\] \(owner: Dana\)<\/li>/);
  assert.match(html, /<li><strong>Review:<\/strong> 1 change\(s\) since the last briefing/);
});

test('the agenda is capped and says how many more points there are', () => {
  const overdue = Array.from({ length: MAX_AGENDA_ITEMS + 3 }, (_, i) => issue(`MKT-${i + 10}`, { dueDate: '2026-12-01' }));
  const briefing = buildDecisionBriefing({ milestone: 'Q1', generatedAt: NOW, issues: overdue, pages: [] });
  assert.equal(briefing.agenda.items.length, MAX_AGENDA_ITEMS);
  assert.ok(briefing.agenda.more >= 3);
  assert.match(renderBriefingHtml(briefing), /more item\(s\) in the Red and Amber sections below/);
});

test('with nothing to decide the agenda says so', () => {
  const briefing = buildDecisionBriefing({ milestone: 'Q1', generatedAt: NOW, issues: [issue('MKT-4', { status: 'Done', statusCategory: 'done' })], pages: [page('1', 'A', ['legal-approved', 'finance-approved'])] });
  assert.equal(briefing.agenda.items.length, 0);
  assert.match(renderBriefingHtml(briefing), /Nothing needs a decision/);
});

const snapshot = { pageId: '7569410', pageUrl: 'https://s.atlassian.net/wiki/spaces/LD/pages/7569410', pageVersion: 12, generatedAt: '2026-12-10T21:27:00Z', overall: 'RED', counts: { red: 3, amber: 5, green: 1, amberOnTrack: 3, amberAtRisk: 2 }, issueSnapshot: [{ key: 'MKT-9', summary: 'Secret plan' }] };

test('the epic card shows the last briefing when the viewer can open its page', async () => {
  const asked = [];
  const status = await epicCardStatus({ issueKey: 'msd-19' }, {
    getPreviousBriefing: async (id) => { asked.push(id); return snapshot; },
    getPage: async (id) => { asked.push(id); return { id, url: 'x' }; }
  });
  assert.deepEqual(asked, ['epic:MSD-19', '7569410']);
  assert.deepEqual(status, { state: 'ready', issueKey: 'MSD-19', overall: 'RED', counts: { red: 3, amber: 5, green: 1 }, generatedAt: '2026-12-10T21:27:00Z', pageUrl: snapshot.pageUrl, pageVersion: 12 });
  // Nothing from the evidence itself goes to the card.
  assert.equal(JSON.stringify(status).includes('Secret plan'), false);
});

test('the epic card shows no counts to a viewer who cannot open the briefing page', async () => {
  const status = await epicCardStatus({ issueKey: 'MSD-19' }, { getPreviousBriefing: async () => snapshot, getPage: async () => null });
  assert.deepEqual(status, { state: 'hidden', issueKey: 'MSD-19' });
});

test('the epic card handles no briefing, a bad key and a failing read', async () => {
  assert.deepEqual(await epicCardStatus({ issueKey: 'MSD-19' }, { getPreviousBriefing: async () => null, getPage: async () => { throw new Error('not called'); } }), { state: 'none', issueKey: 'MSD-19' });
  assert.equal((await epicCardStatus({ issueKey: 'not a key' })).state, 'error');
  const failed = await epicCardStatus({ issueKey: 'MSD-19' }, { getPreviousBriefing: async () => { throw new Error('kvs down'); } });
  assert.deepEqual(failed, { state: 'error', issueKey: 'MSD-19', message: 'The briefing status could not be read. Try again later.' });
});

test('the card front end only shows what the resolver returns, with the three colours', () => {
  const source = readFileSync(new URL('../src/frontend/epic-card.jsx', import.meta.url), 'utf8');
  assert.match(source, /invoke\('getBriefingStatus'\)/);
  assert.match(source, /RED: 'removed', AMBER: 'moved', GREEN: 'success'/);
  for (const state of ['none', 'hidden', 'error']) assert.match(source, new RegExp(`status\\.state === '${state}'`));
  // No product call from the browser: everything goes through the resolver.
  assert.doesNotMatch(source, /requestJira|requestConfluence|fetch\(/);
});
