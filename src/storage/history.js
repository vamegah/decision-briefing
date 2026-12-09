import { kvs } from '@forge/kvs';

/**
 * Build a storage key from the milestone name (lowercase, dashes, max 80 chars).
 * @param {string} milestone Milestone name.
 * @returns {string} Storage key.
 */
function historyKey(milestone) {
  const normalized = String(milestone).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
  return `briefing:${normalized || 'unknown'}`;
}

/**
 * Load the last saved briefing summary for a milestone.
 * @param {string} milestone Milestone name.
 * @returns {Promise<object|null>} Saved summary or null.
 */
export async function getPreviousBriefing(milestone) {
  return (await kvs.get(historyKey(milestone))) || null;
}

/**
 * Save a briefing summary and an issue snapshot so the next run can show what changed.
 * @param {string} milestone Milestone name.
 * @param {object} briefing The published briefing.
 * @param {object[]} [issues] Issues to snapshot.
 * @returns {Promise<void>}
 */
export async function saveBriefing(milestone, briefing, issues = []) {
  await kvs.set(historyKey(milestone), {
    milestone,
    generatedAt: briefing.generatedAt,
    overall: briefing.overall,
    counts: briefing.counts,
    pageUrl: briefing.pageUrl || null,
    issueSnapshot: issues.map((issue) => ({ key: issue.key, summary: issue.summary, status: issue.status, priority: issue.priority, assignee: issue.assignee, dueDate: issue.dueDate, updated: issue.updated }))
  });
}
