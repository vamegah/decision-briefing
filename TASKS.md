# TASKS: bring Decision Briefing Agent to the Regulated Handoff Context standard

Written 2026-12-09. The deadline is **2026-12-22, 12:00 p.m. PT**; aim to submit by Dec 20. Regulated Handoff Context ("RHC") is the reference: tested, CI-gated, PR-only, deployed to production with a sharing link, and documented for judges.

## 1. Requirement coverage

The requirement: a Rovo agent with `rovo:mcp` tools that produces a one-page Decision Briefing for any business milestone. Status after the live run on the demo site, 2026-12-10, development 4.2.0 (see section 7).

| Requirement | Built | Seen working live | Gap |
| --- | --- | --- | --- |
| Rovo agent; "Brief me on the Q1 campaign launch." | Yes | **Yes** | None |
| Find linked epics and pages via smart links and mentions | Yes | **Yes**, after the search fix (PR #8) | None |
| ...and via Teamwork Graph | Yes; query types checked against the live schema; goals shown on the page (PR #9) | **Yes**: a goal linked to the epic appeared on the page as "Goal: Grow Q1 campaign revenue (Atlassian Goals; found by: Teamwork Graph: goal linked to MSD-19)". `context.cloudId` confirmed | None for the prize. Linked pages through the graph (`confluencePageLinkedConfluencePages`) not yet seen with a hit |
| Blockers, unresolved dependencies, overdue | Yes | **Yes** (owner confirmed Red/Amber/Green) | None |
| Recent changes | Yes | **Yes** (recent-changes after two publishes) | None |
| Legal and compliance labels on linked pages | Yes | **Yes** (2026-12-10): with the labels added to the demo pages (they were missing) and MSD-19 in their text, Legal is Red (`legal-rejected` beats `legal-approved`) and Finance is Amber (`finance-pending`), owner confirmed | None |
| Confluence page: Green, Amber, Red, cited, one-line "what changed" | Yes | **Yes**: created once, then updated in place (page 7569410, three updates) | The 409 conflict retry is tested only offline |
| `rovo:mcp` tools | Yes (manifest; contract test) | **Yes**: all four tools called from Kiro through `mcp-remote` (2026-12-10); after PR #10 the no-space-key case passed (owner) | None |
| Permissions follow the user | Yes; snapshot comparison limited to the user's evidence (PR #12) | **Yes** (2026-12-10): a second user without access to "Legal Review: Promo Terms" got a briefing with 4 pages, no mention of that page, no "rejected", and 0 changes against the owner's snapshot | Publish as a user without create permission (expected: readable error, no page) |

## 2. Contest fit

- **Multiple submissions are allowed** if each is "unique and substantially different" (rules, section 4). This app (business milestone briefings) and RHC (regulated expert handovers) are different products.
- **Category:** Apps for Business Teams.
- **Bonus prizes it qualifies for:** Best Agents (`rovo:agent` + actions), Best app with Atlassian MCP (`rovo:mcp`, 4 tools), and **Best apps with Teamwork Graph integration** (it reads the graph). RHC could not enter the Teamwork Graph prize. That prize needs the graph path to work live.
- **Marketplace prize:** skip, as for RHC (listed apps cannot be shared by installation link).
- **Original work:** `AGENTS.md`, `setup.ps1` and `.agents/` are tracked in a **public** repo. `AGENTS.md` is a vendor rules file. RHC keeps vendor tooling out of git. Decision needed (section 5).
- **Rovo on the judge's site:** free sites do not include Rovo. Same note as RHC.

## 3. Engineering standard gaps (RHC has these, this app does not)

| RHC standard | Here | Task |
| --- | --- | --- |
| GitHub Actions CI on every PR: tests, coverage, lint, `npm audit --omit=dev --audit-level=high` | **Done** (PR #4) | |
| Coverage floor (`test:coverage`) | **Done**: 95 / 77 / 88 (lines / branches / functions; measured 97.0 / 79.0 / 90.1) | |
| Per-file test run (`test:isolated`) | **Done** (PR #4) | |
| ESLint over `src`, `tests`, `scripts` | **Done** (PR #4; Forge's linter is `npm run lint:forge`) | |
| Manifest contract test (handlers exist, keys unique, agent and MCP list the same declared actions, read-only tools are `GET`, prompt resource resolves, every input is read by code) | **Done**: `tests/manifest-contract.test.js` (also: the four required tools, scopes match the README table) | |
| Test fakes that behave like Forge (`route` required) | Added in PR #1 | Done |
| `SKILL.md` for third-party agents, with a contract test | None | Add `skills/decision-briefing/SKILL.md` and its test |
| Branch and PR workflow; never push to `main` | Yes from PR #1 | Keep |
| `.gitattributes` (line endings) | **Done** | |
| `.gitignore` for vendor tooling | **Done** (PR #3; history rewritten, decision 1b) | |
| `npm audit`: 2 moderate (`glob`, `minimatch`) | Same as RHC | Accept, gated at high |
| Tests for the action entry points (`src/index.js`) | **Done**: `tests/handlers.test.js`, end to end with a fake site and store (index.js 47% -> 99.6% of lines) | |

No UI module is needed: the requirement's output is the Confluence page, so the RHC panel and project page work does not apply.

## 4. Submission standard gaps

| RHC standard | Here | Task |
| --- | --- | --- |
| `LICENSE` (MIT, Victor Amega) | None | Add |
| `PRIVACY.md` and `TERMS.md` for the sharing form | None | Add, from this app's data handling |
| `docs/data-handling.md` (what is stored, where, retention, export, deletion) | README has a security section | Add the page; note briefing history in KVS has no expiry yet |
| `docs/acceptance-runbook.md` with recorded live results | `docs/e2e-checklist.md` exists, no results | Run it and record results per case |
| README judge quick start: install link, what you need, steps with expected results, known limits | `docs/judge-setup.md` exists, no link, no tested status | Rewrite from tested behaviour |
| Production deploy, Sharing link (Confluence + Jira), clean-site install test | Development only | Deploy, share, test |
| MCP tested from an external client | Not run | Enable Tools, call each tool |
| Devpost text and video script from tested behaviour | `docs/devpost.md`, `docs/demo-script.md` drafts | Refresh after the live run |

## 5. Decisions for the owner

Answered 2026-12-09: 1 (b), history rewritten and vendor files ignored; 2 yes, MIT, Victor Amega; 3 yes, snapshots expire after 365 days; 4 yes, both apps on the demo site.

1. **Vendor files in the public repo** (`AGENTS.md`, `setup.ps1`, `.agents/`): (a) stop tracking them from now on, history keeps them; or (b) also rewrite history to remove them, as RHC did for the hostname. Is `setup.ps1` yours, or vendor tooling?
2. **LICENSE holder:** Victor Amega, MIT, as for RHC?
3. **Briefing history retention:** RHC expires operational events after 365 days. Should briefing snapshots expire too, and after how long? (Today they are capped by count, `MAX_SNAPSHOTS`, but never expire.)
4. **Which site for production and the video:** the demo site already runs RHC production. Both apps can be installed there side by side.

## 6. Proposed order

- **P0 (correctness, before anything is shown):** finish the live run (publish, republish, recent changes, labels, Teamwork Graph, MCP). Fix what fails, with a regression test each.
- **P1 (engineering gates):** CI, coverage floor, isolated tests, ESLint, manifest contract test, `.gitattributes`, vendor files per decision 1.
- **P2 (submission):** LICENSE, PRIVACY and TERMS, data handling, SKILL.md and its test, acceptance runbook results, README judge quick start, production deploy and sharing link, Devpost and video refresh.

## 7. Live results

Record each run here: date, version, what was tried, the result, and the `forge logs` evidence.

- 2026-12-09, development 3.1.0: every action failed ("You must create your route using the 'route' export"). Fixed in PR #1 (3.2.0).
- 2026-12-09, development 3.2.0: find-linked-work and check-blockers completed for "Q1 campaign launch" (`forge logs` 23:27 UTC). Owner reported "it works".
- 2026-12-10, 3.3.0 (PR #6): publishing failed with HTTP 410 "This deprecated endpoint has been removed". Confluence's v1 content endpoints (`POST /wiki/rest/api/content`, `GET`/`PUT /wiki/rest/api/content/{id}`) are gone for app tokens; page reads by id had also been failing silently. Fixed in PR #7 (v2 pages API, space id looked up from the key; scopes `read:page:confluence`, `write:page:confluence`, `read:space:confluence` replace `write:confluence-content`; major version 4.0.0, install upgraded).
- 2026-12-10, 4.0.0: "Confluence space LD was not found" was a wrong key (`LD` was an example); with the owner's personal space key the page was created (01:36 UTC, page 7569410) and then updated in place (01:48). The 365-day snapshot TTL was accepted.
- 2026-12-10, 4.0.0, Evidence limits on the page: all Confluence searches failed with 400 (`No field exists with the name: 'status'`; CQL has no `status` field), and the Teamwork Graph goals query failed validation (`Unknown type 'TownsquareGoal'`; the live schema says `AtlassianGoal`). Fixed in PR #8, with a test that validates every graph query against the saved live schema.
- 2026-12-10, 4.1.0: searches and Teamwork Graph ran without errors. Found and fixed in PR #8 (4.2.0): once search worked, the published briefing page itself was found as evidence (it names the epic's keys); pages titled "Decision Briefing:" are now left out.
- 2026-12-10, 4.2.0: publish updated page 7569410 again (02:40 UTC), recent-changes ran (02:41), no errors. Owner: "everything looks good".
- 2026-12-10, 4.3.0 (PR #9): goals were returned by find-linked-work but never put on the page. Fixed: the briefing lists linked goals, cited. With a goal ("Grow Q1 campaign revenue") linked to epic MSD-19, the published page showed it as a source found through the Teamwork Graph. Owner: "it works".
- 2026-12-10, 4.3.0, MCP from Kiro: the first connection timed out because an earlier `mcp-remote` sign-in (08:13) never finished and held the sign-in lock; the stuck processes were stopped and the sign-in completed. All four tools answered. Two findings: (1) `pageCount: 1` in every run, so the labelled Legal and Finance pages were never evidence (demo data: they do not name MSD-19); (2) "generate a briefing" with no space key published anyway (14:45 UTC): the client took the key from an earlier tool result. PR #10 tells clients, in the tool and input descriptions and the prompt, to use only a key the user typed.
- 2026-12-10, 4.5.0 (PRs #9, #10): owner reports all four MCP tests pass, including "generate a briefing" with no space key. The publish at 15:22 UTC (page 7569410 updated) found 5 Confluence pages, so the labelled Legal and Finance pages are now evidence. No errors after 15:00.
- 2026-12-10, 4.6.0 (PR #12): before the two-user test, three leaks through the shared briefing snapshot were found in the code and fixed (recent-changes returned the raw snapshot; "no longer found" named hidden issue keys; approval changes quoted a hidden page). Second user, with "Legal Review: Promo Terms" restricted to the owner: 4 linked pages, the page not named, no "rejected", 0 changes. Legal and Finance showed "No approval record" because the demo pages had no labels; after adding them, Legal Red and Finance Amber (owner: "it all works now").
