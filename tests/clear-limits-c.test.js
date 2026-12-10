// PR C of the README "limits" work: approval teams are chosen per request (the optional
// `approvalTeams` input), Legal and Finance stay the default, and every team follows the same
// rules: labels decide, only `-approved` is Green, page text is at most an Amber hint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { readApprovalTeams, teamName, teamList } from '../src/domain/approval-teams.js';
import { evaluateApprovals } from '../src/domain/approvals.js';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { collectEvidence } from '../src/services/briefing.js';
import { discoverLinkedWork } from '../src/services/discovery.js';
import { APPROVAL_LABELS, MAX_APPROVAL_TEAMS } from '../src/config.js';
import { checkBlockers, generateBriefing } from '../src/index.js';

const page = (id, title, extra = {}) => ({ id, title, labels: [], text: '', ...extra });
const byTeam = (items) => Object.fromEntries(items.map((item) => [item.team, item]));

test('no input means Legal and Finance', () => {
  assert.deepEqual(readApprovalTeams(undefined), ['legal', 'finance']);
  assert.deepEqual(readApprovalTeams('  '), ['legal', 'finance']);
  assert.deepEqual(readApprovalTeams([]), ['legal', 'finance']);
});

test('team names become label keys, in order, without duplicates', () => {
  assert.deepEqual(readApprovalTeams('Legal, Finance; Security'), ['legal', 'finance', 'security']);
  assert.deepEqual(readApprovalTeams('Brand review, brand_review, SECURITY'), ['brand-review', 'security']);
  assert.deepEqual(readApprovalTeams(['Security']), ['security']);
});

test('names that cannot be a label, and too many teams, are refused with a readable message', () => {
  assert.throws(() => readApprovalTeams('R&D'), /"R&D" is not a usable approval team name/);
  assert.throws(() => readApprovalTeams('x'), /not a usable/);
  assert.throws(() => readApprovalTeams('legal-approved"'), /not a usable/);
  const many = Array.from({ length: MAX_APPROVAL_TEAMS + 1 }, (_, i) => `team${i}`).join(',');
  assert.throws(() => readApprovalTeams(many), new RegExp(`at most ${MAX_APPROVAL_TEAMS} approval teams`));
});

test('display names and lists read naturally', () => {
  assert.equal(teamName('brand-review'), 'Brand review');
  assert.equal(teamList(['legal', 'finance']), 'Legal and Finance');
  assert.equal(teamList(['legal', 'finance', 'security']), 'Legal, Finance and Security');
});

test('the default labels are unchanged', () => {
  assert.deepEqual(APPROVAL_LABELS, {
    legal: { approved: 'legal-approved', rejected: 'legal-rejected', pending: 'legal-pending' },
    finance: { approved: 'finance-approved', rejected: 'finance-rejected', pending: 'finance-pending' }
  });
});

test('an extra team is read from its own labels with the same precedence', () => {
  const pages = [
    page('1', 'Threat model', { labels: ['Security-Approved'] }),
    page('2', 'Pen test', { labels: ['security-rejected'] }),
    page('3', 'Brand', { labels: ['brand-review-pending'] })
  ];
  const items = byTeam(evaluateApprovals(pages, ['security', 'brand-review', 'legal']));
  assert.equal(items.security.status, 'RED');
  assert.equal(items.security.title, 'Security approval rejected: Pen test');
  assert.equal(items['brand-review'].status, 'AMBER');
  assert.equal(items['brand-review'].state, 'pending');
  assert.equal(items.legal.title, 'No approval record for Legal');
});

test('page text never makes an extra team Green', () => {
  const pages = [page('1', 'Notes', { text: 'Security approved the release. Brand review signed off.' })];
  const items = byTeam(evaluateApprovals(pages, ['security', 'brand-review']));
  for (const item of Object.values(items)) {
    assert.equal(item.status, 'AMBER');
    assert.equal(item.state, 'hint');
  }
  assert.match(items.security.reason, /Add the label "security-approved"/);
  assert.match(items['brand-review'].reason, /Add the label "brand-review-approved"/);
});

test('the teams reach the briefing: one item per requested team, and the limit names them', async () => {
  const deps = {
    resolveSeed: async () => ({ seed: { type: 'text', id: 'text:q1', title: 'Q1' } }),
    discoverLinkedWork: async () => ({ issues: [], pages: [], goals: [], evidenceLimitations: [], seed: { type: 'text', id: 'text:q1', title: 'Q1' } }),
    getPreviousBriefing: async () => null,
    getIssueChangelog: async () => [],
    now: () => new Date('2026-12-10T12:00:00Z')
  };
  const evidence = await collectEvidence('Q1', undefined, { approvalTeams: ['legal', 'security'] }, deps);
  assert.deepEqual(evidence.approvalTeams, ['legal', 'security']);
  assert.deepEqual(evidence.approvals.map((item) => item.team), ['legal', 'security']);
  const briefing = buildDecisionBriefing({ ...evidence, generatedAt: new Date('2026-12-10T12:00:00Z') });
  const titles = briefing.sections.amber.items.map((item) => item.title);
  assert.deepEqual(titles.sort(), ['No approval record for Legal', 'No approval record for Security']);
  assert.ok(briefing.evidenceLimitations.some((line) => line.includes('Legal and Security approval evidence could not be verified')));

  const defaults = await collectEvidence('Q1', undefined, {}, deps);
  assert.deepEqual(defaults.approvals.map((item) => item.team), ['legal', 'finance']);
});

test('approval labels of any team are never used to find pages by a shared epic label', async () => {
  let asked = null;
  const epic = { id: '1', key: 'MKT-1', summary: 'Q1', issueLinks: [], labels: ['security-pending', 'brand-review-approved', 'q1'] };
  const ctx = {
    findPagesByLabels: async (labels) => { asked = labels; return []; },
    getEpicChildren: async () => [], getIssuesByKeys: async () => [], getRemoteLinks: async () => [], getPage: async () => null,
    findPagesMentioningKeys: async () => [], searchJira: async () => [], searchConfluence: async () => []
  };
  await discoverLinkedWork({ type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: epic, title: 'Q1' }, {}, ctx);
  assert.deepEqual(asked, ['q1']);
});

test('the manifest offers approvalTeams on check-blockers and generate-briefing only', () => {
  const manifest = yaml.load(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
  const withInput = manifest.modules.action.filter((action) => action.inputs.approvalTeams).map((action) => action.key);
  assert.deepEqual(withInput.sort(), ['check-blockers', 'generate-briefing']);
  for (const key of withInput) {
    const input = manifest.modules.action.find((action) => action.key === key).inputs.approvalTeams;
    assert.equal(input.required, false);
    assert.equal(input.type, 'string');
    assert.ok(input.description.length <= 255);
  }
});

test('a bad team name stops check-blockers and generate-briefing before any product call', async () => {
  // Both throw while reading the input, so no Jira or Confluence request (and no publish) starts.
  await assert.rejects(checkBlockers({ milestone: 'Q1', approvalTeams: 'R&D' }), /not a usable approval team name/);
  await assert.rejects(generateBriefing({ milestone: 'Q1', spaceKey: 'MKT', approvalTeams: 'R&D' }), /not a usable approval team name/);
});
