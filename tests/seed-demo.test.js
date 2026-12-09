// Tests for scripts/seed-demo.mjs. None of them touches a network: the dry run is
// checked with a fetch that fails the test if it is ever called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSeedPlan, run } from '../scripts/seed-demo.mjs';

const TODAY = new Date('2026-12-01T00:00:00Z');
const failingFetch = () => { throw new Error('network must not be used'); };

test('plan has the epic, a blocked issue, an overdue critical issue and a Done issue', () => {
  const plan = buildSeedPlan({ today: TODAY });
  assert.equal(plan.epic.issueType, 'Epic');
  const promo = plan.issues.find((i) => i.ref === 'promo');
  const link = plan.links.find((l) => l.to === 'promo');
  assert.equal(link.type, 'Blocks');
  assert.equal(plan.issues.find((i) => i.ref === link.from).transitionToDone, false, 'the blocker stays open');
  assert.ok(promo);
  const overdue = plan.issues.find((i) => i.ref === 'pressKit');
  assert.equal(overdue.priority, 'Highest');
  assert.equal(overdue.dueDate, '2026-11-28');
  assert.ok(plan.issues.some((i) => i.transitionToDone));
});

test('plan has legal approved, pending, rejected labels and a finance page', () => {
  const plan = buildSeedPlan({ today: TODAY });
  const labels = plan.pages.flatMap((p) => p.labels).sort();
  assert.deepEqual(labels, ['finance-pending', 'legal-approved', 'legal-pending', 'legal-rejected']);
  assert.equal(plan.pages.filter((p) => p.linkFromEpic).length, 1, 'one page is linked from the epic');
  assert.ok(plan.stage2.completeIssues.length > 0 && plan.stage2.editPages.length > 0);
});

test('dry run prints the plan and makes no network call', async () => {
  const lines = [];
  const code = await run([], {}, { fetch: failingFetch, log: (l) => lines.push(l), today: TODAY });
  assert.equal(code, 0);
  const output = lines.join('\n');
  assert.match(output, /DRY RUN/);
  assert.match(output, /Q1 Campaign Launch/);
  assert.match(output, /legal-rejected/);
});

test('even with credentials set, no --apply means no network call', async () => {
  const env = { SITE_URL: 'https://example.atlassian.net', ATLASSIAN_EMAIL: 'a@b.c', ATLASSIAN_API_TOKEN: 'secret' };
  const lines = [];
  const code = await run([], env, { fetch: failingFetch, log: (l) => lines.push(l), today: TODAY });
  assert.equal(code, 0);
  assert.ok(!lines.join('\n').includes('secret'));
});

test('--apply without credentials or project keys stops before any request', async () => {
  const lines = [];
  assert.equal(await run(['--apply'], {}, { fetch: failingFetch, log: (l) => lines.push(l) }), 2);
  const env = { SITE_URL: 'http://insecure.example', ATLASSIAN_EMAIL: 'a@b.c', ATLASSIAN_API_TOKEN: 't' };
  assert.equal(await run(['--apply'], env, { fetch: failingFetch, log: (l) => lines.push(l) }), 2);
  const noKeys = { ...env, SITE_URL: 'https://example.atlassian.net' };
  assert.equal(await run(['--apply'], noKeys, { fetch: failingFetch, log: (l) => lines.push(l) }), 2);
});

test('running the script from the command line performs the dry run', () => {
  const script = fileURLToPath(new URL('../scripts/seed-demo.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /DRY RUN/);
});
