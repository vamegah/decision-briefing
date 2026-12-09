# Manual end-to-end checklist (live developer site)

Run this by hand on your own Atlassian developer site after the automated tests pass. The coder tooling never deploys or installs. Commands that change a site are marked **(you run it)**.

Record the date, site and result of each step. Stop at the first failure and note the exact error text.

## 0. Before you start
- [ ] `npm install` and `npm test` pass in the app folder.
- [ ] `npx -y @forge/cli lint` shows 0 errors. A "major version upgrade" approval notice is expected after a scope change.
- [ ] The site has an epic with child issues, at least one blocked and one overdue issue, one Jira remote link to a Confluence page, and Confluence pages labelled `legal-approved` and `finance-pending`.
- [ ] You can create pages in the target Confluence space (the app now acts as you).

## 1. Install and scopes
- [ ] **(you run it)** `forge deploy -e development`, then `forge install --upgrade` for Confluence and Jira on the site.
- [ ] The consent screen lists exactly the scopes in `manifest.yml` (README scopes table). No project graph scope.
- [ ] An org admin granted the Teamwork Graph scopes. The first call as a user who has not yet granted access may prompt for consent. Accept it.

## 2. Agent in Rovo
- [ ] Open Rovo Studio or Ask Rovo. The Decision Briefing Agent is listed and enabled.
- [ ] Ask: "Brief me on the Q1 campaign launch." The agent calls Find linked work, Check blockers and Recent changes.
- [ ] If two epics match, the agent asks which one, and the next call uses `seedKey`.
- [ ] The answer shows Red, Amber and Green in that order. Every item has a `[n]` citation with a working link and a "what changed" line or "No verified change found".
- [ ] The blocked and overdue issues are Red. A "Almost done" style status that is not in the Done category is not Green.
- [ ] Legal shows Green from the `legal-approved` label. Finance shows Amber from `finance-pending`.

## 3. Teamwork Graph denied path
- [ ] Ask an admin to remove one `read:graph:*` scope, or use a user without Teamwork Graph access.
- [ ] The briefing still completes through links and text search. Evidence limits names the Teamwork Graph as not checked.
- [ ] Restore the scope afterwards.

## 4. Permissions follow the user
- [ ] As a user who cannot see one of the issues or pages, the briefing does not mention it.
- [ ] As a user who cannot create pages in the space, publishing fails with a readable error and no page appears.

## 5. Publish and update in place
- [ ] Ask the agent to publish with a space key. A page "Decision Briefing: <milestone>" is created and the URL is returned.
- [ ] The page has the executive summary on top, status lozenges, numbered Sources and Evidence limits, and fits one screen of items per section.
- [ ] Ask to publish with an empty space key. The agent asks for the key and no page is created.
- [ ] Change an issue status, then publish again. The same page id gets a new version, no second page exists, and "Changed since last briefing" lists the change.
- [ ] Rename the milestone phrase but pass the same `seedKey`. The baseline is kept.
- [ ] Ask "what changed since 2026-12-01" (any past date with a saved briefing). The comparison uses the briefing from that date.
- [ ] Delete the page, publish again. A new page is created (the stored page was gone).

## 6. MCP client call
- [ ] Connect an MCP client to `https://mcp.atlassian.com/forge/<appUUID>` (app UUID is in `manifest.yml` `app.id`).
- [ ] The tools `find-linked-work`, `check-blockers`, `recent-changes`, `generate-briefing` are listed.
- [ ] Calling `check-blockers` with a milestone returns the structured `briefing` object.

## 7. Limits
- [ ] An epic with more than 50 children returns all of them (pagination), or Evidence limits says how many were read.
- [ ] Each action returns in about 20 seconds or less.
- [ ] `forge logs -e development` shows no `asApp` related errors and no secrets or page bodies.

## Unverified until this run
- Teamwork Graph selection-set names and page ARI format (see `src/services/teamwork-graph.js`).
- Confluence PUT / 409 retry behaviour (see `updateConfluencePage`).
- `payload.context.cloudId` is present in action payloads.
