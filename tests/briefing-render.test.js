import test from 'node:test';
import assert from 'node:assert/strict';
import { renderBriefingHtml } from '../src/domain/render.js';

test('briefing renderer includes the three decision sections', () => {
  const html = renderBriefingHtml({
    milestone: 'Q1 campaign', overall: 'AMBER', generatedAt: '2026-12-01T00:00:00.000Z',
    changeSummary: 'No previous briefing found.',
    sections: { green: [], amber: [], red: [] }, decisions: [], evidenceLimitations: []
  });
  assert.match(html, /GREEN — READY/);
  assert.match(html, /AMBER — WATCH/);
  assert.match(html, /RED — DECISION NEEDED/);
});

test('briefing renderer escapes HTML in source text', () => {
  const html = renderBriefingHtml({
    milestone: '<script>alert(1)</script>', overall: 'RED', generatedAt: 'now', changeSummary: '',
    sections: { green: [], amber: [], red: [{ title: '<img src=x>', reason: 'blocked', changed: 'none', owner: 'x', url: 'https://example.com/?a=1&b=2', sourceType: 'Jira' }] },
    decisions: [], evidenceLimitations: []
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;img src=x&gt;/);
});
