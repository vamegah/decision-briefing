import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIssue, assessIssue, buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { renderBriefingHtml } from '../src/domain/render.js';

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
  assert.equal(result.sections.red.total, 1);
  // One Amber item for Legal (text hint only) and one for Finance (no record).
  assert.equal(result.sections.amber.total, 2);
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

test('goals linked through the Teamwork Graph are listed with a citation, and have no status', () => {
  const goal = { id: 'ari:cloud:townsquare::goal/1', key: 'TOWN-1', name: 'Grow Q1 revenue', url: 'https://home.atlassian.com/o/x/goal/TOWN-1', discovery: { source: 'graph', via: 'Teamwork Graph: goal linked to MKT-1' } };
  const briefing = buildDecisionBriefing({ milestone: 'Q1 launch', issues: [], pages: [], goals: [goal], generatedAt: new Date('2026-12-10T00:00:00Z') });
  assert.equal(briefing.goals.length, 1);
  const [linked] = briefing.goals;
  assert.equal(linked.name, 'Grow Q1 revenue');
  assert.equal(linked.via, 'Teamwork Graph: goal linked to MKT-1');
  const citation = briefing.citations.find((item) => item.n === linked.citation);
  assert.deepEqual({ title: citation.title, sourceType: citation.sourceType, url: citation.url }, { title: 'Goal: Grow Q1 revenue', sourceType: 'Atlassian Goals', url: goal.url });
  // Goals are context: they are not counted in Green, Amber or Red.
  const withoutGoal = buildDecisionBriefing({ milestone: 'Q1 launch', issues: [], pages: [], generatedAt: new Date('2026-12-10T00:00:00Z') });
  assert.deepEqual(briefing.counts, withoutGoal.counts);
  assert.equal(briefing.overall, withoutGoal.overall);
  for (const name of ['red', 'amber', 'green']) {
    assert.equal(briefing.sections[name].items.some((item) => String(item.title).includes('Grow Q1 revenue')), false);
  }
});

test('the page shows linked goals under the summary, escaped, with a safe link', () => {
  const goals = [
    { name: 'Grow <Q1> revenue', url: 'https://home.atlassian.com/goal/1', discovery: { via: 'Teamwork Graph: goal linked to MKT-1' } },
    { name: 'No link goal', url: 'javascript:alert(1)', discovery: { via: 'Teamwork Graph' } }
  ];
  const html = renderBriefingHtml(buildDecisionBriefing({ milestone: 'Q1 launch', goals, generatedAt: new Date('2026-12-10T00:00:00Z') }));
  assert.match(html, /<h2>Linked goals<\/h2>/);
  assert.ok(html.indexOf('Linked goals') < html.indexOf('RED'), 'goals come before the sections');
  assert.match(html, /<a href="https:\/\/home\.atlassian\.com\/goal\/1">Grow &lt;Q1&gt; revenue<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /found by: Teamwork Graph: goal linked to MKT-1/);
});

test('with no linked goals the page has no goals heading', () => {
  const html = renderBriefingHtml(buildDecisionBriefing({ milestone: 'Q1 launch', generatedAt: new Date('2026-12-10T00:00:00Z') }));
  assert.doesNotMatch(html, /Linked goals/);
});
