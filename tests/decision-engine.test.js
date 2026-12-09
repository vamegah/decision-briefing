import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIssue, assessIssue, buildDecisionBriefing } from '../src/domain/decision-engine.js';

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
  assert.equal(classifyIssue({ status: 'Shipped', statusCategory: 'done' }, now), 'GREEN');
});

test('a custom status "Almost done" with category indeterminate is not green', () => {
  const result = assessIssue({ status: 'Almost done', statusCategory: 'indeterminate', assignee: 'Dana', updated: '2026-11-30T00:00:00Z' }, now);
  assert.equal(result.status, 'AMBER');
  assert.equal(result.level, 'on-track');
});

test('an unresolved blocker makes an issue red, a resolved blocker does not', () => {
  const base = { status: 'In Progress', statusCategory: 'indeterminate', assignee: 'Dana', updated: '2026-11-30T00:00:00Z' };
  const unresolved = assessIssue({ ...base, blockedByKeys: [{ key: 'ENG-9', resolved: false }] }, now);
  assert.equal(unresolved.status, 'RED');
  assert.match(unresolved.risk, /ENG-9/);
  const resolved = assessIssue({ ...base, blockedByKeys: [{ key: 'ENG-9', resolved: true }] }, now);
  assert.equal(resolved.status, 'AMBER');
});

test('overdue work is red even when it is not critical', () => {
  assert.equal(classifyIssue({ status: 'In Progress', priority: 'Low', dueDate: '2026-11-30' }, now), 'RED');
});

test('amber splits into at-risk (due soon, stale, unassigned) and on-track', () => {
  const healthy = { status: 'In Progress', statusCategory: 'indeterminate', assignee: 'Dana', updated: '2026-11-30T00:00:00Z' };
  assert.equal(assessIssue(healthy, now).level, 'on-track');
  assert.match(assessIssue({ ...healthy, dueDate: '2026-12-03' }, now).risk, /within 3 days/);
  assert.match(assessIssue({ ...healthy, updated: '2026-10-01T00:00:00Z' }, now).risk, /No update/);
  assert.match(assessIssue({ ...healthy, assignee: null }, now).risk, /Unassigned/);
  assert.equal(assessIssue({ ...healthy, dueDate: '2026-12-03' }, now).level, 'at-risk');
});

test('red items dominate overall status and every expected approver gets an amber item', () => {
  const result = buildDecisionBriefing({
    milestone: 'Q1 campaign launch',
    generatedAt: now,
    issues: [{ key: 'MKT-1', summary: 'Copy review', status: 'Blocked', priority: 'High', url: 'https://example.atlassian.net/browse/MKT-1' }],
    pages: [{ title: 'Campaign approvals', text: 'Legal review pending', labels: [], url: 'https://example.atlassian.net/wiki/spaces/MKT/pages/1' }]
  });
  assert.equal(result.overall, 'RED');
  assert.equal(result.sections.red.length, 1);
  // One Amber item for Legal (text hint only) and one for Finance (no record).
  assert.equal(result.sections.amber.length, 2);
  assert.equal(result.counts.amber, 2);
});

test('amber on-track and at-risk counts are reported', () => {
  const result = buildDecisionBriefing({
    milestone: 'm',
    generatedAt: now,
    issues: [
      { key: 'A-1', summary: 'a', status: 'In Progress', statusCategory: 'indeterminate', assignee: 'Dana', updated: '2026-11-30T00:00:00Z' },
      { key: 'A-2', summary: 'b', status: 'In Progress', statusCategory: 'indeterminate', assignee: null, updated: '2026-11-30T00:00:00Z' }
    ]
  });
  assert.equal(result.counts.amberOnTrack, 1);
  assert.equal(result.counts.amberAtRisk, 1);
});
