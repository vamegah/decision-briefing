
import { searchJira, searchConfluence } from './services/atlassian.js';
import {
  collectEvidence,
  publishBriefing
} from './services/briefing.js';
import { classifyIssue } from './domain/decision-engine.js';

function requireMilestone(payload) {
  const milestone = String(payload?.milestone || '').trim();

  if (!milestone) {
    throw new Error('Provide a milestone name or phrase.');
  }

  return milestone;
}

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

export async function checkBlockers(payload) {
  return runWithDiagnostics(
    'check-blockers',
    payload,
    async () => {
      const milestone = requireMilestone(payload);
      const { issues, pages } = await collectEvidence(milestone);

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

      const approvalGaps = pages.filter((page) =>
        /no explicit approval|approval evidence/i.test(
          page.approvalSummary || ''
        )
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

      const { changes, previousBriefing } =
        await collectEvidence(milestone, sinceDays);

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
        sinceDays: payload?.sinceDays
      });

      return {
        published: true,
        ...briefing
      };
    }
  );
}
