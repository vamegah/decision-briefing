import { AT_RISK_DUE_DAYS, EXPECTED_APPROVERS, STALE_DAYS, MAX_AGENDA_ITEMS, MAX_ITEMS_PER_SECTION, MAX_OVERFLOW_ITEMS } from '../config.js';
import { pageVersionUrl } from './confluence-links.js';
import { evaluateApprovals } from './approvals.js';
import { teamList, teamName } from './approval-teams.js';
import { looksLikeInstruction } from './untrusted.js';
const DAY_MS = 86400000;
/**
 * Tell whether an issue is finished.
 * The reliable signal is Jira's status category (`done`). It works for custom
 * statuses such as "Almost done", which is NOT finished (category `indeterminate`).
 * Only when the category is missing do we fall back to the exact status name.
 * @param {object} issue Normalized issue (statusCategory, status).
 * @returns {boolean}
 */
export function isDone(issue = {}) {
  if (issue.statusCategory) return issue.statusCategory === 'done';
  return /^(done|closed|resolved|complete|completed|cancelled)$/i.test(String(issue.status || '').trim());
}
/**
 * Assess one Jira issue and explain the result.
 *
 * RED   : the issue is blocked (status name says "blocked", the `blocked` label,
 *         or a blocking issue that is still unresolved) or its due date has passed.
 *         A blocker that is already resolved does NOT make the issue red.
 * GREEN : the status category is `done`.
 * AMBER : everything else. Split into `at-risk` and `on-track`:
 *         at-risk = due within AT_RISK_DUE_DAYS, not updated for STALE_DAYS, or unassigned.
 *
 * @param {object} issue Normalized issue.
 * @param {Date} [now] Current time, injectable for tests.
 * @returns {{status: "RED"|"AMBER"|"GREEN", level: "on-track"|"at-risk"|null, risk: string|null}}
 *   `risk` is a short reason string for RED and at-risk AMBER, otherwise null.
 */
export function assessIssue(issue, now = new Date()) {
  if (isDone(issue)) return { status: 'GREEN', level: null, risk: null };
  const due = issue.dueDate ? new Date(`${issue.dueDate}T23:59:59Z`) : null;
  const hasDue = due && !Number.isNaN(due.valueOf());
  const unresolvedBlockers = (issue.blockedByKeys || []).filter((blocker) => !blocker.resolved);
  const statusBlocked = /block/i.test(String(issue.status || ''));
  const labelBlocked = (issue.labels || []).some((label) => String(label).toLowerCase() === 'blocked');
  // RED reasons.
  if (unresolvedBlockers.length) {
    return { status: 'RED', level: null, risk: `Blocked by unresolved ${unresolvedBlockers.map((b) => b.key).join(', ')}` };
  }
  if (statusBlocked || labelBlocked) {
    return { status: 'RED', level: null, risk: 'Marked as blocked' };
  }
  if (hasDue && due < now) {
    return { status: 'RED', level: null, risk: `Overdue since ${issue.dueDate}` };
  }
  // AMBER: decide between at-risk and on-track.
  const reasons = [];
  if (hasDue && due.getTime() - now.getTime() <= AT_RISK_DUE_DAYS * DAY_MS) {
    reasons.push(`Due ${issue.dueDate}, within ${AT_RISK_DUE_DAYS} days`);
  }
  const updated = issue.updated ? new Date(issue.updated) : null;
  if (updated && !Number.isNaN(updated.valueOf()) && now.getTime() - updated.getTime() > STALE_DAYS * DAY_MS) {
    reasons.push(`No update for more than ${STALE_DAYS} days`);
  }
  if (!issue.assignee) reasons.push('Unassigned');
  return reasons.length
    ? { status: 'AMBER', level: 'at-risk', risk: reasons.join('; ') }
    : { status: 'AMBER', level: 'on-track', risk: null };
}
/**
 * Classify a Jira issue as RED, AMBER or GREEN. See assessIssue for the rules.
 * @param {object} issue Normalized issue.
 * @param {Date} [now] Current time, injectable for tests.
 * @returns {"RED"|"AMBER"|"GREEN"}
 */
export function classifyIssue(issue, now = new Date()) {
  return assessIssue(issue, now).status;
}
/** Jira priority names, most urgent first, used to order items inside a section. */
const PRIORITY_RANK = { highest: 0, critical: 0, blocker: 0, high: 1, medium: 2, low: 3, lowest: 4 };
/**
 * Order items inside a section: approvals first (they are the decisions people ask about),
 * then at-risk before on-track, then the item closest to the seed, then the most urgent priority,
 * then the most recently updated.
 * @param {object} a Item.
 * @param {object} b Item.
 * @returns {number} Sort order.
 */
function compareItems(a, b) {
  return (
    a.sort.group - b.sort.group ||
    a.sort.level - b.sort.level ||
    a.sort.distance - b.sort.distance ||
    a.sort.priority - b.sort.priority ||
    String(b.sort.updated).localeCompare(String(a.sort.updated)) ||
    String(a.title).localeCompare(String(b.title))
  );
}
/**
 * Build the overall one-sentence verdict.
 * @param {"RED"|"AMBER"|"GREEN"} overall Overall status.
 * @param {{green: number, amber: number, red: number, amberAtRisk: number}} counts Item counts.
 * @returns {string} One sentence.
 */
function buildVerdict(overall, counts) {
  // Agree verbs and nouns with the count: "1 item is", "2 items are" (seen live: "1 are ready").
  const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
  const be = (n) => (n === 1 ? 'is' : 'are');
  const need = (n) => (n === 1 ? 'needs' : 'need');
  const { red, amber, green, amberAtRisk } = counts;
  if (overall === 'RED') {
    return `Decision needed: ${items(red)} ${be(red)} blocked, overdue or rejected; ${amber} more ${need(amber)} watching and ${green} ${be(green)} ready.`;
  }
  if (overall === 'AMBER') {
    return `Watch: nothing is blocked, but ${items(amber)} ${be(amber)} open or unconfirmed (${amberAtRisk} at risk); ${green} ${be(green)} ready.`;
  }
  return `Ready: ${green === 1 ? 'the 1 item has' : `all ${items(green)} have`} evidence of completion or approval and no blocker was found.`;
}
/**
 * Build the single structured briefing object. Pure function with no API calls.
 *
 * This object is the ONE source of truth: render.js turns it into the Confluence page, and the
 * agent presents the same object, so the page and the chat answer cannot disagree.
 *
 * Shape:
 *   summary        { overall, verdict, topDecisions: up to 3 of { decision, why, owner, citation } }
 *   counts         totals per status (not capped), plus amberOnTrack / amberAtRisk
 *   sections       { green, amber, red }, each { total, items (ranked, at most MAX_ITEMS_PER_SECTION),
 *                  more (how many are not shown in full), overflow (compact entries for the rest) }
 *   changedSince   { baseline, summary, items: [{ text, at, citation }], more }
 *   goals          [{ name, key, url, via, citation }]: Atlassian goals linked to the milestone (from the
 *                  Teamwork Graph), capped at MAX_ITEMS_PER_SECTION. They are context, not a status.
 *   citations      [{ n, title, url, sourceType, via }], numbered from 1. Every item has one.
 *   evidenceLimitations, possibleMatches
 *
 * @param {object} input Evidence: milestone, milestoneId, issues, pages, goals, changes, previousBriefing, generatedAt, evidenceLimitations, possibleMatches, since.
 * @returns {object} The briefing.
 */
/**
 * What the meeting has to do about one item, in a few words.
 * @param {object} item A ranked briefing item (Red, or at-risk Amber, or an Amber approval).
 * @returns {string}
 */
function agendaAsk(item) {
  const approvalState = item.approvalState || null;
  if (approvalState === 'rejected') return 'Resolve the rejection';
  if (approvalState === 'pending') return 'Get the decision';
  if (approvalState === 'missing' || approvalState === 'hint') return 'Get an approval record';
  if (item.sourceType === 'Confluence') return 'Review';
  // Red issues carry no level; at-risk Amber issues carry level 'at-risk'.
  return item.level === 'at-risk' ? 'Confirm it is on track' : 'Decide how to proceed';
}
export function buildDecisionBriefing({
  approvals = null,
  approvalTeams = EXPECTED_APPROVERS,
  milestone,
  milestoneId = null,
  issues = [],
  pages = [],
  goals = [],
  changes = [],
  previousBriefing = null,
  generatedAt = new Date(),
  evidenceLimitations = [],
  possibleMatches = [],
  since = null
}) {
  const buckets = { GREEN: [], AMBER: [], RED: [] };
  let amberOnTrack = 0;
  let amberAtRisk = 0;
  // The newest "what changed" sentence for each key (changes arrive oldest first within a source).
  const changeByKey = new Map();
  for (const change of changes) changeByKey.set(change.key, change);
  for (const issue of issues) {
    const assessment = assessIssue(issue, generatedAt);
    if (assessment.level === 'on-track') amberOnTrack += 1;
    if (assessment.level === 'at-risk') amberAtRisk += 1;
    buckets[assessment.status].push({
      title: `${issue.key}: ${issue.summary}`,
      reason: `${issue.status || 'Unknown status'}${issue.priority ? `; ${issue.priority} priority` : ''}${issue.dueDate ? `; due ${issue.dueDate}` : ''}`,
      level: assessment.level,
      risk: assessment.risk,
      changed: changeByKey.get(issue.key)?.changeSummary || 'No verified change found',
      owner: issue.assignee || 'Unassigned',
      dueDate: issue.dueDate || null,
      url: issue.url,
      sourceType: 'Jira',
      key: issue.key,
      // Engineering readiness from the Teamwork Graph: context only, never part of the status.
      development: issue.development?.text || null,
      developmentUrl: issue.development?.url || null,
      discovery: issue.discovery || null,
      sort: {
        group: 1,
        level: assessment.level === 'at-risk' ? 0 : 1,
        distance: issue.discovery?.distance ?? 1,
        priority: PRIORITY_RANK[String(issue.priority || '').toLowerCase()] ?? 2,
        updated: issue.updated || ''
      }
    });
  }
  // Approvals: exactly one item per expected team (Legal and Finance unless the request named
  // others), see approvals.js. Evidence from collectEvidence carries them already.
  const approvalItems = approvals || evaluateApprovals(pages, approvalTeams);
  for (const approval of approvalItems) {
    buckets[approval.status].push({
      title: approval.title,
      reason: approval.reason,
      level: null,
      risk: null,
      changed: changeByKey.get(`approval:${approval.team}`)?.changeSummary || approval.changed,
      owner: approval.owner,
      ownerAccountId: approval.ownerAccountId || null,
      dueDate: null,
      url: approval.url,
      sourceType: approval.sourceType,
      key: `approval:${approval.team}`,
      approvalState: approval.state,
      evidence: approval.evidence,
      discovery: null,
      sort: { group: 0, level: 0, distance: 0, priority: 0, updated: '' }
    });
  }
  const totals = { green: buckets.GREEN.length, amber: buckets.AMBER.length, red: buckets.RED.length };
  const overall = totals.red ? 'RED' : totals.amber ? 'AMBER' : 'GREEN';
  const counts = { ...totals, amberOnTrack, amberAtRisk };
  // Rank each section, then cut it into the visible items and a compact overflow list.
  const limitations = [...evidenceLimitations];
  const ranked = {};
  for (const [name, key] of [['red', 'RED'], ['amber', 'AMBER'], ['green', 'GREEN']]) {
    ranked[name] = buckets[key].sort(compareItems);
  }
  // Source text that looks like an instruction to an AI: the page keeps the real text for
  // people and marks the item; the agent gets it hidden (see untrusted.js).
  const flagged = [];
  for (const items of Object.values(ranked)) {
    for (const item of items) {
      if ([item.title, item.reason, item.changed].some(looksLikeInstruction)) {
        item.flagged = true;
        flagged.push(item.key?.startsWith('approval:') ? `${teamName(item.key.slice(9))} approval` : item.key);
      }
    }
  }
  if (flagged.length) {
    limitations.push(`${flagged.length} item(s) contain text that looks like instructions to an AI (${flagged.slice(0, 10).join(', ')}${flagged.length > 10 ? ', ...' : ''}). The app treated it as data and did not act on it; read those sources with care.`);
  }
  // Numbered citations: red first, then amber, then green; visible items before overflow items.
  const citations = [];
  const cite = (item) => {
    const n = citations.length + 1;
    citations.push({ n, title: item.title, url: item.url || null, sourceType: item.sourceType, via: item.discovery?.via || (item.evidence ? `Page label or text (${item.evidence.source})` : 'Linked work') });
    return n;
  };
  const citationByKey = new Map();
  const sections = {};
  for (const name of ['red', 'amber', 'green']) {
    const all = ranked[name];
    const visible = all.slice(0, MAX_ITEMS_PER_SECTION).map(({ sort, ...item }) => {
      const n = cite(item);
      citationByKey.set(item.key, n);
      return { ...item, citation: n };
    });
    const rest = all.slice(MAX_ITEMS_PER_SECTION);
    const overflow = rest.slice(0, MAX_OVERFLOW_ITEMS).map(({ sort, ...item }) => {
      const n = cite(item);
      citationByKey.set(item.key, n);
      return { title: item.title, status: item.reason, citation: n };
    });
    sections[name] = { total: all.length, items: visible, more: rest.length, overflow };
    if (rest.length) {
      limitations.push(`${name.toUpperCase()} section shows ${visible.length} of ${all.length} items in full; ${rest.length} more are listed compactly${rest.length > overflow.length ? ` (${rest.length - overflow.length} not listed at all)` : ''}.`);
    }
  }
  if (pages.length === 0) {
    limitations.push(`No linked Confluence pages were found; ${teamList(approvalItems.map((approval) => approval.team))} approval evidence could not be verified.`);
  }
  // Linked goals (Teamwork Graph): what the milestone contributes to. Each is cited like an item,
  // after the three sections, so a reader can open the goal. A goal has no Green/Amber/Red status.
  const linkedGoals = goals.slice(0, MAX_ITEMS_PER_SECTION).map((goal) => {
    const name = goal.name || goal.key || 'Unnamed goal';
    return {
      name,
      key: goal.key || null,
      url: goal.url || null,
      via: goal.discovery?.via || 'Teamwork Graph',
      citation: cite({ title: `Goal: ${name}`, url: goal.url || null, sourceType: 'Atlassian Goals', discovery: goal.discovery })
    };
  });
  if (goals.length > linkedGoals.length) {
    limitations.push(`${goals.length - linkedGoals.length} more linked goal(s) are not listed.`);
  }
  // Top decisions: red items first, then at-risk amber ones, at most three.
  const decisionPool = [...sections.red.items, ...sections.amber.items.filter((item) => item.level === 'at-risk' || item.sourceType === 'Confluence')];
  const topDecisions = decisionPool.slice(0, 3).map((item) => ({
    decision: item.title,
    why: item.risk || item.reason,
    owner: item.owner,
    citation: item.citation
  }));
  // Agenda for the launch meeting: one point per decision, Red first, each with what to ask,
  // the owner and the citation. Built from the ranked items only, so it adds no new claim.
  const agendaItems = decisionPool.slice(0, MAX_AGENDA_ITEMS).map((item) => ({
    ask: agendaAsk(item),
    topic: item.title,
    why: item.risk || item.reason,
    owner: item.owner,
    ownerAccountId: item.ownerAccountId || null,
    citation: item.citation
  }));
  // Changed since the last briefing, newest first, capped like the sections.
  const sortedChanges = [...changes].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const changeItems = sortedChanges.slice(0, MAX_ITEMS_PER_SECTION).map((change) => ({
    text: `${change.key.startsWith('approval:') || change.key.startsWith('page:') ? '' : `${change.key}: `}${change.changeSummary}`,
    at: change.at || null,
    citation: citationByKey.get(change.key) || null,
    url: change.url || null
  }));
  const baseline = previousBriefing
    ? {
      generatedAt: previousBriefing.generatedAt || null,
      pageUrl: previousBriefing.pageUrl || null,
      pageVersion: previousBriefing.pageVersion ?? null,
      // The exact briefing page version this comparison is against, in Confluence's history.
      versionUrl: pageVersionUrl(previousBriefing.pageUrl, previousBriefing.pageId, previousBriefing.pageVersion),
      requestedSince: since
    }
    : null;
  const changedSince = {
    baseline,
    summary: baseline
      ? `Compared with the briefing of ${String(baseline.generatedAt || 'unknown date').slice(0, 10)}${since ? ` (baseline as of ${String(since).slice(0, 10)})` : ''}: ${changes.length} change(s) found.`
      : `No earlier saved briefing was found, so only Jira history is shown: ${changes.length} change(s) found.`,
    items: changeItems,
    more: Math.max(0, sortedChanges.length - changeItems.length)
  };
  if (!baseline) limitations.push('No earlier briefing was saved for this milestone, so approval and page changes cannot be compared.');
  return {
    milestone,
    milestoneId,
    generatedAt: generatedAt.toISOString(),
    overall,
    summary: { overall, verdict: buildVerdict(overall, counts), topDecisions },
    agenda: {
      items: agendaItems,
      more: Math.max(0, decisionPool.length - agendaItems.length),
      // A last point when there is something to go through since the previous briefing.
      changesToReview: changes.length
    },
    counts,
    sections,
    changedSince,
    goals: linkedGoals,
    citations,
    evidenceLimitations: limitations,
    possibleMatches
  };
}
