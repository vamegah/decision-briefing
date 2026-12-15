// The verdict sentence agrees with its counts ("1 is ready", "3 are ready").
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const issue = (key, extra = {}) => ({ key, summary: key, status: 'In Progress', statusCategory: 'indeterminate', priority: 'Medium', assignee: 'A', updated: '2026-12-09T10:00:00Z', issueLinks: [], blockedByKeys: [], labels: [], ...extra });
const done = (key) => issue(key, { status: 'Done', statusCategory: 'done' });
const verdict = (issues, pages = []) => buildDecisionBriefing({ milestone: 'Q1', issues, pages, generatedAt: NOW }).summary.verdict;
const approved = [{ id: '1', title: 'A', labels: ['legal-approved', 'finance-approved'], text: '' }];

test('red: singular and plural counts read correctly', () => {
  assert.equal(verdict([issue('X-1', { dueDate: '2026-12-01' }), done('X-2')], approved), 'Decision needed: 1 item is blocked, overdue or rejected; 0 more need watching and 3 are ready.');
  assert.equal(verdict([issue('X-1', { dueDate: '2026-12-01' }), issue('X-2', { dueDate: '2026-12-02' }), issue('X-3')]), 'Decision needed: 2 items are blocked, overdue or rejected; 3 more need watching and 0 are ready.');
  assert.match(verdict([issue('X-1', { dueDate: '2026-12-01' }), done('X-2')], [{ id: '1', title: 'A', labels: ['legal-approved'], text: '' }]), /; 1 more needs watching and 2 are ready\.$/);
});

test('amber and green: singular and plural counts read correctly', () => {
  assert.match(verdict([issue('X-1')], approved), /^Watch: nothing is blocked, but 1 item is open or unconfirmed \(0 at risk\); 2 are ready\.$/);
  assert.match(verdict([done('X-1')], [{ id: '1', title: 'A', labels: ['legal-approved'], text: '' }]), /but 1 item is open or unconfirmed .*; 2 are ready\.$/);
  assert.equal(verdict([done('X-1')], approved), 'Ready: all 3 items have evidence of completion or approval and no blocker was found.');
});
