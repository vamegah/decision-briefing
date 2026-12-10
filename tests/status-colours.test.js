// Status colours: tinted section panels and a status label on every item on the Confluence
// page, and fixed colour markers in the agent's chat answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDecisionBriefing } from '../src/domain/decision-engine.js';
import { renderBriefingHtml } from '../src/domain/render.js';
import { MAX_PAGE_CHARS } from '../src/config.js';

const issue = (key, extra = {}) => ({ key, summary: `Task ${key}`, status: 'In Progress', statusCategory: 'indeterminate', priority: 'Medium', updated: '2026-12-09T10:00:00Z', url: `https://s.atlassian.net/browse/${key}`, issueLinks: [], blockedByKeys: [], labels: [], ...extra });

function briefing(issues = [], pages = []) {
  return buildDecisionBriefing({ milestone: 'Q1', issues, pages, generatedAt: new Date('2026-12-10T12:00:00Z') });
}
/** The storage-format panel macro of one section (from its title to the end of the macro). */
function panelOf(html, title) {
  const start = html.indexOf(`<ac:structured-macro ac:name="panel"><ac:parameter ac:name="title">${title}`);
  assert.ok(start >= 0, title);
  return html.slice(start, html.indexOf('<ac:rich-text-body>', start));
}

test('each section panel is tinted with its own fixed colours', () => {
  const html = renderBriefingHtml(briefing());
  const expected = {
    'RED — DECISION NEEDED': ['#c53030', '#c53030', '#ffffff', '#fff5f5'],
    'AMBER — WATCH': ['#b7791f', '#f6ad55', '#1a202c', '#fffaf0'],
    'GREEN — READY': ['#16803c', '#16803c', '#ffffff', '#f0fff4']
  };
  for (const [title, [border, titleBg, titleText, background]] of Object.entries(expected)) {
    const panel = panelOf(html, title);
    assert.match(panel, new RegExp(`borderColor">${border}<`));
    assert.match(panel, new RegExp(`titleBGColor">${titleBg}<`));
    assert.match(panel, new RegExp(`titleColor">${titleText}<`));
    assert.match(panel, new RegExp(`bgColor">${background}<`));
  }
});

test('every item starts with a status label in its section colour', () => {
  const done = issue('MKT-1', { status: 'Done', statusCategory: 'done' });
  const blocked = issue('MKT-2', { status: 'Blocked', labels: ['blocked'] });
  const html = renderBriefingHtml(briefing([done, blocked]));
  const label = (colour, text) => `<li><ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${colour}</ac:parameter><ac:parameter ac:name="title">${text}</ac:parameter></ac:structured-macro> <strong>`;
  const itemLine = (key) => html.slice(html.lastIndexOf('<li>', html.indexOf(`${key}: Task ${key}</strong>`)), html.indexOf(`${key}: Task ${key}</strong>`));
  assert.ok(itemLine('MKT-1').startsWith(label('Green', 'GREEN')), 'done issue is Green');
  assert.ok(itemLine('MKT-2').startsWith(label('Red', 'RED')), 'blocked issue is Red');
  // The approval items (no record for Legal and Finance) are Amber.
  const amber = html.split(label('Yellow', 'AMBER')).length - 1;
  assert.ok(amber >= 2, `amber labels: ${amber}`);
});

test('a large briefing with labels on every item still fits the page limit', () => {
  const many = Array.from({ length: 120 }, (_, i) => issue(`MKT-${i + 1}`, i % 3 ? {} : { labels: ['blocked'] }));
  assert.ok(renderBriefingHtml(briefing(many)).length <= MAX_PAGE_CHARS);
});

test('the agent prompt and the skill give each section one fixed marker', () => {
  const prompt = readFileSync(new URL('../resources/agent/prompts/agent-prompt.txt', import.meta.url), 'utf8');
  assert.match(prompt, /\u{1F534} RED — DECISION NEEDED, \u{1F7E0} AMBER — WATCH, \u{1F7E2} GREEN — READY/u);
  assert.match(prompt, /never another one/);
  const skill = readFileSync(new URL('../skills/decision-briefing/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /\u{1F534} Red, \u{1F7E0} Amber, \u{1F7E2} Green/u);
});
