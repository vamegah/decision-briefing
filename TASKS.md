# TASKS: bring Decision Briefing Agent to the Regulated Handoff Context standard

Written 2026-12-09. The deadline is **2026-12-22, 12:00 p.m. PT**; aim to submit by Dec 20. Regulated Handoff Context ("RHC") is the reference: tested, CI-gated, PR-only, deployed to production with a sharing link, and documented for judges.

## 1. Requirement coverage

The requirement: a Rovo agent with `rovo:mcp` tools that produces a one-page Decision Briefing for any business milestone.

| Requirement | Built | Seen working live | Gap |
| --- | --- | --- | --- |
| Rovo agent; "Brief me on the Q1 campaign launch." | Yes (`rovo:agent`, prompt, 4 conversation starters) | Yes, 2026-12-09 on 3.2.0 (find-linked-work, check-blockers) | None |
| Find linked epics and pages via smart links | Yes: epic children, issue links, Jira remote links, pages that name an issue key | Partly (the seeded epic and pages were found) | Confirm the remote-link path (plan page linked from the epic) |
| ...and via Teamwork Graph | Yes (`teamwork-graph.js`, 3 graph scopes) | No | Field names, page ARI shape and `context.cloudId` are UNVERIFIED in the code. Needs a live run, and an org admin for the graph scopes |
| Blockers, unresolved dependencies | Yes (status category, "is blocked by" links, overdue) | Ran; result not yet checked against the seed | Check Red/Amber/Green against the seeded data |
| Recent changes | Yes (`recent-changes`, saved-briefing comparison, `since` date) | No | Needs two published briefings |
| Legal and compliance labels on linked pages | Yes (`legal-*`, `finance-*`; label beats text; missing is Amber) | Not checked | Check against the four labelled pages |
| Confluence page: Green, Amber, Red, each with a cited source and a one-line "what changed" | Yes (`generate-briefing`, `render.js`, numbered citations, update in place) | No | Publish once, publish again (same page, new version, 409 retry untested) |
| `rovo:mcp` tools: find-linked-work, check-blockers, recent-changes, generate-briefing | Yes (manifest) | No | Live MCP call from a client |

Functionally the requirement is built. What is missing is live proof and the engineering and submission standard below.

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
| GitHub Actions CI on every PR: tests, coverage, lint, `npm audit --omit=dev --audit-level=high` | None (only GitGuardian runs) | Add `.github/workflows/ci.yml` |
| Coverage floor (`test:coverage`) | None | Add `node --test --experimental-test-coverage` with a floor set from today's numbers |
| Per-file test run (`test:isolated`) | `npm test` only | Add the script |
| ESLint over `src`, `tests`, `scripts` | `npm run lint` is `forge lint` only | Add ESLint (flat config) |
| Manifest contract test (handlers exist, keys unique, agent and MCP list the same declared actions, read-only tools are `GET`, prompt resource resolves, every input is read by code) | None | Add `tests/manifest-contract.test.js` |
| Test fakes that behave like Forge (`route` required) | Added in PR #1 | Done |
| `SKILL.md` for third-party agents, with a contract test | None | Add `skills/decision-briefing/SKILL.md` and its test |
| Branch and PR workflow; never push to `main` | Yes from PR #1 | Keep |
| `.gitattributes` (line endings) | None | Add |
| `.gitignore` for vendor tooling | No | Add, after the section 5 decision |
| `npm audit`: 2 moderate (`glob`, `minimatch`) | Same as RHC | Accept, gated at high |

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
