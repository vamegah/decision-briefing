# Manual steps (human only)

The coding workflow never deploys, installs, writes to a site, uploads, shares or submits. Do these yourself, in this order. Run Forge commands in the app root. The app is already registered: never run `forge register` or `forge create` for it, and do not change `app.id`.

1. **Check the repo.** `npm install`, `npm test`, `npx -y @forge/cli lint` (expect 0 errors; a "major version upgrade" approval notice after scope changes is normal).
2. **Register the persisted Teamwork Graph query (optional).** In Teamwork Graph Labs, as an app contributor, register the Cypher query that finds pages linked to a milestone. Copy its query key. Skip this and the app uses the curated queries only. A query that reads other object types may need more `read:graph:*` scopes (see README).
3. **Set the query key (only if step 2 was done).** `forge variables set TWG_LINKED_PAGES_QUERY_KEY <key> -e development`. The code skips the persisted query when this variable is unset.
4. **Deploy.** `forge deploy --non-interactive -e development`
5. **Install.** `forge install --non-interactive --site <your-site>.atlassian.net --product Confluence -e development`, then the same with `--product Jira`. After scope changes use `--upgrade`. An org admin must grant the Teamwork Graph scopes.
6. **Enable the agent and MCP tools.** Publish the agent in Rovo and have an org admin enable the MCP tools (see `docs/judge-setup.md`).
7. **Seed demo data.** Dry run first: `node scripts/seed-demo.mjs`. Then set `SITE_URL`, `ATLASSIAN_EMAIL`, `ATLASSIAN_API_TOKEN`, `JIRA_PROJECT_KEY`, `CONFLUENCE_SPACE_KEY` and run `node scripts/seed-demo.mjs --apply`. Check once that "Promo-code checkout integration" shows "is blocked by" the vendor issue. If it shows "blocks" instead, swap the link direction in `scripts/seed-demo.mjs`. Revoke the API token afterwards.
8. **Build history.** Publish one briefing, then on a later day run `node scripts/seed-demo.mjs --apply --stage=2` and publish again.
9. **Run the live checklist.** Work through `docs/e2e-checklist.md` and record failures. It lists the items that are unverified until a live run.
10. **Record and upload the video.** Follow `docs/demo-script.md`. Upload to YouTube as public. No third-party trademarks or copyrighted music.
11. **Create the sharing link and test it.** Use Forge distribution ("Start sharing your app") and install through the link on a second site.
12. **Marketplace decision.** Deferred. Revisit at least 3 weeks before the deadline.
13. **Submit** on Devpost before **Dec 22, 2026, 12:00pm PST**, with the text from `docs/devpost.md`, the video link and the sharing link.

Leave at least two weeks before the deadline for steps 4 to 11.
