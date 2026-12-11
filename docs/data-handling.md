# Data handling

What the Decision Briefing Agent reads, writes and stores, where, for how long, and how to export or delete it. It describes the app as built.

## What the app reads

Every read runs as the signed-in user (`api.asUser()`), so Jira, Confluence and the Teamwork Graph apply that person's permissions. A briefing only contains what its user may already see.

| Source | What | Used for |
| --- | --- | --- |
| Jira | Issues of the milestone epic: key, summary, status, priority, assignee name, due date, labels, issue type, parent, issue links, created and updated times; the changelog of recently changed issues | Green, Amber and Red; "what changed" |
| Confluence | Pages that are linked to the epic or name its issue keys: title, space, labels, version, last editor and time, and a bounded excerpt of the text (600 characters) | Legal and Finance approvals from labels; citations |
| Teamwork Graph | Goals linked to the epic; work items related to the epic; pages linked from a page; pull requests, builds and deployments linked to each issue (status, state, environment type, time and link) | Linked goals; more work and pages; the "Development" line |

Page bodies are never kept in full: only the excerpt, used during the request.

## What the app writes

| Where | What | When |
| --- | --- | --- |
| Confluence | One briefing page per milestone ("Decision Briefing: ..."), in the space the user names. Updated in place on later runs; the page history is the archive | Only when the user asks to publish and gives a space key |
| Jira | One remote link on the milestone epic to that briefing page (title and URL), refreshed on later publishes | Right after a publish, when the milestone is a Jira epic |

## What the app stores

| Data | Where | Contents | Kept |
| --- | --- | --- | --- |
| Briefing snapshots | Forge key-value storage (app storage), keys `briefing:<milestone id>:<time>` | Milestone id and text, time, overall status and counts, the briefing page id and URL; per issue: key, summary, status, priority, **assignee account id** (never the name), due date, updated time; per approval: team, state, labels, page id and version; per page: id, title, version, labels | The newest 10 per milestone; each expires **365 days** after it is written (a storage TTL; reads also ignore older ones) |
| Logs | Forge logs | Action name, milestone text, Confluence space key, briefing page id and URL, counts of issues, pages and changes, error messages (which can include the text of a Jira or Confluence error) | Forge's log retention |

The "Decision briefing" card on a Jira epic reads the newest snapshot of that epic (overall status, counts, time, page link and version) and shows it only to a viewer who can open the briefing page. It writes nothing.

Personal data: snapshots hold Atlassian account ids only, never names or email addresses; the next briefing reads the current assignee name from Jira as the user. Snapshots saved before 2026-12-10 can still hold assignee names until they expire. Logged error messages can contain account-related text. Snapshots are app storage shared by all users of the installation; the app only compares a user's own evidence against them and never returns their contents to another user (see the README security notes).

## Where the data lives

- Jira and Confluence data stays in those products and follows their permissions.
- Forge storage and logs are hosted by Atlassian for the installation. See [Forge storage](https://developer.atlassian.com/platform/forge/storage-reference/).
- The app declares no external egress: no data leaves Atlassian's platform.

## Export

- **The briefing page:** Confluence's own page export, and its page history.
- **Snapshots:** no export function. They hold no information that is not already on the briefing page or in Jira.

## Deletion

- **The briefing page:** delete it in Confluence. The next publish then creates a new page.
- **Snapshots:** they expire after 365 days. There is no function to delete one sooner. Uninstalling the app deletes its Forge storage under Atlassian's data retention policy.
- **Logs:** follow Forge's log retention.

## Not covered

Encryption, data residency and backups follow your Atlassian Cloud settings for Jira, Confluence and Forge. This app is not a records-management or approval system: a briefing is a summary of evidence, not a decision.