
import {
  collectEvidence,
  publishBriefing
} from './services/briefing.js';
import { classifyIssue } from './domain/decision-engine.js';
import { evaluateApprovals } from './domain/approvals.js';
import { resolveSeed, discoverLinkedWork } from './services/discovery.js';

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
    const result = await operation();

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
 * Action "find-linked-work": list Jira issues and Confluence pages matching a milestone.
 * @param {{milestone: string, seedKey?: string}} payload Action input from Rovo.
 * @returns {Promise<object>} Counts and items for Jira and Confluence.
 */
export async function findLinkedWork(payload) {
  return runWithDiagnostics(
    'find-linked-work',
    payload,
    async () => {
      const milestone = requireMilestone(payload);

      const [issues, pages] = await Promise.all([
        searchJira(milestone),
        searchConfluence(milestone)
      ]);

      return {
        milestone,
        jira: {
          count: issues.length,
          items: issues.slice(0, 30)
        },
        confluence: {
          count: pages.length,
          items: pages.slice(0, 20).map(({ text, ...page }) => page)
        },
        note: 'Search is based on text matches. Confirm relationships and source relevance before making a decision.'
      };
    }
  );
}

/**
 * Action "check-blockers": split Jira work into blockers (red) and watch items (amber) and list approval gaps.
 * @param {{milestone: string, seedKey?: string}} payload Action input from Rovo.
 * @returns {Promise<object>} Blockers, watch items, approval gaps and totals.
 */
export async function checkBlockers(payload) {
  return runWithDiagnostics(
    'check-blockers',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      const evidence = await collectEvidence(milestone, 14, { seedKey: readSeedKey(payload), cloudId: readCloudId(payload) });
      if (evidence.needsInput) return evidence;
      const { issues, pages } = evidence;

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

      // Approval gaps: every expected team (Legal, Finance) whose approval is not confirmed by a label.
      const approvalGaps = evaluateApprovals(pages).filter(
        (approval) => approval.status !== 'GREEN'
      );

      return {
        milestone,
        blockers,
        watch,
        approvalGaps,
        totals: {
          issues: issues.length,
          blockers: blockers.length,
          watch: watch.length,
          approvalGaps: approvalGaps.length
        },
        warning: 'A missing approval record is an evidence gap, not proof of rejection or approval.'
      };
    }
  );
}

/**
 * Action "recent-changes": report what changed in the lookback window and since the last saved briefing.
 * @param {{milestone: string, sinceDays?: number, seedKey?: string}} payload Action input; sinceDays is clamped to 1-90 and defaults to 14.
 * @returns {Promise<object>} The previous briefing summary and the list of changes.
 */
export async function recentChanges(payload) {
  return runWithDiagnostics(
    'recent-changes',
    payload,
    async () => {
      const milestone = requireMilestone(payload);

      const sinceDays = Math.min(
        90,
        Math.max(1, Number(payload?.sinceDays) || 14)
      );

      const found =
        await collectEvidence(milestone, sinceDays, { seedKey: readSeedKey(payload), cloudId: readCloudId(payload) });
      if (found.needsInput) return found;
      const { changes, previousBriefing } = found;

      return {
        milestone,
        sinceDays,
        previousBriefing,
        changes,
        count: changes.length
      };
    }
  );
}

/**
 * Action "generate-briefing": build the Green/Amber/Red briefing and publish it as a Confluence page.
 * Returns needsInput instead of guessing when no space key is given, so no page is created by accident.
 * @param {{milestone: string, spaceKey?: string, parentPageId?: string, sinceDays?: number, seedKey?: string}} payload Action input from Rovo.
 * @returns {Promise<object>} The published briefing, or a needsInput response.
 */
export async function generateBriefing(payload) {
  return runWithDiagnostics(
    'generate-briefing',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      const spaceKey = String(payload?.spaceKey || '').trim();

      if (!spaceKey) {
        return {
          milestone,
          published: false,
          needsInput: 'spaceKey',
          message: 'Provide a Confluence space key before publishing. No page has been created.'
        };
      }

      const briefing = await publishBriefing({
        milestone,
        spaceKey,
        parentPageId: payload?.parentPageId,
        sinceDays: payload?.sinceDays,
        seedKey: readSeedKey(payload),
        cloudId: readCloudId(payload)
      });

      // Several seeds matched: nothing was published, the agent must ask which one is meant.
      if (briefing.needsInput) return briefing;

      return {
        published: true,
        ...briefing
      };
    }
  );
}
