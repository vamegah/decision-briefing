# Privacy policy

Last updated: 2026-12-10

This policy covers the Forge app **Decision Briefing Agent** ("the app"), published by Victor Amega, an individual developer ("I").

## Summary

The app runs entirely on Atlassian's Forge platform. It reads your Jira, Confluence and Teamwork Graph data as the signed-in user, writes one Confluence page per milestone (and one link to it on the Jira epic) when you ask it to, and keeps short snapshots in Forge storage that Atlassian hosts for your installation. It sends no data outside Atlassian, and I cannot see or access your data.

## What the app processes

- **Read, as the signed-in user:** Jira issues of the milestone (summary, status, priority, assignee name, dates, labels, links and recent history), linked Confluence pages (title, labels, version, last editor and a short text excerpt), and goals, related work items, pages and development activity (pull request, build and deployment status) linked through the Teamwork Graph.
- **Written, only when you ask to publish:** one Confluence briefing page per milestone, in the space you name, and one link to it on the milestone's Jira epic.
- **Stored in Forge storage:** snapshots of each published briefing, used to say what changed next time. They contain issue keys, summaries, statuses, priorities, the assignee's Atlassian account id and due dates, approval states and page titles and versions.

The app stores Atlassian account ids only: no names, email addresses or other profile data. Names are read from Jira when a briefing is made and shown only to that user.

Rovo and MCP conversations are handled by Atlassian Rovo and your MCP client under their own terms. The app receives only the values passed to its actions.

## Where it is stored and for how long

- Snapshots are kept in Forge storage for your installation: at most 10 per milestone, each deleted after 365 days.
- Confluence briefing pages stay until someone deletes them. Uninstalling the app does not remove them.
- Forge logs, which Atlassian keeps for a limited time, contain action names, the milestone text, space keys, page links, counts and error messages. As the developer I can read these logs for troubleshooting.
- When the app is uninstalled, Atlassian deletes its Forge storage under Atlassian's data retention policy.

Full details are in [docs/data-handling.md](docs/data-handling.md).

## Sharing

I do not sell, rent or share your data. The app uses no analytics, advertising or tracking, and declares no external network access.

## Your rights

Your Atlassian site administrators control the data. Briefing pages can be exported and deleted in Confluence. Snapshots expire after 365 days; before that they can only be removed by uninstalling the app. Because I have no access to your site's data, requests to access or erase personal data should go to your site administrator.

## Changes

I will update this page when the app's data handling changes, and change the date at the top.

## Contact

Open an issue at https://github.com/vamegah/decision-briefing/issues.