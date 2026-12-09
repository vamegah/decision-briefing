# Demo script (under 5 minutes)

Goal: show a Marketing lead getting a cited Green / Amber / Red briefing before a launch meeting, then proving it updates when work changes.

## Before recording (not part of the video)

1. Complete `docs/manual-steps.md` through the install and `seed-demo.mjs --apply` steps. Stage 1 creates the "Q1 Campaign Launch" epic and the Confluence pages.
2. Run one briefing and publish it, so a saved baseline exists. Then run `node scripts/seed-demo.mjs --apply --stage=2` on a later day (it moves one issue to Done and edits the finance page). If you cannot wait a day, change one issue status and one page by hand just before step 5.
3. In the demo the user is signed in as someone who can create pages in the demo space.
4. An Atlassian admin has enabled the app's MCP tools for your organisation (see `docs/judge-setup.md`, "MCP tools").

## Steps and timing

| Time | Step | What to say and show |
| --- | --- | --- |
| 0:00 | The problem | "Before a launch meeting I need to know what is still open, whether Legal signed off, whether Finance approved the budget, and what changed. Today I ask around or search Jira and Confluence by hand." |
| 0:30 | Ask the agent | Open Rovo, choose Decision Briefing Agent, type: `Brief me on the Q1 campaign launch.` The agent calls Find linked work, Check blockers and Recent changes. |
| 1:00 | Show the discovery path | Point at the items. Each shows how it was found: `link` (epic child, issue link, the Jira remote link to the launch plan), `graph` (Teamwork Graph) or `text` (labelled fallback). If the Teamwork Graph is not enabled, show the line under Evidence limits. |
| 1:45 | Show the Red decision | Red lists the blocked promo-code issue (its blocker "Get promo-code vendor API access" is still open), the overdue Highest-priority press kit issue, and Legal "Promo Terms" (`legal-rejected`). Each has a `[n]` citation and a one-line "what changed". |
| 2:15 | Amber and Green | Amber: Legal "Partner Disclosures" (`legal-pending`) and Finance (`finance-pending`). Green: the delivered media creative and Legal "Campaign Copy" (`legal-approved`). Say: "Approvals come from page labels, not guessed from text." |
| 2:45 | Publish | Say: `Publish this briefing to space DEMO.` (use your space key). The agent returns the page link. |
| 3:00 | Change one thing | In Jira move the press kit issue to In Progress, or label the finance page `finance-approved`. |
| 3:30 | Re-run | Ask: `What changed since the last briefing?` Show "Changed since last briefing" with the new line. Ask it to publish again. |
| 4:00 | Open the page | Open the Confluence page. Show the executive summary, status lozenges, numbered Sources, Evidence limits. Open Page history: the same page has a new version (updated in place, not a second page). |
| 4:20 | MCP call | In an external MCP client connected to `https://mcp.atlassian.com/forge/2d35d0bf-9f06-42d6-b5c9-a14a39faeac1` (the UUID is the part after `app/` in `app.id` in `manifest.yml`), call `check-blockers` with `milestone: "Q1 campaign launch"`. Show the structured `briefing` object in the reply. |
| 4:45 | Close | "Every claim is cited. The agent only reads what the signed-in user can see, and it writes one page, only when asked." |

## Rules for the video

- Public YouTube video. No third-party trademarks or copyrighted music.
- Keep the client name in the MCP step generic on screen if it shows a logo.
- Do not show API tokens or the `.env` of the seed script.
