import {
  collectEvidence,
  publishBriefing
} from './services/briefing.js';
import { classifyIssue, buildDecisionBriefing } from './domain/decision-engine.js';
import { resolveSeed, discoverLinkedWork } from './services/discovery.js';
import { readApprovalTeams } from './domain/approval-teams.js';
import { guardForAgent } from './domain/untrusted.js';
/**
 * Read the optional seed key (an exact epic key or Confluence page id) from the action input.
 * @param {{seedKey?: string}} payload Raw action input from Rovo.
 * @returns {string|undefined} The trimmed key, or undefined when none was given.
 */
function readSeedKey(payload) {
  return String(payload?.seedKey || '').trim() || undefined;
}
/**
 * Read the site's cloud id that Forge adds to the action payload (payload.context.cloudId).
 * The Teamwork Graph needs it to build ARIs. When it is missing, discovery skips the graph and says so.
 * @param {{context?: {cloudId?: string}}} payload Raw action input from Rovo.
 * @returns {string|undefined}
 */
function readCloudId(payload) {
  return payload?.context?.cloudId || undefined;
}
/**
 * Read the optional `since` date (for example 2026-12-01) and fail clearly if it is not a date.
 * It selects the saved briefing to compare against: the state of the milestone at the start of that day.
 * @param {{since?: string}} payload Raw action input from Rovo.
 * @returns {string|undefined} The trimmed value, or undefined when none was given.
 */
function readSince(payload) {
  const since = String(payload?.since || '').trim();
  if (!since) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}/.test(since) || Number.isNaN(new Date(since).valueOf())) {
    throw new Error(`"since" must be a date such as 2026-12-01, but got "${since.slice(0, 40)}".`);
  }
  return since;
}
/**
 * Read the optional lookback in days, clamped to 1-90. Returns undefined when not given,
 * which means "since the last briefing (or 14 days when there is none)".
 * @param {{sinceDays?: number}} payload Raw action input from Rovo.
 * @returns {number|undefined}
 */
function readSinceDays(payload) {
  const days = Number(payload?.sinceDays);
  return days ? Math.min(90, Math.max(1, days)) : undefined;
}
/**
 * Read the milestone from the action input and fail clearly if it is empty.
 * @param {{milestone?: string}} payload Raw action input from Rovo.
 * @returns {string} The trimmed milestone text.
 */
function requireMilestone(payload) {
  const milestone = String(payload?.milestone || '').trim();
  if (!milestone) {
    throw new Error('Provide a milestone name or phrase.');
  }
  return milestone;
}
/**
 * Wrap an action so start, success and failure are logged.
 * Errors are logged and re-thrown so Rovo shows the readable message.
 * @param {string} actionName Name used in log lines.
 * @param {{milestone?: string}} payload Raw action input (only the milestone is logged).
 * @param {() => Promise<object>} operation The real work to run.
 * @returns {Promise<object>} Whatever the operation returns.
 */
async function runWithDiagnostics(actionName, payload, operation) {
  const milestone = String(payload?.milestone || '').slice(0, 120);
  console.log(`[DecisionBriefing] ${actionName} STARTED`, {
    milestone
  });
  try {
    // Every result passes the untrusted-text guard before the agent reads it (untrusted.js).
    const result = guardForAgent(await operation());
    console.log(`[DecisionBriefing] ${actionName} COMPLETED`);
    return result;
  } catch (error) {
    console.error(`[DecisionBriefing] ${actionName} FAILED`, {
      message: error?.message || String(error),
      stack: error?.stack
    });
    throw error;
  }
}
/**
 * Action "find-linked-work": list the Jira work and Confluence pages linked to a milestone,
 * each with the way it was found (discovery.source and discovery.via).
 * @param {{milestone: string, seedKey?: string}} payload Action input from Rovo.
 * @returns {Promise<object>} Items with discovery, goals, possible matches and evidence limits, or {needsInput: 'seed', candidates}.
 */
export async function findLinkedWork(payload) {
  return runWithDiagnostics(
    'find-linked-work',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      const resolved = await resolveSeed(milestone, readSeedKey(payload));
      // Several epics or pages match: ask the user which one is meant instead of guessing.
      if (resolved.needsInput) return { milestone, ...resolved };
      const found = await discoverLinkedWork(resolved.seed, { milestone, cloudId: readCloudId(payload) });
      return {
        milestone,
        milestoneId: found.seed.id,
        seed: { id: found.seed.id, type: found.seed.type, title: found.seed.title, url: found.seed.url || null },
        jira: {
          count: found.issues.length,
          items: found.issues.slice(0, 30)
        },
        confluence: {
          count: found.pages.length,
          // Page excerpts stay inside the service; only the metadata goes back to the agent.
          items: found.pages.slice(0, 20).map(({ text, ...page }) => page)
        },
        goals: found.goals,
        possibleMatches: found.possibleMatches,
        sources: found.sources,
        evidenceLimitations: found.evidenceLimitations,
        note: 'Items marked discovery.source "text" are weak matches. Confirm relationships before making a decision.'
      };
    }
  );
}
/**
 * Action "check-blockers": split Jira work into blockers (red) and watch items (amber), list approval
 * gaps, and return the same structured briefing the published page is built from.
 * @param {{milestone: string, seedKey?: string}} payload Action input from Rovo.
 * @returns {Promise<object>} Blockers, watch items, approval gaps, totals and the briefing object.
 */
export async function checkBlockers(payload) {
  return runWithDiagnostics(
    'check-blockers',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      const approvalTeams = readApprovalTeams(payload?.approvalTeams);
      const evidence = await collectEvidence(milestone, undefined, { seedKey: readSeedKey(payload), cloudId: readCloudId(payload), approvalTeams });
      if (evidence.needsInput) return evidence;
      const { issues, approvals } = evidence;
      const classified = issues.map((issue) => ({
        ...issue,
        decisionStatus: classifyIssue(issue)
      }));
      const blockers = classified.filter(
        (issue) => issue.decisionStatus === 'RED'
      );
      const watch = classified.filter(
        (issue) => issue.decisionStatus === 'AMBER'
      );
      // Approval gaps: every expected team (Legal and Finance unless the request named others)
      // whose approval is not confirmed by a label.
      const approvalGaps = approvals.filter(
        (approval) => approval.status !== 'GREEN'
      );
      return {
        milestone,
        blockers,
        watch,
        approvalGaps,
        approvalTeams,
        totals: {
          issues: issues.length,
          blockers: blockers.length,
          watch: watch.length,
          approvalGaps: approvalGaps.length
        },
        // The agent presents this object as the briefing. It is not published by this action.
        briefing: buildDecisionBriefing({ ...evidence, generatedAt: new Date() }),
        warning: 'A missing approval record is an evidence gap, not proof of rejection or approval.'
      };
    }
  );
}
/**
 * Action "recent-changes": report what changed in the lookback window and since the last saved briefing.
 * @param {{milestone: string, sinceDays?: number, since?: string, seedKey?: string}} payload Action input; sinceDays is clamped to 1-90; `since` is a date to compare against.
 * @returns {Promise<object>} The previous briefing summary and the list of changes.
 */
export async function recentChanges(payload) {
  return runWithDiagnostics(
    'recent-changes',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      const sinceDays = readSinceDays(payload);
      const since = readSince(payload);
      const found = await collectEvidence(milestone, sinceDays, { seedKey: readSeedKey(payload), cloudId: readCloudId(payload), since });
      if (found.needsInput) return found;
      const { changes, previousBriefing } = found;
      // Only when and where the previous briefing was published. The saved snapshot itself
      // (issue summaries, page titles, approval states) was written from another user's view
      // and may name items this user is not allowed to see, so it never goes to the agent.
      const baseline = previousBriefing
        ? { generatedAt: previousBriefing.generatedAt || null, pageUrl: previousBriefing.pageUrl || null, pageVersion: previousBriefing.pageVersion ?? null }
        : null;
      return {
        milestone,
        sinceDays: sinceDays || null,
        since: since || null,
        previousBriefing: baseline,
        changes,
        count: changes.length,
        evidenceLimitations: found.evidenceLimitations
      };
    }
  );
}
/**
 * Action "generate-briefing": build the Green/Amber/Red briefing and publish it as a Confluence page.
 * Returns needsInput instead of guessing when no space key is given, so no page is created by accident.
 * @param {{milestone: string, spaceKey?: string, parentPageId?: string, sinceDays?: number, since?: string, seedKey?: string}} payload Action input from Rovo.
 * @returns {Promise<object>} {published, pageUrl, ..., briefing}, or a needsInput response.
 */
export async function generateBriefing(payload) {
  return runWithDiagnostics(
    'generate-briefing',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      // Checked before anything else, so a bad team name never leaves a half-done publish.
      const approvalTeams = readApprovalTeams(payload?.approvalTeams);
      const spaceKey = String(payload?.spaceKey || '').trim();
      if (!spaceKey) {
        return {
          milestone,
          published: false,
          needsInput: 'spaceKey',
          message: 'Provide a Confluence space key before publishing. No page has been created.'
        };
      }
      // Several seeds matching returns needsInput 'seed' (nothing published); the agent must ask which one is meant.
      // A failed write is returned as a result, not thrown: Rovo does not show the message of a
      // failed CREATE action and asks the user to confirm again (seen live 2026-12-10), so the
      // user would never learn why nothing was published.
      // Inputs are checked first, so a bad value is still a plain error.
      const args = {
        milestone,
        spaceKey,
        parentPageId: payload?.parentPageId,
        sinceDays: readSinceDays(payload),
        since: readSince(payload),
        seedKey: readSeedKey(payload),
        cloudId: readCloudId(payload),
        approvalTeams
      };
      try {
        return await publishBriefing(args);
      } catch (error) {
        console.error('[DecisionBriefing] generate-briefing publish failed', { message: error?.message, status: error?.status });
        return {
          milestone,
          published: false,
          error: String(error?.message || error).slice(0, 500),
          message: 'Nothing was published. Tell the user the error above; do not retry the publish unless the user asks.'
        };
      }
    }
  );
}
// The resolver of the "Decision briefing" card on Jira epics (jira:issueContext).
export { epicCard } from './epic-card.js';
