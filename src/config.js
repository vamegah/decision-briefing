/**
 * Central settings for the Decision Briefing Agent.
 *
 * Every threshold, limit and label convention lives here so that it can be
 * tuned in one place instead of being scattered through the code.
 * Each object is frozen with Object.freeze, which means other files can read
 * the values but cannot change them by accident while the app is running.
 * (Object.freeze is shallow, so nested objects and arrays are frozen too.)
 */

/**
 * Confluence labels that record a Legal or Finance decision on a page.
 * A team adds one of these labels to a page to say "this team has approved
 * (or rejected, or is still reviewing) the work". Labels are matched
 * case-insensitively by the code that reads them.
 */
export const APPROVAL_LABELS = Object.freeze({
  legal: Object.freeze({
    approved: 'legal-approved',
    rejected: 'legal-rejected',
    pending: 'legal-pending'
  }),
  finance: Object.freeze({
    approved: 'finance-approved',
    rejected: 'finance-rejected',
    pending: 'finance-pending'
  })
});

/**
 * The teams whose approval a launch is expected to have.
 * A team in this list with no approval label is reported as missing evidence.
 */
export const EXPECTED_APPROVERS = Object.freeze(['legal', 'finance']);

/** An open issue due within this many days is flagged as "at risk" (amber). */
export const AT_RISK_DUE_DAYS = 3;

/** An open issue not updated for this many days is flagged as "stale". */
export const STALE_DAYS = 14;

/** Maximum number of items shown in full in each Green, Amber or Red section. The rest are counted and listed compactly. */
export const MAX_ITEMS_PER_SECTION = 10;

/** Maximum characters in the generated Confluence page body. */
export const MAX_PAGE_CHARS = 30000;

/**
 * Every briefing page the app publishes starts with this title. Discovery leaves such pages
 * out: a published briefing names the epic's issue keys, so without this it would be found
 * by the mention and text searches, cite itself, and show up as "changed" after every publish.
 */
export const BRIEFING_TITLE_PREFIX = 'Decision Briefing:';

/** Maximum number of saved briefing snapshots kept per milestone. */
export const MAX_SNAPSHOTS = 10;

/**
 * Saved briefing snapshots expire this many days after they are written (a Forge
 * key-value storage TTL). Snapshots hold account-free evidence only (issue keys,
 * statuses, page ids, label states), but nothing should be kept forever: after a year
 * a briefing is no longer a useful baseline. Forge's maximum TTL is one year.
 */
export const SNAPSHOT_RETENTION_DAYS = 365;

/** Jira issues requested per search call (Jira's default page size). */
export const JIRA_PAGE_SIZE = 50;
/** Maximum number of Jira search PAGES followed for one query (so 10 x 50 = 500 issues). Hitting it is reported. */
export const JIRA_PAGE_CAP = 10;

/** Confluence pages requested per search call. */
export const CONFLUENCE_PAGE_SIZE = 25;
/** Maximum number of Confluence search PAGES followed for one query (so 4 x 25 = 100 pages). Hitting it is reported. */
export const CONFLUENCE_PAGE_CAP = 4;
/** Maximum issue keys remembered from one Confluence page body. */
export const PAGE_KEY_CAP = 50;
/** Maximum compact "overflow" entries listed in the expand macro of one section. */
export const MAX_OVERFLOW_ITEMS = 40;
/** Maximum "possible match" items (weak text-only hits) listed in a briefing. */
export const MAX_POSSIBLE_MATCHES = 10;
/** Maximum issues whose changelog is read per run (each is one API call). */
export const CHANGELOG_ISSUE_CAP = 15;
/** Maximum changelog entries kept per issue. */
export const CHANGELOG_ENTRY_CAP = 5;
/** How many times a page update is retried after a version conflict (HTTP 409). */
export const PAGE_UPDATE_RETRIES = 1;

/** Maximum characters of page text kept as an excerpt for each Confluence page. */
export const EXCERPT_CHARS = 600;

/**
 * How a briefing is written to Confluence.
 * "update" means: update the existing briefing page for the milestone when
 * there is one, instead of creating a new page on every run.
 */
export const PUBLISH_MODE = 'update';

/**
 * Prefix for the GraphQL operation names sent to the Teamwork Graph, which
 * makes our requests easy to find in logs.
 */
export const TWG_OPERATION_PREFIX = 'briefing';

/** How many times a Teamwork Graph call is tried when it is rate limited or fails with a 5xx error. */
export const TWG_MAX_ATTEMPTS = 3;

/** First retry delay in milliseconds. It doubles on every further attempt (backoff). */
export const TWG_RETRY_BASE_MS = 500;

/** Teamwork Graph page size. The API rejects values above 25. */
export const TWG_PAGE_SIZE = 25;

/** Maximum Teamwork Graph pages followed for one query, so one call cannot use up the action's time budget. */
export const TWG_MAX_PAGES = 4;

/** Maximum issues (the seed plus its children) whose Jira remote links are read during discovery. */
export const REMOTE_LINK_ISSUE_CAP = 25;

/** Maximum issue keys searched for in Confluence page text during discovery. */
export const MENTION_KEY_CAP = 10;
