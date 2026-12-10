/**
 * Briefing history, stored in Forge Key-Value Storage (kvs).
 *
 * Why history exists: the "Changed since last briefing" section compares the
 * current evidence with what the previous briefing saw.
 *
 * Design rules:
 *  - APPEND ONLY. Every run writes a NEW key, it never overwrites an old one:
 *        briefing:<canonicalId>:<isoTimestamp>-<random>
 *    Two briefings that run at the same moment therefore cannot lose each
 *    other's snapshot (a "lost update"). No locking is needed.
 *  - KEYED BY CANONICAL ID (`epic:MKT-1` or `page:123`), not by the words the
 *    user typed. Renaming the milestone ("Q1 launch" -> "Q1 campaign launch")
 *    still finds the same history as long as the seed is the same.
 *  - BOUNDED. After a save, snapshots beyond MAX_SNAPSHOTS are deleted, oldest first.
 *  - EXPIRING. Each snapshot is written with a TTL of SNAPSHOT_RETENTION_DAYS, so
 *    Forge deletes it after a year. Forge may delete expired data up to 48 hours late,
 *    and snapshots written before the TTL existed never expire, so reads also ignore
 *    any snapshot older than the retention period.
 *  - LEGACY READ. Older versions stored ONE key per normalized milestone text
 *    (`briefing:<normalized-text>`). We can still read it so an existing
 *    baseline is not lost. We never write that key any more.
 *
 * Every function takes an optional `store` (default: the real `kvs`) so tests can
 * pass a small fake instead of calling Forge.
 *
 * kvs.query API (checked against the Forge docs): kvs.query().where('key',
 * WhereConditions.beginsWith(prefix)).limit(n <= 20).cursor(c).getMany()
 * returns { results: [{ key, value }], nextCursor }. Cursors must not be stored.
 */
import { randomBytes } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import { MAX_SNAPSHOTS, SNAPSHOT_RETENTION_DAYS } from '../config.js';
/** kvs.query returns at most 20 results per call. */
const QUERY_PAGE_SIZE = 20;

const DAY_IN_MS = 86400000;

/**
 * True when a snapshot is still inside the retention period. A snapshot whose
 * generatedAt cannot be read is kept (it may be a legacy record) rather than hidden.
 * @param {object} snapshot Saved snapshot (needs generatedAt).
 * @param {Date} now The current time.
 * @returns {boolean}
 */
export function isWithinRetention(snapshot, now = new Date()) {
  const writtenAt = Date.parse(snapshot?.generatedAt);
  if (Number.isNaN(writtenAt)) return true;
  return now.getTime() - writtenAt <= SNAPSHOT_RETENTION_DAYS * DAY_IN_MS;
}
/**
 * The common start of every snapshot key for one milestone.
 * @param {string} milestoneId Canonical id, for example "epic:MKT-1".
 * @returns {string} For example "briefing:epic:MKT-1:".
 */
function prefixFor(milestoneId) {
  return `briefing:${milestoneId}:`;
}
/**
 * The old (pre-canonical) key: the milestone text in lowercase with dashes, max 80 characters.
 * @param {string} milestone Milestone text.
 * @returns {string} Legacy storage key.
 */
function legacyKey(milestone) {
  const normalized = String(milestone).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
  return `briefing:${normalized || 'unknown'}`;
}
/**
 * Read every snapshot stored for a milestone id, newest first.
 * @param {string} milestoneId Canonical id.
 * @param {object} store The kvs object (or a fake with the same methods).
 * @returns {Promise<{key: string, value: object}[]>} Snapshots sorted by generatedAt, newest first.
 */
async function listSnapshots(milestoneId, store, now = new Date()) {
  const found = [];
  let cursor;
  do {
    let query = store.query().where('key', WhereConditions.beginsWith(prefixFor(milestoneId))).limit(QUERY_PAGE_SIZE);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    found.push(...(page.results || []));
    cursor = page.nextCursor;
  } while (cursor);
  return found
    .filter((entry) => entry.value && typeof entry.value === 'object')
    // Hide snapshots past the retention period (see the EXPIRING note above).
    .filter((entry) => isWithinRetention(entry.value, now))
    .sort((a, b) => String(b.value.generatedAt || '').localeCompare(String(a.value.generatedAt || '')) || b.key.localeCompare(a.key));
}
/**
 * Load an earlier briefing snapshot to compare against.
 *
 * - No `sinceDate`: the most recent snapshot ("since the last briefing").
 * - With `sinceDate` (ISO date or date-time): the most recent snapshot made at or before that
 *   moment, which is the state of the milestone "as of" that date. A plain date means 00:00 UTC.
 *
 * @param {string} milestoneId Canonical id, for example "epic:MKT-1".
 * @param {{sinceDate?: string, legacyMilestone?: string, store?: object}} [options]
 *   `legacyMilestone` is the milestone TEXT, used only to find an old-style snapshot.
 * @returns {Promise<object|null>} The saved snapshot or null.
 */
export async function getPreviousBriefing(milestoneId, { sinceDate, legacyMilestone, store = kvs } = {}) {
  const limit = sinceDate ? new Date(sinceDate) : null;
  const hasLimit = limit && !Number.isNaN(limit.valueOf());
  const fits = (snapshot) => !hasLimit || (snapshot.generatedAt && new Date(snapshot.generatedAt) <= limit);
  const snapshots = await listSnapshots(milestoneId, store);
  const match = snapshots.find((entry) => fits(entry.value));
  if (match) return match.value;
  // Nothing under the canonical id: try the old single-key format once.
  if (legacyMilestone) {
    const legacy = await store.get(legacyKey(legacyMilestone));
    if (legacy && fits(legacy) && isWithinRetention(legacy)) return legacy;
  }
  return null;
}
/**
 * Find the Confluence page that an earlier run published for this milestone.
 * This is what "update in place" needs: the page id to update instead of creating another page.
 * @param {string} milestoneId Canonical id.
 * @param {{store?: object}} [options]
 * @returns {Promise<{pageId: string, pageUrl: string|null}|null>} The newest stored page, or null.
 */
export async function getPublishedPage(milestoneId, { store = kvs } = {}) {
  const snapshots = await listSnapshots(milestoneId, store);
  const withPage = snapshots.find((entry) => entry.value.pageId);
  return withPage ? { pageId: String(withPage.value.pageId), pageUrl: withPage.value.pageUrl || null } : null;
}
/**
 * Save a snapshot of this briefing under a NEW unique key, then delete snapshots beyond MAX_SNAPSHOTS.
 * The snapshot keeps only what the next comparison needs (no page bodies).
 * @param {string} milestoneId Canonical id.
 * @param {object} briefing The briefing object (needs generatedAt, summary or overall, counts).
 * @param {{milestone?: string, issues?: object[], pages?: object[], approvals?: object[], pageId?: string, pageUrl?: string, store?: object}} [details]
 *   `issues` and `pages` are the normalized evidence; `approvals` come from evaluateApprovals.
 * @returns {Promise<string>} The key that was written.
 */
export async function saveBriefing(milestoneId, briefing, { milestone, issues = [], pages = [], approvals = [], pageId, pageUrl, pageVersion, store = kvs } = {}) {
  const generatedAt = briefing.generatedAt || new Date().toISOString();
  const key = `${prefixFor(milestoneId)}${generatedAt}-${randomBytes(4).toString('hex')}`;
  await store.set(key, {
    milestoneId,
    milestone: milestone || briefing.milestone || null,
    generatedAt,
    overall: briefing.summary?.overall || briefing.overall || null,
    counts: briefing.counts || null,
    pageId: pageId ? String(pageId) : null,
    pageUrl: pageUrl || null,
    // The briefing page's Confluence version after this publish: the next briefing links to it.
    pageVersion: Number.isInteger(pageVersion) ? pageVersion : null,
    // Personal data: the snapshot keeps the assignee's Atlassian account id, never a display
    // name or email, and the next briefing reads the current name from Jira as the user.
    issueSnapshot: issues.map((issue) => ({ key: issue.key, summary: issue.summary, status: issue.status, priority: issue.priority, assigneeId: issue.assigneeId ?? null, dueDate: issue.dueDate, updated: issue.updated })),
    // Approvals: which labels were seen on which page version, so a later run can say "Legal approval label added".
    approvals: approvals.map((approval) => ({ team: approval.team, state: approval.state, status: approval.status, labels: approval.evidence?.labels || [], pageId: approval.evidence?.pageId || null, version: approval.evidence?.version ?? null })),
    // Page versions: a version bump means someone edited the page.
    pages: pages.map((page) => ({ id: page.id, title: page.title, version: page.version ?? null, labels: page.labels || [] }))
  }, {
    // Forge deletes the snapshot after the retention period.
    ttl: { value: SNAPSHOT_RETENTION_DAYS, unit: 'DAYS' }
  });
  await prune(milestoneId, store);
  return key;
}
/**
 * Delete the oldest snapshots so at most MAX_SNAPSHOTS remain.
 * @param {string} milestoneId Canonical id.
 * @param {object} store The kvs object (or a fake).
 * @returns {Promise<void>}
 */
async function prune(milestoneId, store) {
  const snapshots = await listSnapshots(milestoneId, store);
  for (const old of snapshots.slice(MAX_SNAPSHOTS)) {
    await store.delete(old.key);
  }
}
