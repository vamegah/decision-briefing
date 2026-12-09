const APPROVED_TERMS = /\b(approved|approval granted|signed off|accepted|cleared)\b/i;
const REJECTED_TERMS = /\b(rejected|denied|not approved|blocked by legal|compliance failure|non-compliant)\b/i;
const LEGAL_TERMS = /\b(legal|privacy|compliance|regulatory|brand review)\b/i;
const FINANCE_TERMS = /\b(finance|budget|purchase order|funding)\b/i;

/**
 * Classify a Jira issue as RED (blocked, or overdue and critical), AMBER (open or overdue) or GREEN (done).
 * @param {object} issue Normalized issue.
 * @param {Date} [now] Current time, injectable for tests.
 * @returns {"RED"|"AMBER"|"GREEN"}
 */
export function classifyIssue(issue, now = new Date()) {
  const status = String(issue.status || '').toLowerCase();
  const priority = String(issue.priority || '').toLowerCase();
  const dueDate = issue.dueDate ? new Date(`${issue.dueDate}T23:59:59Z`) : null;
  const overdue = dueDate && !Number.isNaN(dueDate.valueOf()) && dueDate < now && !isDone(status);
  const blocked = status.includes('block') || Boolean(issue.blockedBy) || (issue.labels || []).some((label) => /block/i.test(label));
  const critical = ['highest', 'blocker', 'critical'].includes(priority);

  if (blocked || (overdue && critical)) return 'RED';
  if (!isDone(status) || overdue) return 'AMBER';
  return 'GREEN';
}

/**
 * Tell whether a status name means the work is finished.
 * @param {string} [status] Jira status name.
 * @returns {boolean}
 */
export function isDone(status = '') {
  return /done|closed|resolved|complete|cancelled/i.test(String(status));
}

/**
 * Classify approval text: rejection wins, then approval, otherwise AMBER because evidence is missing.
 * @param {string} [text] Page text.
 * @param {string[]} [labels] Page labels.
 * @returns {"RED"|"AMBER"|"GREEN"}
 */
export function classifyApprovalEvidence(text = '', labels = []) {
  const content = `${text} ${(labels || []).join(' ')}`;
  if (REJECTED_TERMS.test(content)) return 'RED';
  if (APPROVED_TERMS.test(content)) return 'GREEN';
  return 'AMBER';
}

/**
 * Build the Green/Amber/Red briefing from issues, pages and changes. Pure function with no API calls.
 * @param {object} input Evidence: milestone, issues, pages, changes, previousBriefing, generatedAt.
 * @returns {object} Briefing with overall status, counts, sections, changes and decisions.
 */
export function buildDecisionBriefing({ milestone, issues = [], pages = [], changes = [], previousBriefing = null, generatedAt = new Date() }) {
  const green = [];
  const amber = [];
  const red = [];

  for (const issue of issues) {
    const status = classifyIssue(issue, generatedAt);
    const item = {
      title: `${issue.key}: ${issue.summary}`,
      reason: `${issue.status || 'Unknown status'}${issue.priority ? ` · ${issue.priority} priority` : ''}${issue.dueDate ? ` · due ${issue.dueDate}` : ''}`,
      changed: changes.find((change) => change.key === issue.key)?.changeSummary || 'No verified change found',
      owner: issue.assignee || 'Unassigned',
      dueDate: issue.dueDate || null,
      url: issue.url,
      sourceType: 'Jira'
    };
    (status === 'RED' ? red : status === 'AMBER' ? amber : green).push(item);
  }

  const approvalBuckets = { green: [], amber: [], red: [] };
  for (const page of pages) {
    const approvalContext = `${page.title || ''} ${page.text || ''} ${(page.labels || []).join(' ')}`;
    if (!/\b(legal|privacy|compliance|regulatory|brand review|finance|budget|purchase order|funding)\b/i.test(approvalContext)) continue;
    const evidence = classifyApprovalEvidence(approvalContext, page.labels || []);
    const text = `${page.title || 'Confluence page'}: ${page.approvalSummary || 'Approval evidence reviewed'}`;
    const item = {
      title: text,
      reason: page.approvalSummary || 'Approval state inferred from page text and labels; verify the source before relying on it.',
      changed: page.changedAt ? `Page updated ${page.changedAt}` : 'No verified change found',
      owner: page.owner || 'Not identified',
      dueDate: null,
      url: page.url,
      sourceType: 'Confluence'
    };
    approvalBuckets[evidence.toLowerCase()].push(item);
  }

  green.push(...approvalBuckets.green);
  amber.push(...approvalBuckets.amber);
  red.push(...approvalBuckets.red);

  const overall = red.length ? 'RED' : amber.length ? 'AMBER' : 'GREEN';
  const changeSummary = previousBriefing
    ? `Previous briefing found (${previousBriefing.generatedAt || 'date unavailable'}). ${changes.length} Jira issue(s) with verified updates in the lookback window.`
    : `No previous saved briefing was found. ${changes.length} Jira issue(s) with verified updates in the lookback window.`;

  return {
    milestone,
    overall,
    generatedAt: generatedAt.toISOString(),
    counts: { green: green.length, amber: amber.length, red: red.length },
    sections: { green, amber, red },
    changes: changes.slice(0, 20),
    changeSummary,
    evidenceLimitations: pages.length === 0 ? ['No matching Confluence pages were found; Legal and Finance approval evidence could not be verified.'] : [],
    decisions: red.slice(0, 3).map((item) => ({ decision: item.title, owner: item.owner, source: item.url }))
  };
}
