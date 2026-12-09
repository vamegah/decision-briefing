# Devpost text (draft)

Category: Apps for Business Teams. Deadline: Dec 22, 2026, 12:00pm PST. Replace the bracketed items before submitting.

## Problem

A Marketing lead walks into a launch-readiness meeting and needs to know: what Engineering work is still open, whether Legal flagged the copy, whether Finance approved the budget, and what changed since the last meeting. Today they ask around, or search Jira and Confluence without knowing JQL. Dashboards give numbers, not a narrative.

## Audience

Business team leads (marketing, product marketing, operations, program managers) who run launches and need a decision briefing, not a query tool.

## What it does

Ask "Brief me on the Q1 campaign launch." The agent resolves the milestone to a Jira epic or Confluence page, follows links to related work and pages, checks blockers, approvals and recent changes, and produces one Confluence page: executive summary, Red (decision needed), Amber (watch), Green (ready). Every item has a numbered citation and a one-line "what changed". A "Changed since last briefing" section compares with the saved snapshot. Publishing updates the same page, so page history is the archive.

## How it meets the Forge requirement

Built on Atlassian Forge (runtime nodejs24.x). Modules: `rovo:agent`, `rovo:mcp`, and four Forge `action` modules backed by functions in `src/index.js`. It uses Forge Key-Value Storage for briefing history and runs product calls as the signed-in user (`asUser`). It creates and updates Confluence pages through the Confluence REST API. [Add the app ID and sharing link: the app ID is in `manifest.yml`.]

## Best Agents (rovo:agent)

The Decision Briefing Agent is a purpose-built Rovo agent with a fixed workflow: resolve the milestone (asking one question if several epics match), find linked work, check blockers, read changes, then present the same structured briefing object the page is built from. Safety is part of the design: source text is treated as data, publishing needs a space key and an explicit request, and the agent never invents sources. Conversation starters cover the four common questions.

## Best app with Atlassian MCP (rovo:mcp)

The four tools (`find-linked-work`, `check-blockers`, `recent-changes`, `generate-briefing`) are exposed through the `rovo:mcp` module, so any MCP client can request a briefing, not just Rovo. The tools return structured JSON (the briefing object with sections, citations, evidence limits) instead of prose, which makes them composable in other agents. `generate-briefing` is a `CREATE` action and returns `needsInput` instead of guessing when it lacks a space key. The demo shows an external client calling `check-blockers`.

## Best apps with Teamwork Graph integration (consume only)

Discovery uses the Teamwork Graph through `requestTeamworkGraph` for the linked Confluence pages of a page, the goals of a Jira work item, and an optional persisted query a site admin can register. Results are tagged `graph` so judges can see which links came from the graph. The app consumes the graph only. It does not write to it. The Teamwork Graph is a Preview API, so a failure or missing scope is reported under Evidence limits and the link and text paths still run.

## Marketplace

Deferred. The Marketplace listing needs a review ticket, privacy and security details, and an org admin for the Preview API, so it is not claimed for this submission. See `docs/manual-steps.md`.

## Built with

Forge, Rovo agent, Rovo MCP, Teamwork Graph, Jira and Confluence REST APIs, JavaScript (ES modules), Forge Key-Value Storage.

## Links to add

- Demo video (public YouTube): [link]
- Sharing/installation link: [link]
- Repository: [link]
- Judge instructions: `docs/judge-setup.md`
