import test from 'node:test';
import assert from 'node:assert/strict';
import {
  twgRequest,
  getLinkedConfluencePages,
  getPersistedLinkedPages,
  operationName,
  pageIdFromAri
} from '../src/services/teamwork-graph.js';

/**
 * Build a fake `api` whose requestTeamworkGraph returns the given responses in order.
 * A response is `{status, body}` or an Error to throw.
 */
function fakeClient(responses) {
  const calls = [];
  const client = {
    asUser: () => ({
      requestTeamworkGraph: async (query, variables, name) => {
        calls.push({ query, variables, name });
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return { ok: next.status >= 200 && next.status < 300, status: next.status, text: async () => JSON.stringify(next.body) };
      }
    })
  };
  return { client, calls };
}

const noSleep = async () => {};

test('operation names use the briefing_ prefix', () => {
  assert.equal(operationName('linkedPages'), 'briefing_linkedPages');
});

test('HTTP 200 with errors is a failure, not a success', async () => {
  const { client } = fakeClient([{ status: 200, body: { data: null, errors: [{ message: 'DataFetchingException' }] } }]);
  const result = await twgRequest('linkedPages', 'query x { a }', {}, { client, sleep: noSleep });
  assert.equal(result.ok, false);
  assert.match(result.error, /DataFetchingException/);
});

test('rate limits and 5xx are retried up to three times, then reported', async () => {
  const { client, calls } = fakeClient([
    { status: 429, body: {} },
    { status: 503, body: {} },
    { status: 200, body: { data: { a: 1 } } }
  ]);
  const ok = await twgRequest('linkedPages', 'query x { a }', {}, { client, sleep: noSleep });
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 3);

  const failing = fakeClient([{ status: 500, body: {} }, { status: 500, body: {} }, { status: 500, body: {} }, { status: 500, body: {} }]);
  const bad = await twgRequest('linkedPages', 'query x { a }', {}, { client: failing.client, sleep: noSleep });
  assert.equal(bad.ok, false);
  assert.equal(failing.calls.length, 3);
});

test('thrown errors never escape', async () => {
  const { client } = fakeClient([new Error('network down'), new Error('network down'), new Error('network down')]);
  const result = await twgRequest('linkedPages', 'query x { a }', {}, { client, sleep: noSleep });
  assert.equal(result.ok, false);
  assert.match(result.error, /network down/);
});

test('pagination follows hasNextPage and passes the cursor', async () => {
  const page = (id, more) => ({
    status: 200,
    body: { data: { confluencePageLinkedConfluencePages: { edges: [{ node: { id } }], pageInfo: { hasNextPage: more, endCursor: more ? 'c1' : null } } } }
  });
  const { client, calls } = fakeClient([page('1', true), page('2', false)]);
  const result = await getLinkedConfluencePages('ari:cloud:confluence:c:page/9', { client, sleep: noSleep });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.map((node) => node.id), ['1', '2']);
  assert.equal(calls[1].variables.after, 'c1');
  assert.equal(calls[0].name, 'briefing_linkedPages');
});

test('the persisted query is skipped when no key is configured and used when it is', async () => {
  const skipped = await getPersistedLinkedPages('ari:x', { env: {} });
  assert.deepEqual(skipped, { ok: true, data: [], error: null, skipped: true });

  const { client, calls } = fakeClient([{
    status: 200,
    body: { data: { customQuery: { edges: [{ node: { columns: [{ key: 'p', value: { id: 'ari:cloud:confluence:c:page/77' } }] } }], pageInfo: { hasNextPage: false } } } }
  }]);
  const used = await getPersistedLinkedPages('ari:cloud:jira:c:issue/1', { env: { TWG_LINKED_PAGES_QUERY_KEY: 'key-1' }, client, sleep: noSleep });
  assert.deepEqual(used.data, ['ari:cloud:confluence:c:page/77']);
  assert.equal(calls[0].variables.queryKey, 'key-1');
  assert.deepEqual(calls[0].variables.queryParams, { workItemAri: 'ari:cloud:jira:c:issue/1' });
});

test('page ids are read from ARIs and plain ids', () => {
  assert.equal(pageIdFromAri('ari:cloud:confluence:c:page/123'), '123');
  assert.equal(pageIdFromAri('456'), '456');
  assert.equal(pageIdFromAri('nope'), null);
});
