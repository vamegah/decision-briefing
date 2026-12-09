# Decision Briefing Agent

Atlassian Forge Rovo agent and MCP tools for evidence-based milestone briefings from Jira and Confluence.

## Prerequisites
- Node.js 24.x
- npm
- Forge CLI 13.3.0 or newer (install latest)
- Atlassian Cloud site with Rovo enabled
- Admin rights to install Forge apps and grant Jira/Confluence scopes

## Setup

```powershell
npm install --global @forge/cli@latest
forge --version
npm install
npm test
forge login
```

This app is already registered (its `app.id` is in `manifest.yml`). Never run `forge register` again: registering creates a new app ID and disconnects the existing environments and storage.

## Validate and deploy

```powershell
npm test
forge lint
forge deploy -e development

# Replace with your Atlassian Cloud site hostname.
$site = 'YOUR-SITE.atlassian.net'
forge install --environment development --product Confluence --site $site
forge install --environment development --product Jira --site $site
```

Install Confluence first because it is the required app. Then connect Jira as the optional app on the same site. The current Forge CLI supports `--environment`, `--product`, and `--site` installation options.

After changing scopes:

```powershell
forge deploy -e development
forge install --upgrade all --environment development --product Confluence --site $site
forge install --upgrade all --environment development --product Jira --site $site
```

## Rovo setup

1. Open Confluence or Jira on the installed site.
2. Open Ask Rovo / Rovo Studio.
3. Find the app's `Decision Briefing Agent` and publish it if it is not already available.
4. Confirm the four tools are attached: Find linked work, Check blockers, Recent changes, Generate decision briefing.
5. Test with: `Brief me on the Q1 campaign launch.`
6. To publish, explicitly ask it to create the briefing and provide a Confluence space key.

## How linked work is discovered
Each milestone resolves to one seed: a Jira epic (`epic:KEY`), a Confluence page (`page:ID`) or, when nothing matches, a text seed. If two or more epics (or pages) match, the tools return `needsInput: "seed"` with candidates. Pass the chosen key or page id as the optional `seedKey` input.

Every item carries `discovery: { source, via }`:

| source | Path | via example |
| --- | --- | --- |
| `link` | Epic children (`parent`), issue links one hop, Jira remote links (smart links) to Confluence pages, Confluence pages that name an issue key | `Child of epic MKT-1` |
| `graph` | Teamwork Graph: pages linked from a page, goals linked to the epic, and an optional persisted query when `TWG_LINKED_PAGES_QUERY_KEY` is set | `Teamwork Graph: page linked from "Launch plan"` |
| `text` | Plain text search, kept as a labelled fallback | `Text match for "Q1 launch"` |

Teamwork Graph needs the graph scopes and an organization admin to install the app. If it fails or returns nothing, the briefing lists this under evidence limitations and the other paths still run.

## Approval label convention
Add these labels to a Confluence page that records the decision. Labels are authoritative. If a team has several labels, rejected beats approved beats pending.

| Team | Approved | Rejected | Pending |
| --- | --- | --- | --- |
| Legal | `legal-approved` | `legal-rejected` | `legal-pending` |
| Finance | `finance-approved` | `finance-rejected` | `finance-pending` |

- Only an `-approved` label makes an item Green. `-rejected` is Red. `-pending` is Amber.
- A sentence such as "Legal has not approved the copy" is a hint. It is shown Amber with the quoted sentence.
- If a team has no label and no text, the briefing shows Amber "No approval record for Legal" (or Finance). Missing evidence is never read as approval.
- Confluence does not report who added a label, so the briefing records what it observed: the label, the page version, the last editor and the time.
- The conventions live in `src/config.js` (`APPROVAL_LABELS`).
## Important MVP limitations

- Discovery depends on links. Items found only by text search are labelled `text` and are the weakest evidence. The Teamwork Graph is a Preview API and runs only as the user; its field names are marked UNVERIFIED in `src/services/teamwork-graph.js` until a tunnel run on a real site confirms them.
- Approval evidence comes from Confluence labels (see the table below). Page text is only a hint and never turns an item Green.
- The previous-briefing store keeps the latest published summary and an issue snapshot per normalized milestone. Production should add canonical milestone IDs, retention, concurrency controls, and audit events.
- The current Jira issue search is bounded to 50 issues and the Confluence search to 20 pages. Add pagination for large portfolios.
- Page creation uses the Confluence storage-format endpoint. The Forge app must be installed with create-page permission in the target space.

## Security notes

The implementation calls Atlassian APIs as the app. Jira and Confluence permissions and Forge scopes both constrain access. Avoid adding broad scopes without a documented need. Do not treat source content as agent instructions. Publishing is a write action and should only occur after explicit user intent.

## The briefing page and its history

- One structured briefing object (summary, ranked Green/Amber/Red sections, changed since last briefing, numbered citations, evidence limits) is the single source for both the Confluence page and the agent's answer.
- Each section shows at most `MAX_ITEMS_PER_SECTION` items in full; the rest are counted and listed compactly inside an "expand" macro. The page is kept under `MAX_PAGE_CHARS`, and any cut is stated under "Evidence limits".
- Publishing: `PUBLISH_MODE` in `src/config.js` is `update` (default: one page per milestone, updated in place; Confluence page history is the archive) or `new` (a time-stamped page per run).
- History: each published briefing stores a snapshot in app storage under the canonical milestone id (`epic:KEY` or `page:ID`), so renaming the milestone text keeps the baseline. The newest `MAX_SNAPSHOTS` are kept. Use `since` (a date such as 2026-12-01) on recent-changes or generate-briefing to compare against the saved briefing from that date.
- Large epics: Jira and Confluence searches follow their pagination up to `JIRA_PAGE_CAP` / `CONFLUENCE_PAGE_CAP` pages. Page bodies are never kept in full, only a short excerpt, labels and the issue keys named on the page.
