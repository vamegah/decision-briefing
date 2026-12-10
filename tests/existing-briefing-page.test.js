// Seen live on production 2026-12-10: the space already had "Decision Briefing: Q1 campaign
// launch" (published by the development install, whose snapshots production cannot read).
// Creating it again failed with Confluence 400 "A page with this title already exists", Rovo did
// not show the error of the CREATE action and kept asking the user to confirm. Now the existing
// page is updated in place, and a failed publish comes back as a readable result.
import test from 'node:test';
import assert from 'node:assert/strict';
import api from '@forge/api';
import { publishBriefing } from '../src/services/briefing.js';
import { findPageInSpace } from '../src/services/atlassian.js';
import { generateBriefing } from '../src/index.js';
import { routePath } from './helpers/forge-route.js';

const DUPLICATE = Object.assign(new Error('Confluence page creation failed (400): {"errors":[{"status":400,"code":"BAD_REQUEST","title":"A page with this title already exists: A page already exists with the same TITLE in this space","detail":null}]}'), { status: 400 });

function deps({ existing = { id: '7569410', title: 'Decision Briefing: Q1' }, updateError = null, publishMode = 'update' } = {}) {
  const calls = { updates: [], lookups: [], saved: [] };
  return {
    calls,
    deps: {
      resolveSeed: async () => ({ seed: { type: 'epic', id: 'epic:MKT-1', key: 'MKT-1', issue: { id: '1', key: 'MKT-1' }, title: 'Q1' } }),
      discoverLinkedWork: async (seed) => ({ seed, issues: [], pages: [], goals: [], possibleMatches: [], evidenceLimitations: [], sources: {} }),
      getIssueChangelog: async () => [],
      getPreviousBriefing: async () => null,
      getPublishedPage: async () => null,
      createConfluencePage: async () => { throw DUPLICATE; },
      findPageInSpace: async (args) => { calls.lookups.push(args); return existing; },
      updateConfluencePage: async (args) => {
        calls.updates.push(args);
        if (updateError) throw updateError;
        return { id: args.pageId, version: { number: 8 }, _links: { base: 'https://s.atlassian.net/wiki', webui: `/spaces/LD/pages/${args.pageId}` } };
      },
      saveBriefing: async (...args) => { calls.saved.push(args); },
      publishMode,
      now: () => new Date('2026-12-10T00:00:00Z')
    }
  };
}

test('a page with the briefing title but no snapshot is found and updated in place', async () => {
  const { deps: d, calls } = deps();
  const result = await publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, d);
  assert.deepEqual(calls.lookups, [{ spaceKey: 'LD', title: 'Decision Briefing: Q1' }]);
  assert.equal(calls.updates[0].pageId, '7569410');
  assert.equal(result.action, 'updated');
  assert.equal(result.pageId, '7569410');
  assert.equal(result.pageVersion, 8);
  assert.equal(result.pageUrl, 'https://s.atlassian.net/wiki/spaces/LD/pages/7569410');
  // The snapshot now points at that page, so the next publish updates it directly.
  assert.equal(calls.saved[0][2].pageId, '7569410');
});

test('no edit permission on that page gives a readable message', async () => {
  const { deps: d, calls } = deps({ updateError: Object.assign(new Error('Confluence page update failed (403)'), { status: 403 }) });
  await assert.rejects(publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, d), /already has a page titled "Decision Briefing: Q1" and you cannot edit it/);
  assert.equal(calls.saved.length, 0);
});

test('other create errors, the "new" mode, and a page that cannot be found still fail as before', async () => {
  const other = deps();
  other.deps.createConfluencePage = async () => { throw Object.assign(new Error('Confluence page creation failed (400): bad body'), { status: 400 }); };
  await assert.rejects(publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, other.deps), /bad body/);
  assert.equal(other.calls.lookups.length, 0);

  const stamped = deps({ publishMode: 'new' });
  await assert.rejects(publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, stamped.deps), /already exists/);
  assert.equal(stamped.calls.lookups.length, 0);

  const missing = deps({ existing: null });
  await assert.rejects(publishBriefing({ milestone: 'Q1', spaceKey: 'LD' }, missing.deps), /already exists/);
  assert.equal(missing.calls.updates.length, 0);
});

test('the title lookup asks Confluence v2 for the exact title in the space, as the user', async () => {
  const original = api.asUser;
  const paths = [];
  api.asUser = () => ({
    requestConfluence: async (url) => {
      const path = routePath(url);
      paths.push(path);
      const body = path.startsWith('/wiki/api/v2/spaces') ? { results: [{ id: '65538' }] } : { results: [{ id: '7569410', title: 'Decision Briefing: Q1 campaign launch' }] };
      return { status: 200, ok: true, text: async () => JSON.stringify(body) };
    }
  });
  try {
    const found = await findPageInSpace({ spaceKey: 'LD', title: 'Decision Briefing: Q1 campaign launch' });
    assert.deepEqual(found, { id: '7569410', title: 'Decision Briefing: Q1 campaign launch' });
    const url = new URL(`https://x${paths[1]}`);
    assert.equal(url.pathname, '/wiki/api/v2/pages');
    assert.equal(url.searchParams.get('space-id'), '65538');
    assert.equal(url.searchParams.get('title'), 'Decision Briefing: Q1 campaign launch');
    assert.equal(url.searchParams.get('status'), 'current');
  } finally {
    api.asUser = original;
  }
});

test('a failed publish comes back as published: false with the reason, not as a thrown error', async () => {
  const original = api.asUser;
  api.asUser = () => ({
    requestJira: async () => ({ status: 500, ok: false, text: async () => 'Jira is down' }),
    requestConfluence: async () => ({ status: 500, ok: false, text: async () => 'Confluence is down' }),
    requestTeamworkGraph: async () => ({ status: 500, ok: false, text: async () => '' })
  });
  try {
    const result = await generateBriefing({ milestone: 'Q1', spaceKey: 'LD' });
    assert.equal(result.published, false);
    assert.match(result.error, /failed \(500\)/);
    assert.match(result.message, /Nothing was published/);
  } finally {
    api.asUser = original;
  }
});
