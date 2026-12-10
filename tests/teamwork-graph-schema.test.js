// Every Teamwork Graph query the app sends must be valid against the real schema.
//
// The first live run (2026-12-10) failed with "Unknown type 'TownsquareGoal'": the goals query
// used a type name that was never checked. tests/fixtures/twg-schema.graphql is the schema
// saved from the live site, and this test validates each query against it, so a wrong type
// or field name fails here instead of on a judge's site.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSchema, parse, validate } from 'graphql';
import { getDevelopmentArtifacts, getLinkedConfluencePages, getWorkItemGoals, getWorkItemHierarchy, runPersistedQuery } from '../src/services/teamwork-graph.js';

const schema = buildSchema(readFileSync(new URL('./fixtures/twg-schema.graphql', import.meta.url), 'utf8'));

/** Run one query builder against a fake client and return the GraphQL text it sent. */
async function capturedQuery(run) {
  let sent = null;
  const client = {
    asUser: () => ({
      requestTeamworkGraph: async (query) => {
        sent = query;
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: {} }) };
      }
    })
  };
  await run({ client, sleep: async () => {} });
  assert.ok(sent, 'a query was sent');
  return sent;
}

const queries = {
  'goals linked to a work item': (deps) => getWorkItemGoals('ari:cloud:jira:c:issue/1', deps),
  'pages linked from a page': (deps) => getLinkedConfluencePages('ari:cloud:confluence:c:page/1', deps),
  'persisted Cypher query': (deps) => runPersistedQuery('key', {}, deps),
  'work items related to a work item': (deps) => getWorkItemHierarchy('ari:cloud:jira:c:issue/1', deps),
  'development artifacts of a work item': (deps) => getDevelopmentArtifacts('ari:cloud:jira:c:issue/1', deps)
};

for (const [name, run] of Object.entries(queries)) {
  test(`the "${name}" query is valid against the live Teamwork Graph schema`, async () => {
    const query = await capturedQuery(run);
    const errors = validate(schema, parse(query));
    assert.deepEqual(errors.map((error) => error.message), []);
  });
}

test('the goals and linked-page queries ask for the fields discovery reads', async () => {
  const goals = await capturedQuery(queries['goals linked to a work item']);
  assert.match(goals, /\.\.\. on AtlassianGoal \{ id key name url \}/);
  const pages = await capturedQuery(queries['pages linked from a page']);
  assert.match(pages, /\.\.\. on ConfluencePage \{ id pageId title \}/);
});
