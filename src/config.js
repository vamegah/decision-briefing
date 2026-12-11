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
 * The teams whose approval a launch is expected to have when the request names none.
 * A team with no approval label is reported as missing evidence. A user can ask for other
 * teams in one request (the `approvalTeams` input of check-blockers and generate-briefing).
 */
export const EXPECTED_APPROVERS = Object.freeze(['legal', 'finance']);

/** The three label states every approval team uses: `<team>-approved`, `<team>-rejected`, `<team>-pending`. */
export const APPROVAL_STATES = Object.freeze(['approved', 'rejected', 'pending']);

/** A team key: lower-case letters, digits and single hyphens, 2-30 characters (it becomes part of a label). */
export const APPROVAL_TEAM_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Most approval teams one request can ask for. */
export const MAX_APPROVAL_TEAMS = 6;

/**
 * The Confluence labels that record a team's decision on a page. A team adds one of these
 * labels to say "this team has approved (or rejected, or is still reviewing) the work".
 * Labels are matched case-insensitively by the code that reads them.
 * @param {string} team Team key, for example "security".
 * @returns {{approved: string, rejected: string, pending: string}}
 */
export function approvalLabelsFor(team) {
  return Object.freeze(Object.fromEntries(APPROVAL_STATES.map((state) => [state, `${team}-${state}`])));
}

/** The labels of the default teams (Legal and Finance), for documentation and tests. */
export const APPROVAL_LABELS = Object.freeze(Object.fromEntries(EXPECTED_APPROVERS.map((team) => [team, approvalLabelsFor(team)])));

/** An open issue due within this many days is flagged as "at risk" (amber). */
export const AT_RISK_DUE_DAYS = 3;

/** An open issue not updated for this many days is flagged as "stale". */
export const STALE_DAYS = 14;

/** Maximum number of items shown in full in each Green, Amber or Red section. The rest are counted and listed compactly. */
export const MAX_ITEMS_PER_SECTION = 10;

/** Maximum agenda points for the launch meeting (Red items first, then at-risk Amber ones). */
export const MAX_AGENDA_ITEMS = 8;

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
/**
 * Maximum number of Jira search PAGES followed for one query (so 10 x 50 = 500 issues). Hitting it is reported.
 * This ceiling stays alongside the time budget because every issue found is kept in the saved
 * snapshot, and a Forge storage value must stay under 240 KiB.
 */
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
/**
 * Time budget for gathering evidence in one run, in milliseconds. A Rovo action must answer
 * within Forge's 55-second limit; the remaining ~15 s are left for building and publishing the
 * page. Remote links, page mentions, Teamwork Graph reads and changelogs are read until the
 * budget is used, and the briefing then says how much was read (see services/budget.js).
 */
export const EVIDENCE_TIME_BUDGET_MS = 40000;
/** Changelogs are read this many at a time (parallel calls) while the time budget lasts. */
export const CHANGELOG_CONCURRENCY = 5;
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

/** Safety ceiling on Teamwork Graph pages followed for one query (10 x 25 = 250 nodes); the time budget usually stops first. */
export const TWG_MAX_PAGES = 10;

/** Issue keys per Confluence mention search. Several batches run while the time budget lasts (one CQL query stays short). */
export const MENTION_KEY_BATCH = 10;

/**
 * Maximum labels of the seed epic used to find Confluence pages with the same label. Approval
 * labels (legal-approved, ...) and "blocked" are never used: they would pull in unrelated pages.
 */
export const SHARED_LABEL_CAP = 10;
