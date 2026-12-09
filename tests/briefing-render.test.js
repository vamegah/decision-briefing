import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBriefingHtml } from '../src/domain/render.js';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
const emptySection = { total: 0, items: [], more: 0, overflow: [] };
/** A minimal briefing object in the new structured shape. */
function makeBriefing(overrides = {}) {
  return {
    milestone: 'Q1 campaign', overall: 'AMBER', generatedAt: '2026-12-01T00:00:00.000Z',
    summary: { overall: 'AMBER', verdict: 'Watch: nothing is blocked.', topDecisions: [] },
    counts: {},
    sections: { green: emptySection, amber: emptySection, red: emptySection },
    changedSince: { baseline: null, summary: 'No earlier saved briefing was found.', items: [], more: 0 },
    citations: [], evidenceLimitations: [], possibleMatches: [],
    ...overrides
  };
}
test('briefing renderer includes the three decision sections, the summary and the changed section', () => {
  const html = renderBriefingHtml(makeBriefing());
  assert.match(html, /GREEN — READY/);
  assert.match(html, /AMBER — WATCH/);
  assert.match(html, /RED — DECISION NEEDED/);
  assert.match(html, /Executive summary/);
  assert.match(html, /Changed since last briefing/);
  assert.match(html, /ac:name="status"/);
  assert.match(html, /Evidence limits/);
});
test('briefing renderer escapes HTML in source text and blocks non-http links', () => {
  const item = { title: '<img src=x>', reason: 'blocked', changed: 'none', owner: 'x', url: 'https://example.com/?a=1&b=2', sourceType: 'Jira', citation: 1 };
  const bad = { ...item, title: 'bad link', url: 'javascript:alert(1)', citation: 2 };
  const html = renderBriefingHtml(makeBriefing({
    milestone: '<script>alert(1)</script>',
    sections: { green: emptySection, amber: emptySection, red: { total: 2, items: [item, bad], more: 0, overflow: [] } },
    citations: [{ n: 1, title: '<img src=x>', url: item.url, sourceType: 'Jira', via: 'x' }]
  }));
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /a=1&amp;b=2/);
  assert.doesNotMatch(html, /javascript:/);
});
test('structured briefing carries a summary, citations and a verdict sentence', () => {
  const briefing = buildDecisionBriefing({
    milestone: 'm', generatedAt: new Date('2026-12-01T12:00:00Z'),
    issues: [{ key: 'A-1', summary: 'x', status: 'Blocked', priority: 'High', url: 'https://e/browse/A-1' }]
  });
  assert.equal(briefing.summary.overall, 'RED');
  assert.match(briefing.summary.verdict, /^Decision needed/);
  assert.equal(briefing.summary.topDecisions[0].citation, 1);
});
