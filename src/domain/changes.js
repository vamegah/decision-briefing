/**
 * "What changed" logic, as plain sentences a busy person can read in a meeting.
 *
 * This file is pure logic (no API calls). It does two jobs:
 *  1. describeChangelogEntry: turn one Jira changelog entry into a sentence such as
 *     "Moved from In Review to Blocked on 3 Dec by Dana".
 *  2. diffSnapshots: compare the evidence we see now with the snapshot saved by an earlier
 *     briefing (issues, Legal/Finance approvals and Confluence page versions).
 *
 * Every change is an object { key, at, changeSummary, source }:
 *   key           the Jira key, `approval:<team>` or `page:<id>`, so the briefing can attach it to an item
 *   at            ISO time of the change, when known
 *   changeSummary the sentence
 *   source        "changelog" or "snapshot"
 */
import { pageCompareUrl } from './confluence-links.js';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/**
 * Format an ISO time as a short UTC date such as "3 Dec".
 * @param {string} iso ISO date or date-time.
 * @returns {string} Short date, or "an unknown date" when the input is not a date.
 */
export function shortDate(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.valueOf())) return 'an unknown date';
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}
/**
 * Describe one field change in words.
 * @param {{field: string, from: string|null, to: string|null}} item One changelog item.
 * @returns {string} For example "Moved from In Review to Blocked".
 */
function describeItem(item) {
  const from = item.from || 'empty';
  const to = item.to || 'empty';
  if (/^status$/i.test(item.field)) return `Moved from ${from} to ${to}`;
  if (/^assignee$/i.test(item.field)) return `Reassigned from ${item.from || 'nobody'} to ${item.to || 'nobody'}`;
  if (/^duedate$|^due date$/i.test(item.field)) return `Due date changed from ${item.from || 'none'} to ${item.to || 'none'}`;
  return `${item.field} changed from ${from} to ${to}`;
}
/**
 * Turn one Jira changelog entry (one edit that may touch several fields) into a sentence.
 * @param {{key: string, at: string, author: string, items: {field: string, from: string|null, to: string|null}[]}} entry Entry from getIssueChangelog.
 * @returns {{key: string, at: string, changeSummary: string, source: string}}
 */
export function describeChangelogEntry(entry) {
  const parts = (entry.items || []).map(describeItem);
  const what = parts.length ? parts.join('; ') : 'Issue updated';
  return {
    key: entry.key,
    at: entry.at,
    changeSummary: `${what} on ${shortDate(entry.at)} by ${entry.author || 'Unknown'}`,
    source: 'changelog'
  };
}
/**
 * How many Jira items from the saved snapshot are not in the current evidence.
 *
 * Snapshots are shared app storage, written from the view of whoever published last. An
 * item missing now may have been removed or unlinked, or the current user may not be allowed
 * to see it, and the app cannot tell which. So only the count is reported, never the keys.
 * @param {object|null} previous The saved snapshot.
 * @param {object[]} issues The current user's issues.
 * @returns {number}
 */
export function countMissingFromSnapshot(previous, issues = []) {
  const nowKeys = new Set(issues.map((issue) => issue.key));
  return (previous?.issueSnapshot || []).filter((old) => !nowKeys.has(old.key)).length;
}

/**
 * Compare the current evidence with the snapshot saved by an earlier briefing.
 * Only differences are returned. Nothing is reported about an item or page that is not in the
 * current user's evidence: the snapshot may come from a user who can see more (see
 * countMissingFromSnapshot). With no earlier snapshot the result is empty,
 * because "new since last time" has no meaning without a last time.
 *
 * @param {object|null} previous The saved snapshot (issueSnapshot, approvals, pages, generatedAt).
 * @param {{issues: object[], approvals: object[], pages: object[]}} current The evidence now.
 * @returns {{key: string, at: string|null, changeSummary: string, source: string}[]}
 */
export function diffSnapshots(previous, { issues = [], approvals = [], pages = [] }) {
  if (!previous) return [];
  const since = `since the briefing of ${shortDate(previous.generatedAt)}`;
  const changes = [];
  // ---- Jira issues ----
  const before = new Map((previous.issueSnapshot || []).map((issue) => [issue.key, issue]));
  for (const issue of issues) {
    const old = before.get(issue.key);
    if (!old) {
      if (before.size) changes.push({ key: issue.key, at: issue.updated || null, changeSummary: `New in the evidence ${since}`, source: 'snapshot' });
      continue;
    }
    const differences = [];
    if ((old.status ?? null) !== (issue.status ?? null)) differences.push(`Moved from ${old.status ?? 'empty'} to ${issue.status ?? 'empty'}`);
    // Snapshots keep the assignee's account id, not the name, so only the current name (read
    // from Jira as this user) is shown. Snapshots saved before that change still carry
    // `assignee` (a name) and are compared by name until they expire.
    const reassigned = 'assigneeId' in old
      ? (old.assigneeId ?? null) !== (issue.assigneeId ?? null)
      : 'assignee' in old && (old.assignee ?? null) !== (issue.assignee ?? null);
    if (reassigned) differences.push(`Reassigned to ${issue.assignee ?? 'nobody'}`);
    if ((old.dueDate ?? null) !== (issue.dueDate ?? null)) differences.push(`Due date changed from ${old.dueDate ?? 'none'} to ${issue.dueDate ?? 'none'}`);
    if ((old.priority ?? null) !== (issue.priority ?? null)) differences.push(`Priority changed from ${old.priority ?? 'none'} to ${issue.priority ?? 'none'}`);
    if (differences.length) changes.push({ key: issue.key, at: issue.updated || null, changeSummary: `${differences.join('; ')} ${since}`, source: 'snapshot' });
  }
  // ---- Legal and Finance approvals ----
  const oldApprovals = new Map((previous.approvals || []).map((approval) => [approval.team, approval]));
  const visiblePageIds = new Set(pages.map((page) => String(page.id)));
  for (const approval of approvals) {
    const old = oldApprovals.get(approval.team);
    // The old state came from a page. If this user cannot see that page now, saying what it
    // said (for example "rejected") would reveal it, so the change is not reported.
    const oldPageHidden = old?.pageId && !visiblePageIds.has(String(old.pageId));
    if (old && !oldPageHidden && old.state !== approval.state) {
      changes.push({ key: `approval:${approval.team}`, at: approval.evidence?.observedAt || null, changeSummary: `${approval.team} approval changed from ${old.state} to ${approval.state} ${since}`, source: 'snapshot' });
    }
  }
  // ---- Confluence page versions ----
  const oldPages = new Map((previous.pages || []).map((page) => [String(page.id), page]));
  for (const page of pages) {
    const old = oldPages.get(String(page.id));
    if (old && old.version != null && page.version != null && old.version !== page.version) {
      changes.push({ key: `page:${page.id}`, at: page.changedAt || null, changeSummary: `Page "${page.title}" was edited (version ${old.version} to ${page.version}) ${since}`, source: 'snapshot', url: pageCompareUrl(page.url, page.id, old.version, page.version) });
    }
  }
  return changes;
}
