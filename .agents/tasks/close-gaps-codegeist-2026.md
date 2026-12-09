# Task: Close the gaps in Decision Briefing Agent for Codegeist 2026

Project root: `c:\projects\ContextDecayMonitor\decision-briefing-agent`
Deadline: Dec 22, 2026, 12:00pm PST (Devpost submission)
Category: Apps for Business Teams
Target bonus prizes: Best Agents (rovo:agent), Best app with Atlassian MCP (rovo:mcp), Best apps with Teamwork Graph, optionally Best Marketplace app.

## Goal
Deliver the idea as pitched: a Rovo agent that, for "Brief me on the Q1 campaign launch", discovers linked Jira and Confluence work through smart links and Teamwork Graph, checks blockers, dependencies, legal/finance sign-off and recent changes, and publishes a one-page Confluence briefing with Green / Amber / Red sections. Every claim cites a source and carries a one-line "what changed".

## Done when
- All gap items below are done, or explicitly cut with a reason recorded in the README.
- `npm test` and `forge lint` pass.
- The app is deployed and installed on a developer site seeded with realistic demo data, and the demo script below runs end to end.
- Judges can install it from a sharing link using written setup steps.

## Gap 1: Teamwork Graph and link-based discovery (highest priority)
Problem: discovery is `text ~ "milestone"` in JQL/CQL plus epic children. It does not use smart links or Teamwork Graph, and the Teamwork Graph bonus is not claimable.
- [ ] Research the current Forge Teamwork Graph API (consume and, if available, write) and the `rovo:mcp` module shape. Record findings in `docs/research.md`.
- [ ] Resolve a milestone to a seed (epic, Confluence page, or Jira Product Discovery/Goal item), then traverse relationships: Jira issue links, remote links, Confluence page links and mentions, and Teamwork Graph relations.
- [ ] Keep text search only as a labeled fallback. Each discovered item records how it was found (graph, link, text match).
- [ ] Ask one clarifying question when several seeds match.
- Acceptance: for the seeded demo milestone, `find-linked-work` returns items found through graph/link edges, and each shows its discovery path.

## Gap 2: Reliable legal and finance approval evidence
Problem: `summarizeApproval` and `classifyApprovalEvidence` match keywords in free text. "Legal has not approved" can classify wrongly, and pages without a keyword are dropped silently.
- [ ] Define an explicit convention: Confluence labels (`legal-approved`, `legal-rejected`, `legal-pending`, `finance-approved`, and so on) and/or a Jira field or status. Document it in the README.
- [ ] Make labels the authoritative source. Free text is only a hint, shown as Amber with the quoted sentence.
- [ ] Handle negation ("not approved", "pending", "waiting for").
- [ ] Missing evidence for an expected approval (legal, finance) is shown as an Amber "no approval record" item, never dropped.
- [ ] Record who applied the label and when (page version/history) so "what changed" is real.
- Acceptance: unit tests cover approved, rejected, pending, negated and missing cases.

## Gap 3: A true one-page, cited, narrative briefing
Problem: the published page lists one bullet per issue, uses raw changelog text, has no summary, and uses a path different from the agent's narrative.
- [ ] Add an executive summary at the top: overall status, a one-sentence verdict, and the top three decisions needed.
- [ ] Group items (by epic/workstream/owner) and rank them, with a cap per section and a "show more" for the rest. Target: fits on one page for a 40-issue epic.
- [ ] Write a one-line "what changed" per item in plain language (for example "Moved from In Review to Blocked on Dec 3 by Dana").
- [ ] Add a "Changed since last briefing" section based on the stored snapshot.
- [ ] Number the citations and link each to its source. Add a sources/evidence-limits footer.
- [ ] Make the agent's chat answer and the published page come from the same structured briefing object.
- [ ] Use Confluence storage-format macros (status lozenges, panels) for a polished look.
- [ ] Add a title with the time, or update the previous page instead of colliding on same-day runs. Decide and document.
- Acceptance: a human can read the page in under two minutes and see what to decide.

## Gap 4: Milestone matching quality and limits
Problem: loose text search, caps of 50 issues and 20 pages, and page text truncated at 12,000 characters.
- [ ] Paginate Jira and Confluence results.
- [ ] Rank candidates by link distance and relevance, and drop weak matches (report them as "possible matches").
- [ ] Do not hold full page bodies in memory. Extract only approval and status sections.
- [ ] Report truncation explicitly in Evidence limitations.

## Gap 5: Better, trustworthy classification
- [ ] Rework `classifyIssue`: Green only on explicit completion; Amber means open and on track; Red means blocked, overdue or rejected. Avoid an all-Amber report by separating "on track" from "at risk" (due-date proximity, no recent activity, unassigned).
- [ ] `blockedBy` must check whether the blocking issue is resolved.
- [ ] Use Jira status categories (`statusCategory.key`) instead of regex on status names for done/in progress.
- [ ] Make thresholds configurable in one place.
- Acceptance: tests for each rule, including a resolved blocker and a custom status name containing "done".

## Gap 6: Change tracking ("what changed since the last meeting")
Problem: history is keyed by normalized milestone text; renamed milestones lose their baseline.
- [ ] Key history by a canonical milestone ID (seed epic key or page ID).
- [ ] Store a snapshot of issues, approvals and page versions. Keep a bounded number of previous briefings.
- [ ] Support "since date X" and "since last briefing".
- [ ] Add concurrency safety for two simultaneous briefings.

## Gap 7: Permissions and security
- [ ] Use `asUser()` for reads in agent actions where the context allows, so a user only sees what they can open. Document any `asApp()` use and why.
- [ ] Trim scopes to the minimum. Re-check after the Teamwork Graph work.
- [ ] Confirm that untrusted Jira/Confluence text never reaches the prompt as instructions (add a test or a documented design note). Keep HTML escaping tests.
- [ ] Publishing requires explicit user intent. Keep that check and test it.

## Gap 8: Cleanup and repository hygiene
- [ ] Remove the stub `resolver` function and `src/decision-briefing.js` if unused.
- [ ] Remove `.forge/tunnel-output` from the project and make sure `.gitignore` covers it.
- [ ] `git init`, first commit, and sensible commits from here on.
- [ ] Fix any character-encoding problems (`—`, `→`) so source and output are valid UTF-8.
- [ ] Add JSDoc/comments in line with `AGENTS.md`.

## Gap 9: Tests and verification
- [ ] Unit tests for the Atlassian service layer using mocked `@forge/api` responses.
- [ ] Tests for changelog diffing and the history store.
- [ ] A fixture for a 40-issue epic that proves the one-page output.
- [ ] A manual end-to-end checklist on the live developer site (see demo script).

## Gap 10: Submission package
- [ ] Seed a developer site with demo data: one launch epic with child issues, a blocked issue, an overdue critical issue, a legal page with labels (one approved, one pending, one rejected), a finance page, and issue and page history across several days.
- [ ] Demo script (under 5 minutes): ask the agent; show discovery path; show the Red decision; change one thing in Jira/Confluence; re-run and show "changed since last briefing"; open the published page; call a tool through MCP from an external client.
- [ ] Record the demo video and upload it to YouTube as public. No third-party trademarks or copyrighted music.
- [ ] Create the sharing/installation link (`forge` distribution "Start sharing your app") and test it on a second site.
- [ ] Write judge setup instructions (install, enable the agent, label convention, sample prompts).
- [ ] Write the Devpost text: problem, audience, how it meets the Forge requirement, and one write-up per bonus prize.
- [ ] Decide on a Marketplace listing and, if yes, get the review ticket link.

## Order of work
1. Gap 8 (cleanup, git), then Gap 1 research.
2. Gaps 1, 2 and 5 (evidence and classification).
3. Gaps 6, 4 and 3 (history, scale, the one-page output).
4. Gaps 7 and 9 (security and tests).
5. Gap 10 (seeding, demo, submission). Leave at least two weeks before the deadline.

## Open decisions
- Which Teamwork Graph APIs are available to a Forge app on the target site today, and which scopes do they need?
- Update-in-place versus a new page per briefing.
- Label convention versus a Jira field for approvals.
- Whether to pursue the Marketplace bonus.
