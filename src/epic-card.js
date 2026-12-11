/**
 * Backend of the "Decision briefing" card on a Jira epic (jira:issueContext, epics only).
 *
 * The card shows the last published briefing for the epic: overall status, the Red, Amber and
 * Green counts, when it was published, and a link to the page. It reads the saved snapshot only,
 * so it makes no Jira search and no Teamwork Graph call.
 *
 * Permissions: the snapshot is app storage written from the publisher's view. The counts are
 * shown only when the viewer can open the briefing page itself (checked as the viewer), because
 * the page shows the same counts. Otherwise the card says a briefing exists but cannot be shown.
 * No issue summary, page title of evidence, or name ever leaves the snapshot through the card.
 */
import resolverPackage from '@forge/resolver';
import { getPreviousBriefing } from './storage/history.js';
import { getPage } from './services/atlassian.js';

// @forge/resolver is CommonJS: under ESM its class is on `.default`.
const Resolver = resolverPackage.default || resolverPackage;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/i;
const STATUSES = new Set(['RED', 'AMBER', 'GREEN']);

/**
 * The card's content for one epic.
 * @param {{issueKey?: string}} input The epic key from the issue view context.
 * @param {{getPreviousBriefing?: Function, getPage?: Function}} [deps] Test hooks.
 * @returns {Promise<{state: 'none'|'hidden'|'ready'|'error', issueKey?: string, overall?: string, counts?: object, generatedAt?: string|null, pageUrl?: string|null, pageVersion?: number|null, message?: string}>}
 */
export async function epicCardStatus({ issueKey } = {}, deps = {}) {
  const readSnapshot = deps.getPreviousBriefing || getPreviousBriefing;
  const readPage = deps.getPage || getPage;
  const key = String(issueKey || '').trim().toUpperCase();
  if (!ISSUE_KEY.test(key)) return { state: 'error', message: 'This card only works on a Jira issue.' };
  try {
    const snapshot = await readSnapshot(`epic:${key}`);
    if (!snapshot?.pageId) return { state: 'none', issueKey: key };
    // As the viewer: a page they cannot open (404 or 403) comes back as null.
    const page = await readPage(String(snapshot.pageId));
    if (!page) return { state: 'hidden', issueKey: key };
    const counts = snapshot.counts || {};
    const count = (name) => (Number.isInteger(counts[name]) && counts[name] >= 0 ? counts[name] : 0);
    return {
      state: 'ready',
      issueKey: key,
      overall: STATUSES.has(snapshot.overall) ? snapshot.overall : 'AMBER',
      counts: { red: count('red'), amber: count('amber'), green: count('green') },
      generatedAt: snapshot.generatedAt || null,
      pageUrl: snapshot.pageUrl || page.url || null,
      pageVersion: Number.isInteger(snapshot.pageVersion) ? snapshot.pageVersion : null
    };
  } catch (error) {
    console.error('[epic-card] Could not read the briefing status', { issueKey: key, message: error?.message });
    return { state: 'error', issueKey: key, message: 'The briefing status could not be read. Try again later.' };
  }
}

const resolver = new Resolver();
resolver.define('getBriefingStatus', ({ context }) => epicCardStatus({ issueKey: context?.extension?.issue?.key }));

/** The resolver function of the jira:issueContext module (manifest: index.epicCard). */
export const epicCard = resolver.getDefinitions();
