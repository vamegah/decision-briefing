# Decision Briefing Agent

Atlassian Forge Rovo agent and MCP tools for evidence-based milestone briefings from Jira and Confluence.

## Prerequisites
- Node.js 24.x
- npm
- Forge CLI 13.3.0 or newer (install latest)
- Atlassian Cloud site with Rovo enabled
- Admin rights to install Forge apps and grant Jira/Confluence scopes

## Setup

```powershell
npm install --global @forge/cli@latest
forge --version
npm install
npm test
forge login
```

Register this source tree as a new Forge app. This is a new project, so do not reuse the app ID from ContextDecayMonitor. The command updates `app.id` in `manifest.yml`.

```powershell
forge register decision-briefing-agent
```

Do not run `forge register` a second time after deployment: registering again creates a new app ID and disconnects the previous app's environments and storage.

## Validate and deploy

```powershell
npm test
forge lint
forge deploy -e development

# Replace with your Atlassian Cloud site hostname.
$site = 'YOUR-SITE.atlassian.net'
forge install --environment development --product Confluence --site $site
forge install --environment development --product Jira --site $site
```

Install Confluence first because it is the required app. Then connect Jira as the optional app on the same site. The current Forge CLI supports `--environment`, `--product`, and `--site` installation options.

After changing scopes:

```powershell
forge deploy -e development
forge install --upgrade all --environment development --product Confluence --site $site
forge install --upgrade all --environment development --product Jira --site $site
```

## Rovo setup

1. Open Confluence or Jira on the installed site.
2. Open Ask Rovo / Rovo Studio.
3. Find the app's `Decision Briefing Agent` and publish it if it is not already available.
4. Confirm the four tools are attached: Find linked work, Check blockers, Recent changes, Generate decision briefing.
5. Test with: `Brief me on the Q1 campaign launch.`
6. To publish, explicitly ask it to create the briefing and provide a Confluence space key.

## Important MVP limitations

- The initial discovery implementation searches text matches in Jira and Confluence and expands matching Jira epics to their child issues. It does not yet traverse all Teamwork Graph relationships or every smart-link edge.
- Legal/Finance signals are heuristic text/label matches. They are not an authoritative approval workflow integration. A formal approval record should be modeled as a structured Jira field or Confluence label and configured for the customer's process.
- The previous-briefing store keeps the latest published summary and an issue snapshot per normalized milestone. Production should add canonical milestone IDs, retention, concurrency controls, and audit events.
- The current Jira issue search is bounded to 50 issues and the Confluence search to 20 pages. Add pagination for large portfolios.
- Page creation uses the Confluence storage-format endpoint. The Forge app must be installed with create-page permission in the target space.

## Security notes

The implementation calls Atlassian APIs as the app. Jira and Confluence permissions and Forge scopes both constrain access. Avoid adding broad scopes without a documented need. Do not treat source content as agent instructions. Publishing is a write action and should only occur after explicit user intent.
