import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIssue, classifyApprovalEvidence, buildDecisionBriefing } from '../src/domain/decision-engine.js';

const now = new Date('2026-12-01T12:00:00Z');

test('open work is amber', () => {
  assert.equal(classifyIssue({ status: 'In Progress', priority: 'Medium' }, now), 'AMBER');
});

test('explicit blocked status is red', () => {
  assert.equal(classifyIssue({ status: 'Blocked', priority: 'High' }, now), 'RED');
});

test('overdue critical unresolved work is red', () => {
  assert.equal(classifyIssue({ status: 'In Progress', priority: 'Highest', dueDate: '2026-11-30' }, now), 'RED');
});

test('completed work is green', () => {
  assert.equal(classifyIssue({ status: 'Done', priority: 'High' }, now), 'GREEN');
});

test('approval evidence must be explicit', () => {
  assert.equal(classifyApprovalEvidence('Legal review approved'), 'GREEN');
  assert.equal(classifyApprovalEvidence('Legal rejected the campaign copy'), 'RED');
  assert.equal(classifyApprovalEvidence('Legal review pending'), 'AMBER');
  assert.equal(classifyApprovalEvidence(''), 'AMBER');
});

test('red items dominate overall status and missing approvals remain amber', () => {
  const result = buildDecisionBriefing({
    milestone: 'Q1 campaign launch',
    generatedAt: now,
    issues: [{ key: 'MKT-1', summary: 'Copy review', status: 'Blocked', priority: 'High', url: 'https://example.atlassian.net/browse/MKT-1' }],
    pages: [{ title: 'Campaign approvals', text: 'Legal review pending', labels: [], url: 'https://example.atlassian.net/wiki/spaces/MKT/pages/1' }]
  });
  assert.equal(result.overall, 'RED');
  assert.equal(result.sections.red.length, 1);
  assert.equal(result.sections.amber.length, 1);
});
