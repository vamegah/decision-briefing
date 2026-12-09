# Judge setup

How to install and try the Decision Briefing Agent on an Atlassian Cloud site you control.

## What you need

- An Atlassian Cloud site with Confluence and Rovo enabled (Jira is optional for installing but needed for the Jira data).
- An **organization admin** to install the app. The app declares Teamwork Graph scopes (a Preview API), and granting them needs an org admin.
- Permission to create pages in one Confluence space (the app acts as you, so you need it).

## Install

Use the sharing link from the Devpost submission (a Forge distribution link) and choose your site. Install on Confluence first, then Jira. The app asks for these scopes (all listed with reasons in the README "Security notes"):

`read:jira-work`, `read:confluence-content.all`, `read:confluence-space.summary`, `search:confluence`, `write:confluence-content`, `storage:app`, `read:graph:issue:jira`, `read:graph:goal:atlassian`, `read:graph:page:confluence`.

If you install from source instead, see the README "Validate and deploy".

## Enable the agent

1. Open Ask Rovo or Rovo Studio on the site.
2. Find **Decision Briefing Agent** and publish or enable it if needed.
3. Check that four tools are attached: Find linked work, Check blockers, Recent changes, Generate decision briefing.

## Label convention (how Legal and Finance approvals are read)

Add one of these labels to the Confluence page that records the decision:

| Team | Approved | Rejected | Pending |
| --- | --- | --- | --- |
| Legal | `legal-approved` | `legal-rejected` | `legal-pending` |
| Finance | `finance-approved` | `finance-rejected` | `finance-pending` |

Only `-approved` is Green. `-rejected` is Red. `-pending` is Amber. A team with no label is shown as Amber "No approval record". Page text is only a hint and never makes anything Green. The page must be linked to the milestone (Jira remote link, issue link, or mention the epic key).

## Try it with demo data

If the seed data is not already on the site, the site owner runs `node scripts/seed-demo.mjs` (dry run) to see the plan, then `--apply` per `docs/manual-steps.md`. Otherwise use your own epic with child issues and a few labelled pages.

## Sample prompts

- `Brief me on the Q1 campaign launch.`
- `What is blocking the Q1 campaign launch?`
- `What changed since the last launch briefing?`
- `What changed since 2026-12-01?`
- `Create a decision briefing for the Q1 campaign launch in space DEMO.` (publishes a page; needs a space key)
- If two epics match, the agent asks which one. Reply with the epic key.

## MCP tools

The same four actions are exposed through the `rovo:mcp` module. An Atlassian org admin must enable the app's MCP tools for the organisation. Then connect an MCP client to `https://mcp.atlassian.com/forge/2d35d0bf-9f06-42d6-b5c9-a14a39faeac1` (the UUID from `app.id` in `manifest.yml`) and call `find-linked-work`, `check-blockers`, `recent-changes` or `generate-briefing`. The exact admin steps depend on the current Atlassian admin UI. Check the Atlassian MCP documentation if a screen differs.

## If graph scopes are declined or missing

The Teamwork Graph is optional. Without it the agent still finds work through epic children, issue links, Jira remote links (smart links), Confluence pages that mention issue keys, and the labelled text fallback. The briefing lists "Teamwork Graph not checked" under Evidence limits and items with `graph` as the discovery source do not appear. Missing graph scopes fail silently on the Atlassian side, so the app reports the empty result as a limitation.

## Troubleshooting

- "Needs input: spaceKey": give a Confluence space key to publish.
- Nothing found: check the epic title matches the phrase, or pass the epic key.
- No page created: you may lack create permission in that space.
