// Improvements that turned documented limitations into features (PR "clear limits A"):
// readable permission errors, the editor as a Confluence mention, version links into the page
// history, and the saved briefing version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { confluenceBase, isAccountId, pageCompareUrl, pageVersionUrl } from '../src/domain/confluence-links.js';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { diffSnapshots } from '../src/domain/changes.js';
import { renderBriefingHtml } from '../src/domain/render.js';
import { evaluateApprovals } from '../src/domain/approvals.js';
import { fromV2Page, normalizePage } from '../src/services/atlassian.js';
import { publishBriefing } from '../src/services/briefing.js';

const PAGE = 'https://site.atlassian.net/wiki/spaces/LD/pages/501/Legal';

test('version and compare links are built only from a Confluence page URL and numeric ids', () => {
  assert.equal(confluenceBase(PAGE), 'https://site.atlassian.net/wiki');
  assert.equal(confluenceBase('/wiki/spaces/LD/pages/1'), '/wiki');
  assert.equal(confluenceBase('https://evil.example/x'), null);
  assert.equal(pageVersionUrl(PAGE, '501', 3), 'https://site.atlassian.net/wiki/pages/viewpage.action?pageId=501&pageVersion=3');
  assert.equal(pageCompareUrl(PAGE, '501', 2, 3), 'https://site.atlassian.net/wiki/pages/diffpagesbyversion.action?pageId=501&selectedPageVersions=2&selectedPageVersions=3');
  assert.equal(pageVersionUrl(PAGE, '501', 'x'), null);
  assert.equal(pageCompareUrl(PAGE, '50 1', 2, 3), null);
  assert.equal(pageVersionUrl('javascript:alert(1)', '1', '1'), null);
});

test('an edited evidence page links to the comparison of the two versions', () => {
  const previous = { generatedAt: '2026-12-01T00:00:00.000Z', pages: [{ id: '501', version: 2 }] };
  const [change] = diffSnapshots(previous, { pages: [{ id: '501', title: 'Legal', version: 3, url: PAGE }] });
  assert.equal(change.url, pageCompareUrl(PAGE, '501', 2, 3));
  const html = renderBriefingHtml(buildDecisionBriefing({ milestone: 'Q1', changes: [change], previousBriefing: previous, generatedAt: new Date('2026-12-10T00:00:00Z') }));
  assert.match(html, /<a href="https:\/\/site\.atlassian\.net\/wiki\/pages\/diffpagesbyversion\.action\?pageId=501&amp;selectedPageVersions=2&amp;selectedPageVersions=3">Compare versions<\/a>/);
});

test('"changed since" links to the exact briefing version it compares against', () => {
  const previous = { generatedAt: '2026-12-01T00:00:00.000Z', pageId: '900', pageUrl: 'https://site.atlassian.net/wiki/spaces/LD/pages/900/B', pageVersion: 4 };
  const briefing = buildDecisionBriefing({ milestone: 'Q1', previousBriefing: previous, generatedAt: new Date('2026-12-10T00:00:00Z') });
  assert.equal(briefing.changedSince.baseline.versionUrl, 'https://site.atlassian.net/wiki/pages/viewpage.action?pageId=900&pageVersion=4');
  assert.match(renderBriefingHtml(briefing), /Open that briefing \(version 4\)/);
  // An old snapshot without a version gets no link, and no error.
  const old = buildDecisionBriefing({ milestone: 'Q1', previousBriefing: { generatedAt: '2026-12-01T00:00:00.000Z' }, generatedAt: new Date('2026-12-10T00:00:00Z') });
  assert.equal(old.changedSince.baseline.versionUrl, null);
});

test('a page read through v2 names its editor as a Confluence user mention, never a stored name', () => {
  const page = normalizePage(fromV2Page({ id: '501', title: 'Legal Review', version: { number: 3, createdAt: '2026-12-09T10:00:00Z', authorId: '712020:abc-123' }, labels: { results: [{ name: 'legal-approved' }] }, body: { storage: { value: '<p>ok</p>' } } }));
  assert.equal(page.lastEditor, null);
  assert.equal(page.lastEditorId, '712020:abc-123');
  const [legal] = evaluateApprovals([page], ['legal']);
  assert.equal(legal.ownerAccountId, '712020:abc-123');
  const html = renderBriefingHtml(buildDecisionBriefing({ milestone: 'Q1', pages: [page], generatedAt: new Date('2026-12-10T00:00:00Z') }));
  assert.match(html, /<ac:link><ri:user ri:account-id="712020:abc-123" \/><\/ac:link>/);
  // Anything that is not an account id is never written into the mention.
  assert.equal(isAccountId('"><script>'), false);
  const bad = renderBriefingHtml(buildDecisionBriefing({ milestone: 'Q1', pages: [{ ...page, lastEditorId: '"><x' }], generatedAt: new Date('2026-12-10T00:00:00Z') }));
  assert.doesNotMatch(bad, /ri:account-id="&quot;|"><x/);
});

/** Publish dependencies with a configurable Confluence failure. */
function deps({ createError, updateError, stored = null } = {}) {
  const saved = [];
  return {
    saved,
    deps: {
      resolveSeed: async () => ({ seed: { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: { id: '1', key: 'MKT-1' }, title: 'Q1' } }),
      discoverLinkedWork: async (seed) => ({ seed, issues: [], pages: [], goals: [], possibleMatches: [], evidenceLimitations: [], sources: {} }),
      getIssueChangelog: async () => [],
      getPreviousBriefing: async () => null,
      getPublishedPage: async () => stored,
      createConfluencePage: async () => { if (createError) throw createError; return { id: '900', version: { number: 1 }, _links: { webui: '/spaces/LD/pages/900' } }; },
      updateConfluencePage: async () => { if (updateError) throw updateError; return { id: '900', version: { number: 5 }, _links: { webui: '/spaces/LD/pages/900' } }; },
      saveBriefing: async (...args) => { saved.push(args); },
      publishMode: 'update',
      now: () => new Date('2026-12-10T00:00:00Z')
    }
  };
}
const refused = (status) => Object.assign(new Error(`Confluence page creation failed (${status}): {}`), { status });

test('no create permission gives a readable message naming the space, and nothing is saved', async () => {
  for (const status of [401, 403]) {
    const { deps: d, saved } = deps({ createError: refused(status) });
    await assert.rejects(publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, d), (error) => error.status === status && /You cannot create pages in the Confluence space "LD"/.test(error.message));
    assert.equal(saved.length, 0);
  }
});

test('no edit permission on the stored page says so instead of a raw 403', async () => {
  const { deps: d } = deps({ updateError: refused(403), stored: { pageId: '900', pageUrl: null } });
  await assert.rejects(publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, d), /You cannot edit the briefing page for this milestone \(page 900\)/);
});

test('the snapshot records the briefing page version after publishing', async () => {
  const { deps: d, saved } = deps({ stored: { pageId: '900', pageUrl: null } });
  await publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, d);
  assert.equal(saved[0][2].pageVersion, 5);
});