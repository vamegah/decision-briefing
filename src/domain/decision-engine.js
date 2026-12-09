import { AT_RISK_DUE_DAYS, STALE_DAYS } from '../config.js';
import { evaluateApprovals } from './approvals.js';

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

/**
 * Build the Green/Amber/Red briefing from issues, pages and changes. Pure function with no API calls.
 * @param {object} input Evidence: milestone, issues, pages, changes, previousBriefing, generatedAt, evidenceLimitations.
 * @returns {object} Briefing with overall status, counts (including amber on-track and at-risk), sections, changes and decisions.
 */
export function buildDecisionBriefing({ milestone, issues = [], pages = [], changes = [], previousBriefing = null, generatedAt = new Date(), evidenceLimitations = [] }) {
  const buckets = { GREEN: [], AMBER: [], RED: [] };
  let amberOnTrack = 0;
  let amberAtRisk = 0;

  for (const issue of issues) {
    const assessment = assessIssue(issue, generatedAt);
    if (assessment.level === 'on-track') amberOnTrack += 1;
    if (assessment.level === 'at-risk') amberAtRisk += 1;
    buckets[assessment.status].push({
      title: `${issue.key}: ${issue.summary}`,
      reason: `${issue.status || 'Unknown status'}${issue.priority ? ` · ${issue.priority} priority` : ''}${issue.dueDate ? ` · due ${issue.dueDate}` : ''}`,
      level: assessment.level,
      risk: assessment.risk,
      changed: changes.find((change) => change.key === issue.key)?.changeSummary || 'No verified change found',
      owner: issue.assignee || 'Unassigned',
      dueDate: issue.dueDate || null,
      url: issue.url,
      sourceType: 'Jira',
      discovery: issue.discovery || null
    });
  }

  // Approvals: exactly one item per expected team (Legal, Finance), see approvals.js.
  for (const approval of evaluateApprovals(pages)) {
    buckets[approval.status].push({
      title: approval.title,
      reason: approval.reason,
      changed: approval.changed,
      owner: approval.owner,
      dueDate: null,
      url: approval.url,
      sourceType: approval.sourceType,
      evidence: approval.evidence
    });
  }

  const green = buckets.GREEN;
  const amber = buckets.AMBER;
  const red = buckets.RED;
  const overall = red.length ? 'RED' : amber.length ? 'AMBER' : 'GREEN';
  const changeSummary = previousBriefing
    ? `Previous briefing found (${previousBriefing.generatedAt || 'date unavailable'}). ${changes.length} Jira issue(s) with verified updates in the lookback window.`
    : `No previous saved briefing was found. ${changes.length} Jira issue(s) with verified updates in the lookback window.`;

  return {
    milestone,
    overall,
    generatedAt: generatedAt.toISOString(),
    counts: { green: green.length, amber: amber.length, red: red.length, amberOnTrack, amberAtRisk },
    sections: { green, amber, red },
    changes: changes.slice(0, 20),
    changeSummary,
    evidenceLimitations: [
      ...evidenceLimitations,
      ...(pages.length === 0 ? ['No matching Confluence pages were found; Legal and Finance approval evidence could not be verified.'] : [])
    ],
    decisions: red.slice(0, 3).map((item) => ({ decision: item.title, owner: item.owner, source: item.url }))
  };
}
