/**
 * Approval evidence for the expected teams: Legal and Finance by default, or the teams a user
 * asked for in this request (see approval-teams.js).
 *
 * Rule of this module: LABELS ARE AUTHORITATIVE, FREE TEXT IS ONLY A HINT.
 *  - A Confluence label such as `legal-approved` is a deliberate act, so it
 *    decides the status (`<team>-approved`, `-rejected`, `-pending`; see approvalLabelsFor in config.js).
 *  - A sentence in a page ("Legal has approved the copy") is only a hint. It
 *    is shown as AMBER with the quoted sentence so a person can check it.
 *    Text alone never makes an item GREEN.
 *  - If there is no label and no text for an expected team, the team still
 *    gets an AMBER item: "No approval record for Legal". Missing evidence is
 *    never dropped silently.
 *
 * Confluence does not tell us who added a label or when, so we do not claim
 * that. Instead we record what we observed: the label names, the page version
 * number, the last editor and the time of that version.
 *
 * This file is pure logic. It makes no API calls.
 */

import { approvalLabelsFor, EXPECTED_APPROVERS } from '../config.js';
import { teamName } from './approval-teams.js';

/** Words that tell us a sentence is about each default team. Other teams are matched by their own name. */
const TEAM_TERMS = {
  legal: /\b(legal|privacy|compliance|regulatory|brand review|counsel)\b/i,
  finance: /\b(finance|budget|purchase order|funding|cfo)\b/i
};

/** Words that say a decision was NOT made (yet) or was refused. */
const NEGATION = /\b(not|never|no|hasn't|hasn\u2019t|haven't|isn't|isn\u2019t|without|yet to|waiting (?:for|on)|awaiting|pending|outstanding|still needs?)\b/i;
const REJECTION = /\b(rejected|denied|declined|refused|non-compliant|compliance failure)\b/i;
const APPROVAL = /\b(approved|approval granted|signed off|sign-off|cleared|accepted)\b/i;

/** Longest quoted sentence we keep, so one long paragraph cannot flood the briefing. */
const QUOTE_CHARS = 200;

/**
 * The pattern that tells us a sentence is about a team.
 * @param {string} team Team key, for example "brand-review".
 * @returns {RegExp} For a team without its own word list, the team name ("brand review").
 */
function teamPattern(team) {
  if (TEAM_TERMS[team]) return TEAM_TERMS[team];
  return new RegExp(`\\b${team.split('-').join('[\\s-]+')}\\b`, 'i');
}

/**
 * Find which approval labels (if any) a page carries for one team.
 * Matching ignores upper and lower case.
 * @param {object} page Normalized page (needs `labels`).
 * @param {string} team Team key, for example "legal".
 * @returns {{approved: string|null, rejected: string|null, pending: string|null}} The label found for each state.
 */
function labelsForTeam(page, team) {
  const configured = approvalLabelsFor(team);
  const present = new Set((page.labels || []).map((label) => String(label).toLowerCase()));
  const found = { approved: null, rejected: null, pending: null };
  for (const state of Object.keys(found)) {
    const label = configured[state];
    if (label && present.has(label.toLowerCase())) found[state] = label;
  }
  return found;
}

/**
 * Pick the first sentence in the page text that is about the team and mentions a decision.
 * @param {object} page Normalized page (needs `text`).
 * @param {string} team Team key.
 * @returns {string|null} The sentence, shortened to QUOTE_CHARS, or null.
 */
function findHintSentence(page, team) {
  const pattern = teamPattern(team);
  const sentences = String(page.text || '').split(/(?<=[.!?])\s+|\n+/);
  const hit = sentences.find((sentence) => pattern.test(sentence) && (APPROVAL.test(sentence) || REJECTION.test(sentence) || NEGATION.test(sentence)));
  return hit ? hit.trim().slice(0, QUOTE_CHARS) : null;
}

/**
 * Describe the page version that carried the evidence.
 * @param {object} page Normalized page.
 * @returns {string} For example "page version 3, last edited by Dana on 2026-12-01".
 */
function observedText(page) {
  const version = page.version != null ? `page version ${page.version}` : 'page version unknown';
  const editor = page.lastEditor ? `, last edited by ${page.lastEditor}` : '';
  const when = page.changedAt ? ` on ${String(page.changedAt).slice(0, 10)}` : '';
  return `${version}${editor}${when}`;
}

/**
 * Evaluate approval evidence for each expected team across the discovered pages.
 *
 * Precedence for labels (across all pages): rejected beats approved beats pending.
 * Output has exactly one item per expected team.
 *
 * @param {object[]} pages Normalized pages (labels, text, version, lastEditor, changedAt, title, url).
 * @param {string[]} [expected] Teams that must have a record. Defaults to EXPECTED_APPROVERS.
 * @returns {{team: string, state: string, status: "GREEN"|"AMBER"|"RED", title: string, reason: string, changed: string, owner: string, url: string|null, sourceType: string, evidence: object}[]}
 *   `state` is one of approved, rejected, pending (labels) or hint, missing.
 */
export function evaluateApprovals(pages = [], expected = EXPECTED_APPROVERS) {
  return expected.map((team) => {
    const name = teamName(team);

    // 1. Labels decide.
    for (const state of ['rejected', 'approved', 'pending']) {
      const page = pages.find((candidate) => labelsForTeam(candidate, team)[state]);
      if (!page) continue;
      const label = labelsForTeam(page, team)[state];
      const status = state === 'approved' ? 'GREEN' : state === 'rejected' ? 'RED' : 'AMBER';
      return {
        team,
        state,
        status,
        title: `${name} approval ${state}: ${page.title || 'Confluence page'}`,
        reason: `Label "${label}" observed on ${observedText(page)}. Confluence does not record who added the label.`,
        changed: page.changedAt ? `Page updated ${page.changedAt}` : 'No verified change found',
        owner: page.lastEditor || page.owner || 'Not identified',
        ownerAccountId: page.lastEditorId || null,
        url: page.url || null,
        sourceType: 'Confluence',
        evidence: {
          source: 'label',
          labels: [label],
          pageId: page.id || null,
          pageTitle: page.title || null,
          version: page.version ?? null,
          lastEditor: page.lastEditor || null,
          observedAt: page.changedAt || null,
          quote: null
        }
      };
    }

    // 2. Text is only a hint. Always AMBER, with the quoted sentence.
    for (const page of pages) {
      const quote = findHintSentence(page, team);
      if (!quote) continue;
      return {
        team,
        state: 'hint',
        status: 'AMBER',
        title: `${name} approval unconfirmed: ${page.title || 'Confluence page'}`,
        reason: `Page text says: "${quote}". This is a text hint only. Add the label "${approvalLabelsFor(team).approved}" after ${name} signs off.`,
        changed: page.changedAt ? `Page updated ${page.changedAt}` : 'No verified change found',
        owner: page.lastEditor || page.owner || 'Not identified',
        ownerAccountId: page.lastEditorId || null,
        url: page.url || null,
        sourceType: 'Confluence',
        evidence: {
          source: 'text',
          labels: [],
          pageId: page.id || null,
          pageTitle: page.title || null,
          version: page.version ?? null,
          lastEditor: page.lastEditor || null,
          observedAt: page.changedAt || null,
          quote
        }
      };
    }

    // 3. Nothing found. Say so instead of dropping the team.
    return {
      team,
      state: 'missing',
      status: 'AMBER',
      title: `No approval record for ${name}`,
      reason: `No ${name} approval label or statement was found on the ${pages.length} linked page(s). A missing record is an evidence gap, not a rejection.`,
      changed: 'No verified change found',
      owner: 'Not identified',
      ownerAccountId: null,
      url: null,
      sourceType: 'Confluence',
      evidence: { source: 'none', labels: [], pageId: null, pageTitle: null, version: null, lastEditor: null, observedAt: null, quote: null }
    };
  });
}
