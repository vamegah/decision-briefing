import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateApprovals } from '../src/domain/approvals.js';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';

/** Find the item for one team in the result. */
const forTeam = (items, team) => items.find((item) => item.team === team);

test('approved label makes that team green and records the observed version', () => {
  const items = evaluateApprovals([{ id: '1', title: 'Approvals', labels: ['Legal-Approved'], text: '', version: 3, lastEditor: 'Dana', changedAt: '2026-12-01T10:00:00Z' }]);
  const legal = forTeam(items, 'legal');
  assert.equal(legal.status, 'GREEN');
  assert.equal(legal.evidence.version, 3);
  assert.match(legal.reason, /page version 3, last edited by Dana on 2026-12-01/);
  assert.equal(forTeam(items, 'finance').title, 'No approval record for Finance');
});

test('rejected label is red and pending label is amber', () => {
  const items = evaluateApprovals([
    { id: '1', title: 'A', labels: ['legal-rejected'], text: '' },
    { id: '2', title: 'B', labels: ['finance-pending'], text: '' }
  ]);
  assert.equal(forTeam(items, 'legal').status, 'RED');
  assert.equal(forTeam(items, 'finance').status, 'AMBER');
  assert.equal(forTeam(items, 'finance').state, 'pending');
});

test('a label beats conflicting text, and rejected beats approved', () => {
  const items = evaluateApprovals([
    { id: '1', title: 'A', labels: ['legal-approved'], text: 'Legal has not approved the copy.' },
    { id: '2', title: 'B', labels: ['finance-approved', 'finance-rejected'], text: '' }
  ]);
  assert.equal(forTeam(items, 'legal').status, 'GREEN');
  assert.equal(forTeam(items, 'finance').status, 'RED');
});

test('"Legal has not approved" is an amber hint with the quoted sentence, never green', () => {
  const items = evaluateApprovals([{ id: '1', title: 'Launch notes', labels: [], text: 'Copy is final. Legal has not approved the copy yet. Budget is ready.' }]);
  const legal = forTeam(items, 'legal');
  assert.equal(legal.status, 'AMBER');
  assert.equal(legal.state, 'hint');
  assert.equal(legal.evidence.quote, 'Legal has not approved the copy yet.');
  // Even a plain "approved" sentence stays amber without a label.
  const finance = forTeam(evaluateApprovals([{ id: '1', title: 'x', labels: [], text: 'Finance approved the budget.' }]), 'finance');
  assert.equal(finance.status, 'AMBER');
});

test('missing evidence yields an amber "No approval record" item for each expected team', () => {
  const items = evaluateApprovals([]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.title), ['No approval record for Legal', 'No approval record for Finance']);
  assert.ok(items.every((item) => item.status === 'AMBER' && item.state === 'missing'));
});

test('the briefing never puts a negated legal sentence in the green section', () => {
  const result = buildDecisionBriefing({
    milestone: 'm',
    generatedAt: new Date('2026-12-01T00:00:00Z'),
    pages: [{ id: '1', title: 'Notes', labels: [], text: 'Legal has not approved the copy.' }]
  });
  assert.equal(result.sections.green.length, 0);
});
