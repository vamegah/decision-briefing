/**
 * Engineering readiness of a Jira work item, from the Teamwork Graph's development artifacts
 * (pull requests, builds, deployments that a connected tool such as GitHub or Bitbucket linked
 * to the issue).
 *
 * The summary is context for the reader. It never changes an item's Red, Amber or Green status:
 * a merged pull request does not prove the work is done, and a missing one does not prove it is
 * late (many tasks, such as a press kit, have no code at all).
 *
 * This file is pure logic. It makes no API calls.
 */

/** Order of deployment environments, most important first. */
const ENVIRONMENT_RANK = { PRODUCTION: 0, STAGING: 1, TESTING: 2, DEVELOPMENT: 3, UNMAPPED: 4 };

/** Plain words for pull request statuses, in display order. */
const PR_WORDS = [['OPEN', 'open'], ['DRAFT', 'draft'], ['MERGED', 'merged'], ['DECLINED', 'declined']];

/**
 * The newest node of a list, by lastUpdatedAt (nodes without a time count as oldest).
 * @param {object[]} nodes Artifacts.
 * @returns {object|null}
 */
function newest(nodes) {
  return [...nodes].sort((a, b) => String(b.lastUpdatedAt || '').localeCompare(String(a.lastUpdatedAt || '')))[0] || null;
}

/**
 * Summarize the development artifacts of one work item.
 * @param {object[]} nodes Nodes from jiraWorkItemDevelopmentArtifacts (`__typename` ExternalPullRequest, ExternalBuild, ExternalDeployment; others are ignored).
 * @returns {{pullRequests: object, latestBuild: string|null, deployments: {environment: string, state: string}[], url: string|null, text: string}|null}
 *   null when the work item has no pull request, build or deployment.
 */
export function summarizeDevelopment(nodes = []) {
  const pulls = nodes.filter((node) => node?.__typename === 'ExternalPullRequest');
  const builds = nodes.filter((node) => node?.__typename === 'ExternalBuild');
  const deployments = nodes.filter((node) => node?.__typename === 'ExternalDeployment');
  if (!pulls.length && !builds.length && !deployments.length) return null;

  const pullRequests = {};
  for (const pull of pulls) {
    const status = String(pull.status || 'UNKNOWN').toUpperCase();
    pullRequests[status] = (pullRequests[status] || 0) + 1;
  }

  const build = newest(builds);
  const latestBuild = build ? String(build.buildState || build.state || 'UNKNOWN').toUpperCase() : null;

  // The newest deployment per environment, most important environment first.
  const byEnvironment = new Map();
  for (const deployment of deployments) {
    const environment = String(deployment.environment?.type || 'UNMAPPED').toUpperCase();
    const current = byEnvironment.get(environment);
    if (!current || String(deployment.lastUpdatedAt || '') > String(current.lastUpdatedAt || '')) byEnvironment.set(environment, deployment);
  }
  const latestDeployments = [...byEnvironment.entries()]
    .sort(([a], [b]) => (ENVIRONMENT_RANK[a] ?? 9) - (ENVIRONMENT_RANK[b] ?? 9))
    .map(([environment, deployment]) => ({ environment, state: String(deployment.deploymentState || deployment.state || 'UNKNOWN').toUpperCase() }));

  const parts = [];
  if (pulls.length) {
    const counts = PR_WORDS.filter(([status]) => pullRequests[status]).map(([status, word]) => `${pullRequests[status]} ${word}`);
    parts.push(`${pulls.length} pull request${pulls.length === 1 ? '' : 's'}${counts.length ? ` (${counts.join(', ')})` : ''}`);
  }
  if (latestBuild) parts.push(`latest build ${latestBuild.toLowerCase().replace(/_/g, ' ')}`);
  for (const { environment, state } of latestDeployments.slice(0, 2)) {
    const where = environment === 'UNMAPPED' ? 'an environment' : environment.toLowerCase();
    parts.push(state === 'SUCCESSFUL' ? `deployed to ${where}` : `${where} deployment ${state.toLowerCase().replace(/_/g, ' ')}`);
  }

  // Link to the most useful artifact: an open pull request, else the newest one of any kind.
  const open = pulls.find((pull) => String(pull.status).toUpperCase() === 'OPEN');
  const link = open || newest([...pulls, ...builds, ...deployments]);
  return { pullRequests, latestBuild, deployments: latestDeployments, url: link?.url || null, text: parts.join('; ') };
}
