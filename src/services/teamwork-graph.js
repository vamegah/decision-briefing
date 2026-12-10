/**
 * Small, defensive wrapper around the Atlassian Teamwork Graph (TWG) API.
 *
 * What is the Teamwork Graph? It is Atlassian's map of how work items, pages,
 * goals and people are connected. Forge apps read it with
 * `api.asUser().requestTeamworkGraph(...)`.
 *
 * Facts checked against the official docs (developer.atlassian.com, Teamwork
 * Graph "Call the Teamwork Graph API", "Curated queries", "Persisted Cypher
 * queries"):
 *  - Call signature (installed @forge/api 8.6.0 typings):
 *    requestTeamworkGraph(query, variables?, operationName?, extensions?, headers?)
 *  - It runs only as the user (`asUser()`), never as the app.
 *  - A failed call can still return HTTP 200 with an `errors` array, so a call
 *    only counts as a success when `data` exists AND `errors` is empty.
 *  - `first` must not be larger than 25. Results are Relay connections, so we
 *    follow `pageInfo.hasNextPage` / `pageInfo.endCursor`.
 *  - A missing Forge scope does NOT raise an error. The API just returns less
 *    data. An empty result is therefore "unknown", not "nothing is linked".
 *
 * Verified: every query below is validated in tests/teamwork-graph-schema.test.js against the
 * schema saved from a live site (tests/fixtures/twg-schema.graphql), and the goals query ran
 * live on 2026-12-10 and returned a linked goal. If Atlassian changes the schema, a query can
 * still fail validation; this module then returns `{ ok: false, error }` and discovery reports
 * it as an evidence limitation. Refresh the fixture when the Teamwork Graph changelog
 * announces a change.
 *
 * Nothing in this file ever throws. Every helper returns `{ ok, data, error }`.
 */

import api from '@forge/api';
import {
  TWG_OPERATION_PREFIX,
  TWG_MAX_ATTEMPTS,
  TWG_RETRY_BASE_MS,
  TWG_PAGE_SIZE,
  TWG_MAX_PAGES
} from '../config.js';

/** Wait for the given number of milliseconds. Tests replace this so they run instantly. */
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Build the operation name Teamwork Graph requires: `<company>_<operation>`.
 * The company part must be at least 3 characters and the operation at least 4.
 * @param {string} operation Short operation name, for example "linkedPages".
 * @returns {string} For example "briefing_linkedPages".
 */
export function operationName(operation) {
  return `${TWG_OPERATION_PREFIX}_${operation}`;
}

/**
 * Tell whether a failed attempt is worth retrying.
 * Rate limits and 5xx server errors are temporary. Anything else is permanent.
 * @param {number} status HTTP status code.
 * @param {object[]} errors GraphQL errors array (may be empty).
 * @returns {boolean}
 */
function isRetryable(status, errors) {
  if (status === 429 || status >= 500) return true;
  return errors.some((error) => /RATE_LIMIT|QUERY_NOT_FOUND/i.test(error?.extensions?.code || ''));
}

/**
 * Send one GraphQL request to the Teamwork Graph, with retries.
 * @param {string} operation Short operation name (the prefix is added for you).
 * @param {string} query GraphQL text. It must declare `query <operationName(operation)>`.
 * @param {object} [variables] GraphQL variables.
 * @param {{client?: object, sleep?: Function}} [deps] Test hooks: a fake `api` and a fake `sleep`.
 * @returns {Promise<{ok: boolean, data: object|null, error: string|null}>}
 */
export async function twgRequest(operation, query, variables = {}, deps = {}) {
  const client = deps.client || api;
  const sleep = deps.sleep || defaultSleep;
  const name = operationName(operation);
  let lastError = 'Teamwork Graph request did not run.';

  for (let attempt = 1; attempt <= TWG_MAX_ATTEMPTS; attempt += 1) {
    let status = 0;
    let errors = [];
    try {
      const response = await client.asUser().requestTeamworkGraph(query, variables, name);
      status = response.status;
      const text = await response.text();
      const body = text ? JSON.parse(text) : {};
      errors = Array.isArray(body.errors) ? body.errors : [];

      if (response.ok && body.data && errors.length === 0) {
        return { ok: true, data: body.data, error: null };
      }
      lastError = errors.length
        ? `Teamwork Graph returned errors: ${errors.map((e) => e?.message || 'unknown error').join('; ').slice(0, 300)}`
        : `Teamwork Graph call failed (HTTP ${status}) or returned no data.`;
    } catch (error) {
      // Network problems and unparsable bodies land here. They are retried like a 5xx.
      status = 599;
      lastError = `Teamwork Graph call failed: ${error?.message || String(error)}`;
    }

    if (attempt < TWG_MAX_ATTEMPTS && isRetryable(status, errors)) {
      await sleep(TWG_RETRY_BASE_MS * 2 ** (attempt - 1));
      continue;
    }
    break;
  }
  return { ok: false, data: null, error: lastError };
}

/**
 * Run a query that returns a Relay connection and follow every page.
 * The query must accept `$after: String` and pass `first: ${TWG_PAGE_SIZE}` itself.
 * @param {string} operation Short operation name.
 * @param {string} query GraphQL text.
 * @param {object} variables Variables without `after`.
 * @param {(data: object) => object|null|undefined} pickConnection Returns the connection object from `data`.
 * @param {object} [deps] Test hooks, see twgRequest.
 * @returns {Promise<{ok: boolean, data: object[]|null, error: string|null, truncated?: boolean}>} `data` is the list of nodes.
 */
export async function twgPaged(operation, query, variables, pickConnection, deps = {}) {
  const nodes = [];
  let after = null;
  const budget = deps.budget;
  for (let page = 1; page <= TWG_MAX_PAGES; page += 1) {
    // The first page is always read; further pages only while the run's time budget lasts.
    if (page > 1 && budget?.expired()) return { ok: true, data: nodes, error: null, truncated: true };
    const result = await twgRequest(operation, query, { ...variables, after }, deps);
    if (!result.ok) {
      // Keep what earlier pages gave us, but still report the failure.
      return { ok: false, data: nodes.length ? nodes : null, error: result.error };
    }
    const connection = pickConnection(result.data);
    if (!connection) {
      return { ok: false, data: nodes.length ? nodes : null, error: 'Teamwork Graph response did not contain the expected field.' };
    }
    for (const edge of connection.edges || []) {
      if (edge?.node) nodes.push(edge.node);
    }
    if (!connection.pageInfo?.hasNextPage) {
      return { ok: true, data: nodes, error: null };
    }
    after = connection.pageInfo.endCursor;
  }
  return { ok: true, data: nodes, error: null, truncated: true };
}

/**
 * Goals (Atlassian Goals) linked to a Jira work item. Curated field `jiraWorkItemGoals`.
 * Its node is the union `JiraWorkItemGoalsResponse = AtlassianGoal` (checked against the live
 * schema 2026-12-10; an earlier `TownsquareGoal` fragment failed validation).
 * @param {string} workItemAri For example `ari:cloud:jira:<cloudId>:issue/<numericIssueId>`.
 * @param {object} [deps] Test hooks.
 * @returns {Promise<{ok: boolean, data: object[]|null, error: string|null}>}
 */
export function getWorkItemGoals(workItemAri, deps = {}) {
  const query = `
    query ${operationName('workItemGoals')}($id: ID!, $after: String) {
      jiraWorkItemGoals(id: $id, first: ${TWG_PAGE_SIZE}, after: $after) {
        edges { node { __typename ... on AtlassianGoal { id key name url } } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  return twgPaged('workItemGoals', query, { id: workItemAri }, (data) => data.jiraWorkItemGoals, deps);
}

/**
 * Confluence pages linked from a page. Curated field `confluencePageLinkedConfluencePages`.
 * Its node is the union `ConfluencePageLinkedConfluencePagesResponse = ConfluencePage` (checked
 * against the live schema 2026-12-10). `pageId` is the plain numeric id, used when `id` is not a
 * page ARI.
 * @param {string} pageAri For example `ari:cloud:confluence:<cloudId>:page/<pageId>`. Discovery also
 *   accepts the node's plain `pageId`, in case the ARI comes back in another shape.
 * @param {object} [deps] Test hooks.
 * @returns {Promise<{ok: boolean, data: object[]|null, error: string|null}>}
 */
export function getLinkedConfluencePages(pageAri, deps = {}) {
  const query = `
    query ${operationName('linkedPages')}($id: ID!, $after: String) {
      confluencePageLinkedConfluencePages(id: $id, first: ${TWG_PAGE_SIZE}, after: $after) {
        edges { node { __typename ... on ConfluencePage { id pageId title } } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  return twgPaged('linkedPages', query, { id: pageAri }, (data) => data.confluencePageLinkedConfluencePages, deps);
}

/**
 * Jira work items related to a work item as parent, child, blocker, blocked item or issue link.
 * Curated field `jiraWorkItemHierarchy`; its node is the union
 * `JiraWorkItemHierarchyResponse = JiraWorkItem` (checked against the saved live schema). The
 * edge does not say which kind of relationship it is, so discovery only uses the keys and
 * then reads each work item from Jira.
 *
 * No `kinds` filter is sent. Without it the field returns every kind (parent, child, blocks,
 * blocked by, linked), which is what discovery wants. With `kinds` the live API failed
 * (production, 2026-12-10): "An operation is not implemented: In evaluation not implemented yet"
 * from `graphStore/cypherQueryV2`, although the query is valid against the schema.
 * @param {string} workItemAri For example `ari:cloud:jira:<cloudId>:issue/<numericIssueId>`.
 * @param {object} [deps] Test hooks and `budget`.
 * @returns {Promise<{ok: boolean, data: object[]|null, error: string|null}>} Nodes with `id key summary webUrl issueId`.
 */
export function getWorkItemHierarchy(workItemAri, deps = {}) {
  const query = `
    query ${operationName('workItemHierarchy')}($id: ID!, $after: String) {
      jiraWorkItemHierarchy(id: $id, first: ${TWG_PAGE_SIZE}, after: $after) {
        edges { node { __typename ... on JiraWorkItem { id key summary webUrl issueId } } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  return twgPaged('workItemHierarchy', query, { id: workItemAri }, (data) => data.jiraWorkItemHierarchy, deps);
}

/**
 * Pull requests, builds and deployments linked to a Jira work item by a connected tool (GitHub,
 * Bitbucket, a CI system). Curated field `jiraWorkItemDevelopmentArtifacts`; its node is the union
 * `JiraWorkItemDevelopmentArtifactsResponse` (branches, commits, designs and repositories are not
 * asked for). Needs read:graph:pull-request:external, read:graph:build:external and
 * read:graph:deployment:external; without a scope that kind just comes back empty.
 * `state` is a String on builds and an enum on deployments, so GraphQL needs an alias for each
 * (buildState, deploymentState); the schema test caught the conflict.
 * @param {string} workItemAri For example `ari:cloud:jira:<cloudId>:issue/<numericIssueId>`.
 * @param {object} [deps] Test hooks and `budget`.
 * @returns {Promise<{ok: boolean, data: object[]|null, error: string|null}>}
 */
export function getDevelopmentArtifacts(workItemAri, deps = {}) {
  const query = `
    query ${operationName('developmentArtifacts')}($id: ID!, $after: String) {
      jiraWorkItemDevelopmentArtifacts(id: $id, first: ${TWG_PAGE_SIZE}, after: $after) {
        edges { node { __typename
          ... on ExternalPullRequest { id status url lastUpdatedAt }
          ... on ExternalBuild { id buildState: state url lastUpdatedAt }
          ... on ExternalDeployment { id deploymentState: state url lastUpdatedAt environment { type } }
        } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  return twgPaged('developmentArtifacts', query, { id: workItemAri }, (data) => data.jiraWorkItemDevelopmentArtifacts, deps);
}

/**
 * Run a persisted Cypher query by key (registered once by a person, see docs/manual-steps.md).
 * Each result row returns its ARIs, which is all discovery needs. `CypherQueryResultNode.id`
 * is documented and checked against the saved schema.
 * @param {string} queryKey The key returned when the query was registered.
 * @param {object} queryParams Values for the `$param` placeholders in the Cypher text.
 * @param {object} [deps] Test hooks.
 * @returns {Promise<{ok: boolean, data: string[]|null, error: string|null}>} `data` is a list of ARIs.
 */
export async function runPersistedQuery(queryKey, queryParams, deps = {}) {
  const query = `
    query ${operationName('persistedQuery')}($queryKey: String!, $queryParams: CypherRequestParams, $after: String) {
      customQuery(queryKey: $queryKey, queryParams: $queryParams, first: ${TWG_PAGE_SIZE}, after: $after) {
        edges { node { columns { key value { __typename ... on CypherQueryResultNode { id } ... on CypherQueryResultListNode { nodes { id } } } } } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  const result = await twgPaged('persistedQuery', query, { queryKey, queryParams }, (data) => data.customQuery, deps);
  if (!result.data) return result;

  // Flatten every column of every row into a list of ARIs.
  const aris = [];
  for (const row of result.data) {
    for (const column of row.columns || []) {
      const value = column.value || {};
      if (value.id) aris.push(value.id);
      for (const inner of value.nodes || []) {
        if (inner?.id) aris.push(inner.id);
      }
    }
  }
  return { ...result, data: aris };
}

/**
 * Find Confluence pages linked to a work item through the optional persisted query.
 * Skipped (ok, empty, `skipped: true`) when TWG_LINKED_PAGES_QUERY_KEY is not set.
 * The Cypher text must use the parameter name `workItemAri`.
 * @param {string} workItemAri The Jira work item ARI.
 * @param {object} [deps] Test hooks. `deps.env` replaces process.env.
 * @returns {Promise<{ok: boolean, data: string[]|null, error: string|null, skipped?: boolean}>}
 */
export async function getPersistedLinkedPages(workItemAri, deps = {}) {
  const env = deps.env || process.env;
  const queryKey = env.TWG_LINKED_PAGES_QUERY_KEY;
  if (!queryKey) return { ok: true, data: [], error: null, skipped: true };
  return runPersistedQuery(queryKey, { workItemAri }, deps);
}

/**
 * Extract the numeric Confluence page id from an ARI or a plain id.
 * @param {string} value `ari:cloud:confluence:<cloud>:page/123`, or `123`.
 * @returns {string|null}
 */
export function pageIdFromAri(value) {
  const match = /(?:page\/|^)(\d+)$/.exec(String(value || ''));
  return match ? match[1] : null;
}
