# Research: Teamwork Graph and rovo:mcp for Decision Briefing Agent

Researched from the official Atlassian developer docs and the Atlassian developer community, plus Context7 for Forge docs. Content is paraphrased. Items marked **UNVERIFIED** were not confirmed in a primary source and must be checked during implementation (use a `forge tunnel` log or the schema endpoint, not guesses).

## 1. Verdicts

| Question | Verdict |
| --- | --- |
| Can a Forge app read the Teamwork Graph (TWG)? | Yes. The TWG API is in **Preview** (changelog entry of 15 Oct 2026), supported like GA, with 1-month deprecation notice for breaking changes. |
| From where? | Backend: `api.asUser().requestTeamworkGraph(query, variables, operationName?)` from `@forge/api`. Frontend: `requestTeamworkGraph` from `@forge/bridge`. **Only as the user.** `asApp()` is not typed or documented. |
| Can the app write to the TWG? | Not through the API. "All Teamwork Graph API scopes are read-only." Writing means a `graph:connector` module that ingests *external* data. Connectors are currently **Jira-only** and out of scope here. |
| Does the bonus need a write? | No. The Devpost bonus reads "connects data into the graph and/or consumes data from the TWG API", so consuming is enough. |
| Is raw Cypher allowed? | No. New apps cannot send Cypher text at request time. Use curated GraphQL fields, or a persisted Cypher query registered once and executed by `queryKey`. |
| Does `rovo:mcp` exist and fit? | Yes (Preview, supported). The existing manifest shape is valid. |
| Are there install constraints? | Installing an app with TWG scopes **requires an organization admin**. Admins can toggle individual graph scopes per install. |

## 2. Teamwork Graph API (consume)

Sources: call-the-teamwork-graph-api, curated-queries, persisted-cypher-queries, scopes, limitations-and-considerations, requestTeamworkGraph bridge page (all under developer.atlassian.com/platform/teamwork-graph/ or /platform/forge/apis-reference/ui-api-bridge/).

- **Endpoint**: `POST https://<site>.atlassian.net/gateway/api/graphql/twg`. In Forge, call through `requestTeamworkGraph`, which sets the context header. Do not call it with a raw `requestAtlassian`.
- **Operation name rule**: every query must be named `company_operation` (company at least 3 chars, operation at least 4 chars, at most 100 total), for example `briefing_milestoneLinks`. A missing name fails with **HTTP 200** and a `DataFetchingException`. Treat a call as successful only when `data` exists **and** `errors` is empty (community report, thread 103629).
- **Curated queries** (no registration, typed, permission-filtered for the calling user). Relevant fields from the current catalog:
  - `jiraSpaceWorkItems(spaceAri)`: work items in a Jira space.
  - `jiraWorkItemGoals(id)`: Atlassian Goals linked to a work item.
  - `confluencePageLinkedConfluencePages(id)`: pages linked from a Confluence page.
  - `confluencePageContributors`, `confluencePageOwners`, `confluencePageCreator`: people for a page.
  - `jiraWorkItemLinkedExternalPullRequests`, `...Deployments`, `...Designs`: external artifacts on a work item.
  - `jiraWorkItemComments(id, since)`.
  - **There is no curated field for "Confluence pages linked to a Jira work item" or "work item to work item links".** The catalog also has no "children of an epic" field. Re-read the catalog from `GET https://<site>/gateway/api/graphql/twg/schema` before relying on this table, since new fields are added over time.
- **Arguments**: `first` is capped at 25 (25 is the default; more returns an error). Results are Relay connections, so loop on `pageInfo.hasNextPage`, because permission filtering happens after paging and a short page can still have more.
- **ARIs**: Jira work item `ari:cloud:jira:<cloudId>:issue/<numericIssueId>`. Confluence page and user ARI shapes: **UNVERIFIED** for pages (expected `ari:cloud:confluence:<cloudId>:page/<pageId>`). Confirm in the Query Builder (https://teamwork-graph.atlassian.com/query-builder) before coding. `cloudId` comes from the action `payload.context.cloudId`.
- **Persisted Cypher** (for traversals the catalog lacks, for example work item to Confluence page):
  - Register once with `POST /gateway/api/twg/cypher-queries` (body `appId`, `name`, `cypher`, `paramsSchema`) or in TWG Labs. The caller must be a **contributor on the app**. A community report says registration worked only from a **logged-in browser session**, not an API token, and another reports a 502 "Unable to store Cypher query" (thread 103830).
  - The returned `queryKey` is owned by the app (`appId`), so a key registered once works for every install of the same app. Allow about a minute to propagate (`QUERY_NOT_FOUND` before that).
  - Execute with the `customQuery(queryKey, queryParams, first, after)` field. Results use `CypherQueryResultNode` / `CypherQueryResultListNode`.
  - The exact relationship type name for "Jira work item links Confluence page" is **UNVERIFIED**. The docs page for `JiraWorkItemLinksConfluenceWhiteboard` exists, so look up the page-type sibling in the relationship-types reference.
- **Scopes** (per object type, pattern `read:graph:<object>:<product>`, all read-only). One scope is needed for **every object type a query starts from, passes through, or returns**. A missing scope returns **no error**, only empty or partial rows. Scope changes take about a minute. Reference:
  - Jira work item `read:graph:issue:jira`; Jira space `read:graph:project:jira`; work item remote link `read:graph:issue-remote-link:jira`.
  - Confluence page `read:graph:page:confluence`; Confluence space `read:graph:space:confluence`.
  - Atlassian user `read:graph:user:atlassian`; goal `read:graph:goal:atlassian`.
  - The broad `read:graph:jira` and `read:graph:confluence` EAP scopes are being retired. Do not use them. Forge has a scope cap of 50.
- **Known runtime hazards**:
  - Calling TWG from a Rovo action can fail intermittently with "User is not permitted to query this organization" (community thread 104086, staff could not reproduce it consistently). Treat TWG as **best-effort**: always fall back to Jira and Confluence REST discovery, and report the failure in Evidence limitations.
  - Rate limiting (`RATE_LIMIT_EXCEEDED`) can return zero rows. Retry with backoff, and never read an empty result as "nothing linked" without checking `errors`.
  - Rovo gives up on an action after about 20 seconds and tolerates about 1 MB of output. Keep actions well under both.
  - A scope change is a major version: `forge deploy`, then `forge install --upgrade`.
  - `@forge/api` in this repo is `^5.1.1` (5.3.0 installed). `requestTeamworkGraph` is documented against 8.x (npm latest is 8.6.0). Upgrade, then read the installed typings to confirm the call signature.

## 3. rovo:mcp module

Source: developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/.

- Shape: `modules.rovo:mcp[]` with `key` (regex `^[a-zA-Z0-9_-]+$`), `name` (at most 30 chars), `tools[]` (action keys, each under 64 chars, at most 50). At most **one** `rovo:mcp` module per app. The current manifest already matches.
- **Action required before 5 Jan 2027**: apps with a `rovo:mcp` module must also define `app.rovo` metadata. `manifest.yml` already has `app.rovo` (`tag`, `description`, `keywords`), so no change is needed. Re-check the exact field names with `forge lint`.
- Tools are available to custom Rovo Studio agents and to external MCP clients (Preview). External exposure is **off by default**. An org or site admin enables the tools in Atlassian Administration (Apps > Sites > site > Connected apps). The endpoint is `https://mcp.atlassian.com/forge/<appUUID>` where the UUID is the part of `app.id` after `ari:cloud:ecosystem::app/`. The client does OAuth 2.1; calls run with the invoking user's permissions.
- App tools only see data in the workspace (product) where the app is installed. Keep `compatibility.confluence.required: true` and add Jira as a supported product so both are reachable (already `jira.required: false`).
- Action inputs: keep GET verbs for read tools. Community reports say agents run from automation rules will not call CREATE/UPDATE/DELETE, and non-GET verbs were unreliable in chat. `generate-briefing` stays `CREATE` on purpose because it writes a page and needs explicit user intent.

## 4. Other APIs the plan uses (not yet verified in this session)

These are established Jira and Confluence REST endpoints. Confirm each against current docs (Context7 `/websites/developer_atlassian_platform_forge` or the REST reference) at the moment it is coded.

- Jira: `GET /rest/api/3/search/jql` (cursor pagination with `nextPageToken`), `GET /rest/api/3/issue/{key}/remotelink` (smart links to Confluence appear here), `fields=statuscategory` or `status.statusCategory.key` for done/in progress/to do, `expand=changelog`.
- Confluence: `GET /wiki/rest/api/content/search` (CQL, cursor/`start` pagination), `GET /wiki/rest/api/content/{id}/label`, `GET /wiki/rest/api/content/{id}/history`, `PUT /wiki/rest/api/content/{id}` with `version.number + 1` for update-in-place.
- **Who applied a label and when**: no endpoint was found that returns label author or timestamp. Plan around it: record labels and page version in the stored snapshot, and report "label first observed at X (page version N, last edited by Y)". Do not claim label authorship. Re-check before shipping.
- Forge KVS (verified via Context7): key length 500, value size 240 KiB. `kvs.transact()` conditions are documented for **custom entities** (`entityName`, `Filter`), not plain keys. The plan avoids locks by writing append-only unique keys.

## 5. Implications for the plan

1. TWG becomes one discovery source among three (graph, link, text). It runs as the user, so Gap 7 (`asUser`) and Gap 1 reinforce each other.
2. Curated fields cover goals, page-to-page links, space contents and people. Work item to page and work item to work item edges come from Jira REST (issue links, remote links, parent) and, if the user registers it, one persisted Cypher query.
3. Because TWG can silently return nothing, every result records `discovery: { source, via }` and the briefing states which sources were checked or unavailable.
4. Registering the persisted query is a manual, user-owned step (contributor access, browser session). The code reads the key from an env variable and skips that path if it is unset.
5. Judges installing from a link need an org admin to grant the graph scopes. The README must say so, and the app must work, with reduced discovery, when the scopes are declined.
