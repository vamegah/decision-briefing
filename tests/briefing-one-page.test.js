import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { renderBriefingHtml } from '../src/domain/render.js';
import { countMissingFromSnapshot, describeChangelogEntry, diffSnapshots } from '../src/domain/changes.js';
import { publishBriefing, briefingTitle } from '../src/services/briefing.js';
import { MAX_ITEMS_PER_SECTION, MAX_PAGE_CHARS } from '../src/config.js';
import { NOW, epic40Issues, epic40Pages } from './fixtures/epic-40.js';
/** Build the briefing for the 40-issue fixture. */
function fixtureBriefing(extra = {}) {
  return buildDecisionBriefing({ milestone: 'Q1 launch', milestoneId: 'epic:MKT-0', issues: epic40Issues(), pages: epic40Pages(), generatedAt: NOW, ...extra });
}
test('a 40-issue epic renders at most MAX_ITEMS_PER_SECTION items per section, each with a citation', () => {
  const briefing = fixtureBriefing();
  assert.equal(briefing.sections.red.total + briefing.sections.amber.total + briefing.sections.green.total, 42); // 40 issues + Legal + Finance
  for (const name of ['red', 'amber', 'green']) {
    const section = briefing.sections[name];
    assert.ok(section.items.length <= MAX_ITEMS_PER_SECTION, `${name} shows too many items`);
    assert.equal(section.more, section.total - section.items.length);
    assert.ok(section.items.every((item) => Number.isInteger(item.citation) && item.citation > 0));
    assert.ok(section.overflow.every((item) => Number.isInteger(item.citation)));
  }
  // Citation numbers are unique and sequential, so "[n]" in the page points at exactly one source.
  assert.deepEqual(briefing.citations.map((citation) => citation.n), briefing.citations.map((_, index) => index + 1));
  assert.ok(briefing.evidenceLimitations.some((line) => /section shows/i.test(line)));
  assert.equal(briefing.summary.overall, 'RED');
  assert.ok(briefing.summary.topDecisions.length <= 3 && briefing.summary.topDecisions.length > 0);
});
test('the rendered storage format is below MAX_PAGE_CHARS, escaped, with the summary on top and a sources footer', () => {
  const html = renderBriefingHtml(fixtureBriefing());
  assert.ok(html.length < MAX_PAGE_CHARS, `page is ${html.length} characters`);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(html.indexOf('Executive summary') < html.indexOf('RED — DECISION NEEDED'));
  assert.match(html, /ac:name="expand"/);
  assert.match(html, /<h2>Sources<\/h2>/);
  assert.match(html, /\[1\]/);
});
test('a very long briefing is shortened to fit MAX_PAGE_CHARS and says so', () => {
  const many = Array.from({ length: 900 }, (_, i) => ({ ...epic40Issues()[39], id: `x${i}`, key: `BIG-${i}`, summary: `Task ${i} ` + 'long words '.repeat(150) }));
  const briefing = buildDecisionBriefing({ milestone: 'Huge', issues: many, pages: [], generatedAt: NOW });
  const html = renderBriefingHtml(briefing);
  assert.ok(html.length <= MAX_PAGE_CHARS, `page is ${html.length} characters`);
  assert.match(html, /shortened to fit the length limit/);
});
test('changelog entries become plain sentences with who, from, to and date', () => {
  const change = describeChangelogEntry({ key: 'MKT-4', at: '2026-12-03T09:00:00.000+0000', author: 'Dana', items: [{ field: 'status', from: 'In Review', to: 'Blocked' }] });
  assert.equal(change.changeSummary, 'Moved from In Review to Blocked on 3 Dec by Dana');
});
test('snapshot diffs report issue, approval and page-version changes', () => {
  const previous = {
    generatedAt: '2026-11-20T00:00:00.000Z',
    issueSnapshot: [{ key: 'MKT-1', status: 'To Do', assigneeId: 'acc-dana', dueDate: null, priority: 'High' }],
    approvals: [{ team: 'legal', state: 'pending' }],
    pages: [{ id: '501', version: 2 }]
  };
  const issues = [{ key: 'MKT-1', status: 'Done', assignee: 'Dana', assigneeId: 'acc-dana', dueDate: null, priority: 'High' }, { key: 'MKT-2', status: 'To Do' }];
  const approvals = [{ team: 'legal', state: 'approved', evidence: { observedAt: '2026-11-29T10:00:00Z' } }];
  const pages = [{ id: '501', title: 'Copy', version: 3 }];
  const text = diffSnapshots(previous, { issues, approvals, pages }).map((change) => `${change.key}: ${change.changeSummary}`).join('\n');
  assert.match(text, /MKT-1: Moved from To Do to Done since the briefing of 20 Nov/);
  assert.match(text, /MKT-2: New in the evidence/);
  assert.match(text, /approval:legal: legal approval changed from pending to approved/);
  assert.match(text, /page:501: Page "Copy" was edited \(version 2 to 3\)/);
  assert.deepEqual(diffSnapshots(null, { issues }), []);
});
/** Fake readers and writers for the publish tests, recording every call. */
function makeDeps(overrides = {}) {
  const log = { created: [], updated: [], saved: [] };
  const deps = {
    resolveSeed: async () => ({ seed: { type: 'epic', id: 'epic:MKT-0', key: 'MKT-0', title: 'Q1 launch' } }),
    discoverLinkedWork: async (seed) => ({ seed, issues: epic40Issues(), pages: epic40Pages(), goals: [], possibleMatches: [], evidenceLimitations: [] }),
    getIssueChangelog: async () => [],
    getPreviousBriefing: async () => null,
    getPublishedPage: async () => null,
    saveBriefing: async (id, briefing, details) => { log.saved.push({ id, briefing, details }); },
    createConfluencePage: async (args) => { log.created.push(args); return { id: '900', version: { number: 1 }, _links: { base: 'https://s/wiki', webui: '/spaces/M/pages/900' } }; },
    updateConfluencePage: async (args) => { log.updated.push(args); return { id: args.pageId, version: { number: 2 }, _links: { base: 'https://s/wiki', webui: `/spaces/M/pages/${args.pageId}` } }; },
    publishMode: 'update',
    now: () => NOW,
    ...overrides
  };
  return { deps, log };
}
test('update mode creates the page the first time, then updates the stored page (version + 1) instead of creating', async () => {
  const first = makeDeps();
  const created = await publishBriefing({ milestone: 'Q1 launch', spaceKey: 'MKT' }, first.deps);
  assert.equal(created.action, 'created');
  assert.equal(first.log.created[0].title, 'Decision Briefing: Q1 launch');
  assert.equal(first.log.saved[0].id, 'epic:MKT-0');
  assert.equal(first.log.saved[0].details.pageId, '900');
  const second = makeDeps({ getPublishedPage: async () => ({ pageId: '900', pageUrl: 'https://s/wiki/spaces/M/pages/900' }) });
  const updated = await publishBriefing({ milestone: 'Q1 launch', spaceKey: 'MKT' }, second.deps);
  assert.equal(updated.action, 'updated');
  assert.equal(updated.pageVersion, 2);
  assert.equal(second.log.created.length, 0);
  assert.equal(second.log.updated[0].pageId, '900');
  assert.equal(updated.briefing.summary.overall, 'RED');
});
test('update mode recreates the page when the stored page was deleted (404)', async () => {
  const gone = Object.assign(new Error('gone'), { status: 404 });
  const { deps, log } = makeDeps({ getPublishedPage: async () => ({ pageId: '5', pageUrl: null }), updateConfluencePage: async () => { throw gone; } });
  const result = await publishBriefing({ milestone: 'Q1 launch', spaceKey: 'MKT' }, deps);
  assert.equal(result.action, 'created');
  assert.equal(log.created.length, 1);
});
test('new mode always creates a time-stamped page and never looks up a stored page', async () => {
  const { deps, log } = makeDeps({ publishMode: 'new', getPublishedPage: async () => { throw new Error('must not be called'); } });
  const result = await publishBriefing({ milestone: 'Q1 launch', spaceKey: 'MKT' }, deps);
  assert.equal(result.title, 'Decision Briefing: Q1 launch (2026-12-01 12:00 UTC)');
  assert.equal(log.created.length, 1);
  assert.equal(briefingTitle('X', 'update', NOW), 'Decision Briefing: X');
});
test('an ambiguous seed publishes nothing', async () => {
  const { deps, log } = makeDeps({ resolveSeed: async () => ({ needsInput: 'seed', candidates: [{ key: 'A-1' }, { key: 'A-2' }] }) });
  const result = await publishBriefing({ milestone: 'Q1', spaceKey: 'MKT' }, deps);
  assert.equal(result.published, false);
  assert.equal(result.needsInput, 'seed');
  assert.equal(log.created.length + log.updated.length, 0);
});

test('a briefing for a user who sees less never names what only the publisher could see', () => {
  // The saved snapshot was written from a user who could see MKT-9 and the rejected Legal page.
  const previous = {
    generatedAt: '2026-11-20T00:00:00.000Z',
    issueSnapshot: [{ key: 'MKT-1', status: 'To Do' }, { key: 'MKT-9', summary: 'Secret item', status: 'To Do' }],
    approvals: [{ team: 'legal', state: 'rejected', pageId: '503' }, { team: 'finance', state: 'pending', pageId: '502' }],
    pages: [{ id: '502', version: 1 }, { id: '503', title: 'Legal Review: Promo Terms', version: 1 }]
  };
  // This user sees MKT-1 and page 502 only; Legal now reads "approved" from another page.
  const issues = [{ key: 'MKT-1', status: 'To Do' }];
  const pages = [{ id: '502', version: 1 }, { id: '501', version: 1 }];
  const approvals = [{ team: 'legal', state: 'approved' }, { team: 'finance', state: 'approved' }];
  const changes = diffSnapshots(previous, { issues, approvals, pages });
  const text = JSON.stringify(changes);
  assert.doesNotMatch(text, /MKT-9|Secret item/, 'no key of an item the user cannot see');
  assert.doesNotMatch(text, /rejected/, 'no state read from a page the user cannot see');
  assert.doesNotMatch(text, /Promo Terms|503/);
  // A change whose old evidence the user can see is still reported.
  assert.match(text, /finance approval changed from pending to approved/);
  // Only the count of missing items is available, for the evidence limits.
  assert.equal(countMissingFromSnapshot(previous, issues), 1);
  assert.equal(countMissingFromSnapshot(null, issues), 0);
});

test('a reassignment is found by account id and shows only the current name', () => {
  const previous = { generatedAt: '2026-11-20T00:00:00.000Z', issueSnapshot: [{ key: 'MKT-1', status: 'To Do', assigneeId: 'acc-dana' }] };
  const moved = diffSnapshots(previous, { issues: [{ key: 'MKT-1', status: 'To Do', assignee: 'Lee', assigneeId: 'acc-lee' }] });
  assert.equal(moved.length, 1);
  assert.match(moved[0].changeSummary, /^Reassigned to Lee since/);
  // The same person under a new display name is not a reassignment.
  const renamed = diffSnapshots(previous, { issues: [{ key: 'MKT-1', status: 'To Do', assignee: 'Dana R.', assigneeId: 'acc-dana' }] });
  assert.deepEqual(renamed, []);
  // An old snapshot that still holds a name is compared by name until it expires.
  const legacy = { generatedAt: '2026-11-20T00:00:00.000Z', issueSnapshot: [{ key: 'MKT-1', status: 'To Do', assignee: 'Dana' }] };
  assert.match(diffSnapshots(legacy, { issues: [{ key: 'MKT-1', status: 'To Do', assignee: 'Lee', assigneeId: 'acc-lee' }] })[0].changeSummary, /Reassigned to Lee/);
});
