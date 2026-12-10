/**
 * Links into Confluence's own page history, built from a page URL the app already has.
 *
 * Confluence keeps every version of a page. These links let a briefing point at the exact
 * version it compared against, and at the side-by-side comparison of two versions of an
 * evidence page, so the page history serves as the audit trail behind "what changed".
 */

/** Atlassian account ids: letters, digits, colon, underscore and hyphen only. */
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

/**
 * True for a value shaped like an Atlassian account id (safe to put in a user mention).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAccountId(value) {
  return typeof value === 'string' && ACCOUNT_ID.test(value);
}

/**
 * The Confluence base ("https://site.atlassian.net/wiki", or "/wiki" for a same-site path)
 * of a page URL, or null when the URL is not a Confluence page link.
 * @param {string} url A page URL such as https://site.atlassian.net/wiki/spaces/X/pages/1/T.
 * @returns {string|null}
 */
export function confluenceBase(url) {
  const text = String(url || '');
  const absolute = /^(https:\/\/[^/\s]+)\/wiki(\/|$)/.exec(text);
  if (absolute) return `${absolute[1]}/wiki`;
  return text.startsWith('/wiki/') ? '/wiki' : null;
}

const NUMBER = /^\d+$/;

/**
 * Link to one version of a page (Confluence's "view page version").
 * @param {string} pageUrl Any URL of the page, used for the site.
 * @param {string|number} pageId Numeric page id.
 * @param {string|number} version Version number.
 * @returns {string|null}
 */
export function pageVersionUrl(pageUrl, pageId, version) {
  const base = confluenceBase(pageUrl);
  if (!base || !NUMBER.test(String(pageId)) || !NUMBER.test(String(version))) return null;
  return `${base}/pages/viewpage.action?pageId=${pageId}&pageVersion=${version}`;
}

/**
 * Link to Confluence's comparison of two versions of a page.
 * @param {string} pageUrl Any URL of the page, used for the site.
 * @param {string|number} pageId Numeric page id.
 * @param {string|number} from Older version.
 * @param {string|number} to Newer version.
 * @returns {string|null}
 */
export function pageCompareUrl(pageUrl, pageId, from, to) {
  const base = confluenceBase(pageUrl);
  if (!base || ![pageId, from, to].every((value) => NUMBER.test(String(value)))) return null;
  return `${base}/pages/diffpagesbyversion.action?pageId=${pageId}&selectedPageVersions=${from}&selectedPageVersions=${to}`;
}