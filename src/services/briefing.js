
import {
  getIssueChangelog,
  createConfluencePage
} from './atlassian.js';

import { buildDecisionBriefing } from '../domain/decision-engine.js';
import {
  getPreviousBriefing,
  saveBriefing
} from '../storage/history.js';
import { renderBriefingHtml } from '../domain/render.js';
import { resolveSeed, discoverLinkedWork } from './discovery.js';

/**
 * Gather Jira issues, Confluence pages, the previous briefing and recent changes for a milestone.
 * @param {string} milestone Milestone name or phrase.
 * @param {number} [sinceDays=14] How many days back to look for changes.
 * @param {{seedKey?: string, cloudId?: string}} [options] seedKey picks an exact epic key or page id; cloudId enables the Teamwork Graph.
 * @returns {Promise<object>} The evidence, or {needsInput: 'seed', candidates} when several seeds match.
 */
export async function collectEvidence(milestone, sinceDays = 14, options = {}) {
  if (!milestone || !String(milestone).trim()) {
    throw new Error('A milestone is required.');
  }

  console.log('[briefing] Collecting evidence', { milestone });

  // Step 1: decide which epic or page this milestone means. Ask the user if it is ambiguous.
  const resolved = await resolveSeed(milestone, options.seedKey);
  if (resolved.needsInput) {
    return { milestone, needsInput: resolved.needsInput, candidates: resolved.candidates };
  }

  // Step 2: follow links, the Teamwork Graph and (as a fallback) text search from that seed.
  const [discovered, previousBriefing] = await Promise.all([
    discoverLinkedWork(resolved.seed, { milestone, cloudId: options.cloudId }),
    getPreviousBriefing(milestone)
  ]);
  const { issues, pages, evidenceLimitations, seed, goals } = discovered;

  const days = Math.max(1, Number(sinceDays) || 14);
  const cutoff = Date.now() - days * 86400000;

  const changedIssues = issues.filter(
    (issue) =>
      issue.updated &&
      new Date(issue.updated).getTime() >= cutoff
  );

  const changelogLists = await Promise.all(
    changedIssues.slice(0, 15).map((issue) =>
      getIssueChangelog(issue.key).catch((error) => {
        console.error(
          `[briefing] Changelog failed for ${issue.key}:`,
          error.message
        );

        return [{
          key: issue.key,
          changeSummary: `Changelog unavailable: ${error.message}`
        }];
      })
    )
  );

  // Flatten the changelog arrays into one list.
  const changelogChanges = changelogLists.flat();

  // Compare the current issues with the previous briefing snapshot.
  const previousByKey = new Map(
    (previousBriefing?.issueSnapshot || []).map(
      (issue) => [issue.key, issue]
    )
  );

  const snapshotChanges = [];

  for (const issue of issues) {
    const previousIssue = previousByKey.get(issue.key);

    if (!previousIssue) {
      if (previousBriefing?.issueSnapshot) {
        snapshotChanges.push({
          key: issue.key,
          at: issue.updated,
          changeSummary: 'New issue found since the previous published briefing'
        });
      }

      continue;
    }

    const differences = [];

    for (const field of [
      'status',
      'priority',
      'assignee',
      'dueDate'
    ]) {
      const oldValue = previousIssue[field] ?? null;
      const newValue = issue[field] ?? null;

      if (oldValue !== newValue) {
        differences.push(
          `${field}: ${oldValue ?? 'empty'} → ${newValue ?? 'empty'}`
        );
      }
    }

    if (differences.length) {
      snapshotChanges.push({
        key: issue.key,
        at: issue.updated,
        changeSummary: differences.join('; ')
      });
    }
  }

  const changes = [
    ...snapshotChanges,
    ...changelogChanges
  ].slice(0, 50);

  console.log('[briefing] Evidence collected', {
    milestone,
    issueCount: issues.length,
    pageCount: pages.length,
    changeCount: changes.length
  });

  return {
    milestone,
    issues,
    pages,
    changes,
    previousBriefing,
    seed,
    goals,
    evidenceLimitations
  };
}

/**
 * Collect evidence and run the decision engine on it. Does not publish anything.
 * @param {string} milestone Milestone name or phrase.
 * @param {number} [sinceDays=14] Lookback window in days.
 * @param {{seedKey?: string, cloudId?: string}} [options] Seed and site, see collectEvidence.
 * @returns {Promise<object>} The evidence plus the built briefing, or {needsInput: 'seed', candidates}.
 */
export async function makeBriefing(milestone, sinceDays = 14, options = {}) {
  // Collect the evidence before building the decision briefing.
  const evidence = await collectEvidence(milestone, sinceDays, options);
  if (evidence.needsInput) return evidence;

  const briefing = buildDecisionBriefing({
    ...evidence,
    generatedAt: new Date()
  });

  return {
    ...evidence,
    briefing
  };
}

/**
 * Build a briefing, create the Confluence page and save a snapshot for the next comparison.
 * @param {{milestone: string, spaceKey: string, parentPageId?: string, sinceDays?: number, seedKey?: string, cloudId?: string}} args Publish options.
 * @returns {Promise<object>} The briefing with pageId, pageUrl and title.
 */
export async function publishBriefing({
  milestone,
  spaceKey,
  parentPageId,
  sinceDays = 14,
  seedKey,
  cloudId
}) {
  if (!spaceKey || !String(spaceKey).trim()) {
    throw new Error('A Confluence space key is required to publish.');
  }

  console.log('[briefing] Publishing started', {
    milestone,
    spaceKey
  });

  const result = await makeBriefing(milestone, sinceDays, { seedKey, cloudId });
  // Several seeds matched: publish nothing and let the caller ask the user which one is meant.
  if (result.needsInput) return { published: false, ...result };

  const title =
    `Decision Briefing — ${milestone} — ${new Date().toISOString().slice(0, 10)}`;

  const html = renderBriefingHtml(result.briefing);

  const page = await createConfluencePage({
    spaceKey,
    title,
    html,
    parentPageId
  });

  const base = page._links?.base || '';
  const pageUrl = page._links?.webui
    ? `${base}${page._links.webui}`
    : null;

  result.briefing.pageId = page.id;
  result.briefing.pageUrl = pageUrl;

  await saveBriefing(
    milestone,
    result.briefing,
    result.issues
  );

  console.log('[briefing] Publishing completed', {
    milestone,
    pageId: page.id,
    pageUrl
  });

  return {
    ...result.briefing,
    pageId: page.id,
    pageUrl,
    title
  };
}

export { renderBriefingHtml } from '../domain/render.js';
