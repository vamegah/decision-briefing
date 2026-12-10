// Two additions:
//  - Engineering readiness: pull requests, builds and deployments linked to each issue, read
//    from the Teamwork Graph (jiraWorkItemDevelopmentArtifacts). Context only, never a status.
//  - After a publish, the epic in Jira links to the briefing page (one remote link per page).
import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { summarizeDevelopment } from '../src/domain/development.js';
import { collectEvidence, publishBriefing } from '../src/services/briefing.js';
import { linkBriefingToIssue } from '../src/services/atlassian.js';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { renderBriefingHtml } from '../src/domain/render.js';
import { UNLIMITED } from '../src/services/budget.js';
import { routePath } from './helpers/forge-route.js';

const pr = (status, at = '2026-12-09T10:00:00Z', url = `https://github.example/pr/${status}`) => ({ __typename: 'ExternalPullRequest', status, lastUpdatedAt: at, url });
// The query aliases `state` (a String on builds, an enum on deployments).
const build = (state, at) => ({ __typename: 'ExternalBuild', buildState: state, lastUpdatedAt: at, url: 'https://ci.example/b' });
const deploy = (type, state, at) => ({ __typename: 'ExternalDeployment', deploymentState: state, lastUpdatedAt: at, environment: { type }, url: 'https://ci.example/d' });
const issue = (n, extra = {}) => ({ id: String(n), key: `MKT-${n}`, summary: `Task ${n}`, status: 'In Progress', statusCategory: 'indeterminate', priority: 'Medium', updated: '2026-11-01T00:00:00Z', url: `https://s.atlassian.net/browse/MKT-${n}`, issueLinks: [], blockedByKeys: [], labels: [], ...extra });
const epicSeed = { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: issue(1), title: 'Q1', url: 'https://s.atlassian.net/browse/MKT-1' };

test('no pull request, build or deployment means no development summary', () => {
  assert.equal(summarizeDevelopment([]), null);
  assert.equal(summarizeDevelopment([{ __typename: 'ExternalBranch' }, { __typename: 'ExternalCommit' }]), null);
});

test('the summary counts pull requests, takes the newest build and the newest deployment per environment', () => {
  const summary = summarizeDevelopment([
    pr('MERGED', '2026-12-01T00:00:00Z'), pr('OPEN', '2026-12-02T00:00:00Z', 'https://github.example/pr/7'),
    build('SUCCESSFUL', '2026-12-01T00:00:00Z'), build('FAILED', '2026-12-03T00:00:00Z'),
    deploy('STAGING', 'FAILED', '2026-12-01T00:00:00Z'), deploy('STAGING', 'SUCCESSFUL', '2026-12-04T00:00:00Z'), deploy('PRODUCTION', 'IN_PROGRESS', '2026-12-05T00:00:00Z')
  ]);
  assert.deepEqual(summary.pullRequests, { MERGED: 1, OPEN: 1 });
  assert.equal(summary.latestBuild, 'FAILED');
  assert.deepEqual(summary.deployments, [{ environment: 'PRODUCTION', state: 'IN_PROGRESS' }, { environment: 'STAGING', state: 'SUCCESSFUL' }]);
  assert.equal(summary.text, '2 pull requests (1 open, 1 merged); latest build failed; production deployment in progress; deployed to staging');
  // The link goes to the open pull request.
  assert.equal(summary.url, 'https://github.example/pr/7');
});

function evidenceDeps({ artifacts, budget = UNLIMITED, issues = [issue(2), issue(3)] } = {}) {
  const asked = [];
  return {
    asked,
    deps: {
      resolveSeed: async () => ({ seed: epicSeed }),
      discoverLinkedWork: async () => ({ issues, pages: [], goals: [], evidenceLimitations: [], seed: epicSeed }),
      getPreviousBriefing: async () => null,
      getIssueChangelog: async () => [],
      getDevelopmentArtifacts: async (ari) => { asked.push(ari); return artifacts(ari); },
      now: () => new Date('2026-12-10T12:00:00Z'),
      createBudget: () => budget
    }
  };
}

test('each issue gets its development summary; the status is not changed', async () => {
  const { deps, asked } = evidenceDeps({ artifacts: (ari) => ({ ok: true, data: ari.endsWith('/2') ? [pr('OPEN')] : [], error: null }) });
  const evidence = await collectEvidence('Q1', undefined, { cloudId: 'c1' }, deps);
  assert.deepEqual(asked, ['ari:cloud:jira:c1:issue/2', 'ari:cloud:jira:c1:issue/3']);
  assert.equal(evidence.issues.find((item) => item.key === 'MKT-2').development.text, '1 pull request (1 open)');
  assert.equal(evidence.issues.find((item) => item.key === 'MKT-3').development, null);
  assert.equal(evidence.evidenceLimitations.length, 0);

  const briefing = buildDecisionBriefing({ ...evidence, generatedAt: new Date('2026-12-10T12:00:00Z') });
  const item = briefing.sections.amber.items.find((entry) => entry.key === 'MKT-2');
  assert.equal(item.development, '1 pull request (1 open)');
  const html = renderBriefingHtml(briefing);
  assert.match(html, /<em>Development:<\/em> 1 pull request \(1 open\) \(<a href="https:\/\/github.example\/pr\/OPEN">open<\/a>\)<br\/>/);
});

test('no development data at all, or a failing query, is an evidence limit; no cloud id reads nothing', async () => {
  const empty = evidenceDeps({ artifacts: () => ({ ok: true, data: [], error: null }) });
  const none = await collectEvidence('Q1', undefined, { cloudId: 'c1' }, empty.deps);
  assert.match(none.evidenceLimitations.join(' '), /No pull requests, builds or deployments were found in the Teamwork Graph/);

  const failing = evidenceDeps({ artifacts: () => ({ ok: false, data: null, error: 'Teamwork Graph returned errors: no' }) });
  const failed = await collectEvidence('Q1', undefined, { cloudId: 'c1' }, failing.deps);
  assert.match(failed.evidenceLimitations.join(' '), /Teamwork Graph unavailable or incomplete: development activity: Teamwork Graph returned errors: no/);

  const skipped = evidenceDeps({ artifacts: () => { throw new Error('must not be called'); } });
  await collectEvidence('Q1', undefined, {}, skipped.deps);
  assert.equal(skipped.asked.length, 0);
});

test('development reads stop when the time budget is used, and say how many were read', async () => {
  let checks = 0;
  const budget = { seconds: 40, left: () => 0, expired: () => (checks += 1) > 1 };
  const issues = Array.from({ length: 12 }, (_, i) => issue(i + 2));
  // Changelogs are not read here (no recent updates), so the budget checks are all development reads.
  const { deps, asked } = evidenceDeps({ artifacts: () => ({ ok: true, data: [pr('MERGED')], error: null }), budget, issues });
  const evidence = await collectEvidence('Q1', undefined, { cloudId: 'c1' }, deps);
  assert.equal(asked.length, 10);
  assert.match(evidence.evidenceLimitations.join(' '), /Development activity \(pull requests, builds, deployments\) was read for 10 of 12 issues before the 40-second time budget was used/);
});

function publishDeps({ seed = epicSeed, pageUrl = 'https://s.atlassian.net/wiki/spaces/LD/pages/900', linkError = null } = {}) {
  const links = [];
  const webui = pageUrl.replace('https://s.atlassian.net/wiki', '');
  return {
    links,
    deps: {
      resolveSeed: async () => ({ seed }),
      discoverLinkedWork: async () => ({ seed, issues: [], pages: [], goals: [], possibleMatches: [], evidenceLimitations: [], sources: {} }),
      getIssueChangelog: async () => [],
      getPreviousBriefing: async () => null,
      getPublishedPage: async () => null,
      createConfluencePage: async () => ({ id: '900', version: { number: 1 }, _links: pageUrl.startsWith('https://') ? { base: 'https://s.atlassian.net/wiki', webui } : { webui: pageUrl } }),
      updateConfluencePage: async () => { throw new Error('not used'); },
      linkBriefingToIssue: async (args) => { links.push(args); if (linkError) throw linkError; return { id: 1 }; },
      saveBriefing: async () => {},
      publishMode: 'update',
      now: () => new Date('2026-12-10T00:00:00Z')
    }
  };
}

test('after a publish the epic links to the briefing page', async () => {
  const { deps, links } = publishDeps();
  const result = await publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, deps);
  assert.deepEqual(links, [{ issueKey: 'MKT-1', pageId: '900', pageUrl: 'https://s.atlassian.net/wiki/spaces/LD/pages/900', title: 'Decision Briefing: Q1' }]);
  assert.deepEqual(result.jiraLink, { linked: true, issueKey: 'MKT-1' });
});

test('a page link relative to the site is made absolute from the epic URL', async () => {
  const { deps, links } = publishDeps({ pageUrl: '/spaces/LD/pages/900' });
  await publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, deps);
  assert.equal(links[0].pageUrl, 'https://s.atlassian.net/wiki/spaces/LD/pages/900');
});

test('a failed link never undoes the publish, and says why', async () => {
  const { deps } = publishDeps({ linkError: Object.assign(new Error('Jira remote link on MKT-1 failed (403)'), { status: 403 }) });
  const result = await publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, deps);
  assert.equal(result.published, true);
  assert.equal(result.jiraLink.linked, false);
  assert.match(result.jiraLink.reason, /You cannot add links to MKT-1 in Jira, so the briefing was published but not linked/);
});

test('a page seed is not linked from Jira', async () => {
  const { deps, links } = publishDeps({ seed: { type: 'page', id: 'page:5', pageId: '5', title: 'Plan' } });
  const result = await publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, deps);
  assert.equal(links.length, 0);
  assert.equal(result.jiraLink.linked, false);
});

test('the link request is one POST with a fixed globalId per page, as the user', async () => {
  const original = api.asUser;
  const calls = [];
  api.asUser = () => ({ requestJira: async (url, options) => { calls.push({ path: routePath(url), options }); return { status: 201, ok: true, text: async () => JSON.stringify({ id: 10001 }) }; } });
  try {
    const result = await linkBriefingToIssue({ issueKey: 'MKT-1', pageId: '900', pageUrl: 'https://s.atlassian.net/wiki/spaces/LD/pages/900', title: 'Decision Briefing: Q1' });
    assert.deepEqual(result, { id: 10001 });
    assert.equal(calls[0].path, '/rest/api/3/issue/MKT-1/remotelink');
    assert.equal(calls[0].options.method, 'POST');
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.globalId, 'decision-briefing:confluence-page:900');
    assert.deepEqual(body.object.url, 'https://s.atlassian.net/wiki/spaces/LD/pages/900');
    await assert.rejects(linkBriefingToIssue({ issueKey: 'MKT-1', pageId: '900', pageUrl: '/wiki/x', title: 't' }), /no absolute URL/);
    await assert.rejects(linkBriefingToIssue({ issueKey: 'not a key', pageId: '900', pageUrl: 'https://x', title: 't' }), /not a Jira issue key/);
    assert.equal(calls.length, 1);
  } finally {
    api.asUser = original;
  }
});
