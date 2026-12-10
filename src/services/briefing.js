import {
  getIssueChangelog,
  createConfluencePage,
  findPageInSpace,
  updateConfluencePage,
  pageWebUrl
} from './atlassian.js';
import { buildDecisionBriefing } from '../domain/decision-engine.js';
import { evaluateApprovals } from '../domain/approvals.js';
import { countMissingFromSnapshot, describeChangelogEntry, diffSnapshots } from '../domain/changes.js';
import {
  getPreviousBriefing,
  getPublishedPage,
  saveBriefing
} from '../storage/history.js';
import { renderBriefingHtml } from '../domain/render.js';
import { resolveSeed, discoverLinkedWork } from './discovery.js';
import { BRIEFING_TITLE_PREFIX, CHANGELOG_CONCURRENCY, EXPECTED_APPROVERS, PUBLISH_MODE } from '../config.js';
import { createBudget } from './budget.js';
/**
 * The real readers and writers. Tests pass their own object with the same names
 * (see the `deps` parameter of the functions below), so no Forge call is needed to test them.
 */
export const defaultDeps = Object.freeze({
  resolveSeed,
  discoverLinkedWork,
  getIssueChangelog,
  createConfluencePage,
  findPageInSpace,
  updateConfluencePage,
  getPreviousBriefing,
  getPublishedPage,
  saveBriefing,
  publishMode: PUBLISH_MODE,
  now: () => new Date(),
  createBudget: () => createBudget()
});
/**
 * Work out from which moment changes are reported.
 *  1. An explicit `since` date wins.
 *  2. Otherwise an explicit number of days.
 *  3. Otherwise the time of the previous briefing ("since last briefing").
 *  4. Otherwise 14 days.
 * @param {{since?: string, sinceDays?: number, previous: object|null, now: Date}} input
 * @returns {Date} The cutoff.
 */
function changeCutoff({ since, sinceDays, previous, now }) {
  const day = 86400000;
  if (since) return new Date(since);
  if (sinceDays) return new Date(now.getTime() - Math.max(1, Number(sinceDays)) * day);
  if (previous?.generatedAt) return new Date(previous.generatedAt);
  return new Date(now.getTime() - 14 * day);
}
/**
 * Gather Jira issues, Confluence pages, the previous briefing and recent changes for a milestone.
 * @param {string} milestone Milestone name or phrase.
 * @param {number} [sinceDays] Look back this many days. Without it (and without `since`) the lookback starts at the previous briefing, or 14 days when there is none.
 * @param {{seedKey?: string, cloudId?: string, since?: string, approvalTeams?: string[]}} [options] seedKey picks an exact epic key or page id; cloudId enables the Teamwork Graph; since is an ISO date to compare against; approvalTeams are team keys (default Legal and Finance).
 * @param {object} [deps] Readers and clock (see defaultDeps).
 * @returns {Promise<object>} The evidence, or {needsInput: 'seed', candidates} when several seeds match.
 */
export async function collectEvidence(milestone, sinceDays, options = {}, deps = defaultDeps) {
  if (!milestone || !String(milestone).trim()) {
    throw new Error('A milestone is required.');
  }
  console.log('[briefing] Collecting evidence', { milestone });
  // One time budget for all evidence reads of this run, started before the first call (see budget.js).
  const budget = (deps.createBudget || createBudget)();
  // Step 1: decide which epic or page this milestone means. Ask the user if it is ambiguous.
  const resolved = await deps.resolveSeed(milestone, options.seedKey);
  if (resolved.needsInput) {
    return { milestone, needsInput: resolved.needsInput, candidates: resolved.candidates };
  }
  const milestoneId = resolved.seed.id;
  const now = deps.now();
  // Step 2: follow links, the Teamwork Graph and (as a fallback) text search from that seed.
  // History is keyed by the canonical id, so renaming the milestone text keeps the same baseline.
  const [discovered, previousBriefing] = await Promise.all([
    deps.discoverLinkedWork(resolved.seed, { milestone, cloudId: options.cloudId, budget }),
    deps.getPreviousBriefing(milestoneId, { sinceDate: options.since, legacyMilestone: milestone })
  ]);
  const { issues, pages, evidenceLimitations, seed, goals, possibleMatches = [] } = discovered;
  const limitations = [...evidenceLimitations];
  // Step 3: Jira changelog for recently updated issues (one API call each, so capped).
  const cutoff = changeCutoff({ since: options.since, sinceDays, previous: previousBriefing, now });
  const changedIssues = issues.filter((issue) => issue.updated && new Date(issue.updated) >= cutoff);
  // Read a few at a time while the time budget lasts; the first batch always runs.
  const changelogLists = [];
  let lookedAt = 0;
  while (lookedAt < changedIssues.length) {
    if (lookedAt > 0 && budget.expired()) {
      limitations.push(`Changelogs were read for ${lookedAt} of ${changedIssues.length} recently changed issues before the ${budget.seconds}-second time budget was used; the rest show no "what changed" sentence.`);
      break;
    }
    const batch = changedIssues.slice(lookedAt, lookedAt + CHANGELOG_CONCURRENCY);
    lookedAt += batch.length;
    changelogLists.push(...await Promise.all(
      batch.map((issue) =>
        deps.getIssueChangelog(issue.key, { since: cutoff }).catch((error) => {
          console.error(`[briefing] Changelog failed for ${issue.key}:`, error.message);
          limitations.push(`Changelog of ${issue.key} could not be read: ${error.message}`);
          return [];
        })
      )
    ));
  }
  const changelogChanges = changelogLists.flat().map(describeChangelogEntry);
  // Step 4: compare with the saved snapshot (issues, approvals, page versions).
  const approvalTeams = options.approvalTeams || [...EXPECTED_APPROVERS];
  const approvals = evaluateApprovals(pages, approvalTeams);
  const snapshotChanges = diffSnapshots(previousBriefing, { issues, approvals, pages });
  const missing = countMissingFromSnapshot(previousBriefing, issues);
  if (missing) {
    limitations.push(`${missing} Jira item(s) from the previous briefing are not in this briefing: they were removed or unlinked, or you cannot see them.`);
  }
  const changes = [...snapshotChanges, ...changelogChanges];
  console.log('[briefing] Evidence collected', {
    milestone,
    milestoneId,
    issueCount: issues.length,
    pageCount: pages.length,
    changeCount: changes.length
  });
  return {
    milestone,
    milestoneId,
    issues,
    pages,
    approvals,
    approvalTeams,
    changes,
    previousBriefing,
    seed,
    goals,
    possibleMatches,
    since: options.since || null,
    evidenceLimitations: limitations
  };
}
/**
 * Collect evidence and run the decision engine on it. Does not publish anything.
 * @param {string} milestone Milestone name or phrase.
 * @param {number} [sinceDays] Lookback window in days (see collectEvidence).
 * @param {{seedKey?: string, cloudId?: string, since?: string}} [options] Seed, site and baseline date, see collectEvidence.
 * @param {object} [deps] Readers and clock (see defaultDeps).
 * @returns {Promise<object>} The evidence plus the built briefing, or {needsInput: 'seed', candidates}.
 */
export async function makeBriefing(milestone, sinceDays, options = {}, deps = defaultDeps) {
  // Collect the evidence before building the decision briefing.
  const evidence = await collectEvidence(milestone, sinceDays, options, deps);
  if (evidence.needsInput) return evidence;
  const briefing = buildDecisionBriefing({
    ...evidence,
    generatedAt: deps.now()
  });
  return {
    ...evidence,
    briefing
  };
}
/**
 * The page title for a briefing.
 *  - "update" mode: one stable title per milestone, so the page can be updated in place.
 *  - "new" mode: a time-stamped title (UTC, to the minute) so every run creates a separate page.
 * @param {string} milestone Milestone text.
 * @param {'update'|'new'} mode Publish mode.
 * @param {Date} now Current time.
 * @returns {string} Page title.
 */
export function briefingTitle(milestone, mode, now) {
  if (mode === 'new') {
    return `${BRIEFING_TITLE_PREFIX} ${milestone} (${now.toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
  }
  return `${BRIEFING_TITLE_PREFIX} ${milestone}`;
}
/**
 * Build a briefing, write it to Confluence and save a snapshot for the next comparison.
 *
 * PUBLISH_MODE "update" (default): when an earlier run stored a page id for this milestone, that
 * page is updated (version + 1). If it was deleted (404) a new page is created instead.
 * PUBLISH_MODE "new": always create a new, time-stamped page.
 * In update mode `spaceKey` and `parentPageId` are only used when a page has to be created.
 *
 * @param {{milestone: string, spaceKey: string, parentPageId?: string, sinceDays?: number, since?: string, seedKey?: string, cloudId?: string}} args Publish options.
 * @param {object} [deps] Readers, writers, clock and publishMode (see defaultDeps).
 * @returns {Promise<object>} {published, mode, action, title, pageId, pageUrl, pageVersion, briefing}, or {published: false, needsInput, candidates}.
 */
/**
 * True for Confluence's answer to creating a page whose title is already used in the space
 * (HTTP 400 "A page with this title already exists").
 * @param {Error} error The create error.
 * @returns {boolean}
 */
function isDuplicateTitle(error) {
  return error?.status === 400 && /already exists with the same TITLE|page with this title already exists/i.test(String(error?.message || ''));
}
/**
 * A readable error for a refused write. Confluence answers 401 or 403 and creates or changes
 * nothing; the original status stays on the error for callers and logs.
 * @param {string} message What to tell the user.
 * @param {Error} cause The Confluence error.
 * @returns {Error}
 */
function permissionError(message, cause) {
  const error = new Error(message);
  error.status = cause?.status;
  return error;
}
export async function publishBriefing({
  milestone,
  spaceKey,
  parentPageId,
  sinceDays,
  since,
  seedKey,
  cloudId,
  approvalTeams
}, deps = defaultDeps) {
  if (!spaceKey || !String(spaceKey).trim()) {
    throw new Error('A Confluence space key is required to publish.');
  }
  console.log('[briefing] Publishing started', { milestone, spaceKey });
  const result = await makeBriefing(milestone, sinceDays, { seedKey, cloudId, since, approvalTeams }, deps);
  // Several seeds matched: publish nothing and let the caller ask the user which one is meant.
  if (result.needsInput) return { published: false, ...result };
  const mode = deps.publishMode === 'new' ? 'new' : 'update';
  const title = briefingTitle(milestone, mode, deps.now());
  const html = renderBriefingHtml(result.briefing);
  let page = null;
  let action = 'created';
  let stored = null;
  if (mode === 'update') {
    stored = await deps.getPublishedPage(result.milestoneId);
    if (stored) {
      try {
        page = await deps.updateConfluencePage({ pageId: stored.pageId, title, html });
        action = 'updated';
      } catch (error) {
        // 404 = the page was deleted. Anything else is a real failure the user should see.
        if (error?.status === 401 || error?.status === 403) throw permissionError(`You cannot edit the briefing page for this milestone (page ${stored.pageId}). Ask a space admin for edit permission, or delete that page so a new one is created.`, error);
        if (error?.status !== 404) throw error;
        console.warn('[briefing] Stored page is gone, creating a new one', { pageId: stored.pageId });
      }
    }
  }
  if (!page) {
    try {
      page = await deps.createConfluencePage({ spaceKey, title, html, parentPageId });
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw permissionError(`You cannot create pages in the Confluence space "${spaceKey}". Ask a space admin for permission to add pages, or give another space key.`, error);
      // The space already has a page with this briefing title but no saved snapshot points to
      // it: an earlier install (or the app's other environment) published it, or the snapshots
      // expired. The title is the app's own ("Decision Briefing: <milestone>"), so that page is
      // this milestone's briefing: update it in place instead of failing.
      if (!(mode === 'update' && isDuplicateTitle(error) && deps.findPageInSpace)) throw error;
      const existing = await deps.findPageInSpace({ spaceKey, title });
      if (!existing) throw error;
      console.warn('[briefing] A briefing page with this title already exists, updating it', { pageId: existing.id });
      try {
        page = await deps.updateConfluencePage({ pageId: existing.id, title, html });
      } catch (updateError) {
        if (updateError?.status === 401 || updateError?.status === 403) throw permissionError(`The space "${spaceKey}" already has a page titled "${title}" and you cannot edit it. Ask a space admin for edit permission, or rename that page.`, updateError);
        throw updateError;
      }
      action = 'updated';
      stored = { pageId: existing.id, pageUrl: null };
    }
  }
  // An update response normally carries _links; if not, keep the URL stored by the earlier run.
  const pageUrl = pageWebUrl(page) || (action === 'updated' ? stored?.pageUrl || null : null);
  await deps.saveBriefing(result.milestoneId, result.briefing, {
    milestone,
    issues: result.issues,
    pages: result.pages,
    approvals: result.approvals,
    pageId: page.id,
    pageUrl,
    pageVersion: page.version?.number ?? null
  });
  console.log('[briefing] Publishing completed', { milestone, action, pageId: page.id, pageUrl });
  return {
    published: true,
    mode,
    action,
    title,
    pageId: page.id,
    pageUrl,
    pageVersion: page.version?.number ?? null,
    briefing: result.briefing
  };
}
export { renderBriefingHtml } from '../domain/render.js';
