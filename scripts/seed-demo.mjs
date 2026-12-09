#!/usr/bin/env node
/**
 * Demo data seeder for the Decision Briefing Agent.
 *
 * WHAT IT DOES
 * It creates a realistic "Q1 Campaign Launch" on YOUR OWN Atlassian developer
 * site, so the demo in docs/demo-script.md has something to brief on:
 *   - one Jira epic with child issues, including a BLOCKED issue (its blocker
 *     is still open) and an OVERDUE issue with the highest priority;
 *   - one issue already Done (so the briefing has Green work);
 *   - a Confluence launch plan that the epic links to (a Jira remote link, the
 *     "smart link" path of discovery);
 *   - three Legal pages labelled legal-approved, legal-pending and
 *     legal-rejected, and one Finance page labelled finance-pending.
 *
 * SAFETY
 *   - DRY RUN BY DEFAULT. Without `--apply` the script only prints the plan
 *     and never calls the network. A test (tests/seed-demo.test.js) enforces this.
 *   - `--apply` is required to call the Jira and Confluence REST APIs. It
 *     writes to a real site, so run it yourself, on a site you own, and only
 *     after reading docs/manual-steps.md. Automated tooling must not run it.
 *   - Credentials come from environment variables and are never printed.
 *
 * USAGE (PowerShell)
 *   node scripts/seed-demo.mjs                 # dry run, prints the plan
 *   $env:SITE_URL='https://your-site.atlassian.net'
 *   $env:ATLASSIAN_EMAIL='you@example.com'
 *   $env:ATLASSIAN_API_TOKEN='...'             # from id.atlassian.com, API tokens
 *   $env:JIRA_PROJECT_KEY='DEMO'               # an existing Jira project
 *   $env:CONFLUENCE_SPACE_KEY='DEMO'           # an existing Confluence space
 *   node scripts/seed-demo.mjs --apply         # stage 1: create everything
 *   node scripts/seed-demo.mjs --apply --stage=2   # a later day: make edits
 *
 * "Edits across several days": Atlassian does not let an API caller backdate
 * history, so history is built by running the stages on different real days.
 * Stage 1 creates the data. Stage 2 (run the next day, before the second
 * briefing) completes one issue and edits a page, which gives the briefing
 * something real to report under "Changed since last briefing".
 *
 * REST SHAPES USED (checked against developer.atlassian.com):
 *   POST /rest/api/3/issue                       create issue (description in ADF)
 *   POST /rest/api/3/issueLink                   link two issues
 *   POST /rest/api/3/issue/{key}/remotelink      Jira remote link ("smart link")
 *   GET  /rest/api/3/issue/{key}/transitions     list transitions
 *   POST /rest/api/3/issue/{key}/transitions     move an issue
 *   GET  /rest/api/3/myself                      the API user's accountId
 *   GET  /rest/api/3/search/jql                  find issues by JQL
 *   POST /wiki/rest/api/content                  create a Confluence page
 *   POST /wiki/rest/api/content/{id}/label       add labels (body: [{prefix, name}])
 *   GET/PUT /wiki/rest/api/content/{id}          read and update a page (version + 1)
 * UNVERIFIED until a real run: the direction of the "Blocks" issue link. The
 * script posts the BLOCKER as inwardIssue and the BLOCKED issue as outwardIssue
 * so that the blocked issue reads "is blocked by". Check this once after stage 1
 * (see docs/manual-steps.md) because the Jira docs name the fields confusingly.
 */
import { pathToFileURL } from 'node:url';
import { Buffer } from 'node:buffer';

/** Adds a number of days to a date and returns it as YYYY-MM-DD (UTC), the format Jira's duedate field wants. */
function isoDay(base, offsetDays) {
  const d = new Date(base.getTime() + offsetDays * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Builds the full list of objects the seeder would create. It is a pure
 * function (no network, no clock unless you pass none) so tests can check it.
 *
 * Text in `{{epic.key}}` style is replaced with real values at apply time.
 *
 * @param {{ projectKey?: string, spaceKey?: string, today?: Date }} [options]
 * @returns {{ projectKey: string, spaceKey: string, epic: object, issues: object[], links: object[], pages: object[], stage2: object }}
 */
export function buildSeedPlan(options = {}) {
  const projectKey = options.projectKey || 'DEMO';
  const spaceKey = options.spaceKey || 'DEMO';
  const today = options.today || new Date();

  const epic = {
    ref: 'epic',
    issueType: 'Epic',
    summary: 'Q1 Campaign Launch',
    description: 'Umbrella epic for the Q1 campaign launch. Demo data created by scripts/seed-demo.mjs.'
  };

  // Child issues. `transitionToDone` moves the issue to a Done status after creation.
  // `assignToMe` assigns it to the API user so it does not show as "unassigned" risk.
  const issues = [
    {
      ref: 'copy', issueType: 'Task', summary: 'Finalize campaign copy',
      description: 'Final copy for the landing page and emails. Waiting on the legal review pages.',
      dueDate: isoDay(today, 7), priority: 'Medium', assignToMe: true, transitionToDone: false
    },
    {
      ref: 'creative', issueType: 'Task', summary: 'Paid media creative delivered',
      description: 'All ad creatives delivered and uploaded. Done.',
      dueDate: isoDay(today, -2), priority: 'Medium', assignToMe: true, transitionToDone: true
    },
    {
      ref: 'landing', issueType: 'Task', summary: 'Build campaign landing page',
      description: 'Landing page build. On track.',
      dueDate: isoDay(today, 12), priority: 'Medium', assignToMe: true, transitionToDone: false
    },
    {
      ref: 'vendor', issueType: 'Task', summary: 'Get promo-code vendor API access',
      description: 'The vendor has not issued production API keys yet. This blocks the promo-code work.',
      dueDate: isoDay(today, 4), priority: 'High', assignToMe: true, transitionToDone: false
    },
    {
      ref: 'promo', issueType: 'Task', summary: 'Promo-code checkout integration',
      description: 'Checkout integration for promo codes. Cannot start until the vendor API access issue is done.',
      dueDate: isoDay(today, 9), priority: 'High', assignToMe: true, transitionToDone: false
    },
    {
      ref: 'pressKit', issueType: 'Task', summary: 'Press kit and launch announcement',
      description: 'OVERDUE and critical: the press embargo date has passed and the announcement is not approved.',
      dueDate: isoDay(today, -3), priority: 'Highest', assignToMe: true, transitionToDone: false
    }
  ];

  // Issue links. "Blocks" link: `from` blocks `to`. See the UNVERIFIED note in the file header.
  const links = [
    { type: 'Blocks', from: 'vendor', to: 'promo' }
  ];

  // Confluence pages. Labels follow the README convention (src/config.js APPROVAL_LABELS).
  const pages = [
    {
      ref: 'plan', title: 'Q1 Campaign Launch: Plan', labels: [],
      body: 'Launch plan for epic {{epic.key}}. Owner: Marketing. Launch date: end of quarter.',
      linkFromEpic: true
    },
    {
      ref: 'legalCopy', title: 'Legal Review: Campaign Copy', labels: ['legal-approved'],
      body: 'Legal review of the campaign copy for {{epic.key}}. Decision: approved with no changes.'
    },
    {
      ref: 'legalPartners', title: 'Legal Review: Partner Disclosures', labels: ['legal-pending'],
      body: 'Legal review of partner disclosures for {{epic.key}}. Waiting for the partner contract to be signed.'
    },
    {
      ref: 'legalPromo', title: 'Legal Review: Promo Terms', labels: ['legal-rejected'],
      body: 'Legal review of the promo terms for {{epic.key}}. Decision: rejected. The prize wording needs to change.'
    },
    {
      ref: 'financeBudget', title: 'Finance Approval: Campaign Budget', labels: ['finance-pending'],
      body: 'Budget line for {{epic.key}}. Finance has not yet approved the final spend.'
    }
  ];

  // Edits to make on a later day (stage 2), so there is a real "what changed".
  const stage2 = {
    completeIssues: ['landing'],
    editPages: [
      { ref: 'financeBudget', appendText: 'Update: finance asked for a revised spend breakdown.' }
    ]
  };

  return { projectKey, spaceKey, epic, issues, links, pages, stage2 };
}

/** Prints the plan as readable text. Used by the dry run. */
function describePlan(plan, stage, log) {
  log('DRY RUN: nothing is created. Pass --apply to write to a real site.');
  log(`Jira project: ${plan.projectKey}   Confluence space: ${plan.spaceKey}   Stage: ${stage}`);
  if (stage === 1) {
    log('');
    log(`Epic: ${plan.epic.summary} (${plan.epic.issueType})`);
    for (const issue of plan.issues) {
      const flags = [`due ${issue.dueDate}`, `priority ${issue.priority}`];
      if (issue.transitionToDone) flags.push('moved to Done');
      log(`  - ${issue.summary} [${flags.join(', ')}]`);
    }
    log('Issue links:');
    for (const link of plan.links) {
      const from = plan.issues.find((i) => i.ref === link.from);
      const to = plan.issues.find((i) => i.ref === link.to);
      log(`  - "${from.summary}" ${link.type.toLowerCase()} "${to.summary}"`);
    }
    log('Confluence pages:');
    for (const page of plan.pages) {
      const labels = page.labels.length ? ` labels: ${page.labels.join(', ')}` : ' no labels';
      const link = page.linkFromEpic ? ' (linked from the epic as a Jira remote link)' : '';
      log(`  - ${page.title}${labels}${link}`);
    }
  } else {
    log('');
    log('Stage 2 edits (run on a later day):');
    for (const ref of plan.stage2.completeIssues) {
      log(`  - move "${plan.issues.find((i) => i.ref === ref).summary}" to Done`);
    }
    for (const edit of plan.stage2.editPages) {
      log(`  - edit page "${plan.pages.find((p) => p.ref === edit.ref).title}": append "${edit.appendText}"`);
    }
  }
}

/** Wraps plain text in the minimal Atlassian Document Format that Jira's v3 API requires for descriptions. */
function adf(text) {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

/** Escapes text for Confluence storage format (XHTML). */
function escapeXml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Builds a small HTTP helper bound to the site and credentials. The token is
 * only placed in the Authorization header and is never logged.
 */
function makeClient(site, email, token, fetchImpl) {
  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');
  return async function call(method, path, body) {
    const response = await fetchImpl(`${site}${path}`, {
      method,
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    if (!response.ok) {
      // Include the status and path, never the credentials.
      throw new Error(`${method} ${path} failed with HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    return text ? JSON.parse(text) : null;
  };
}

/** Moves an issue to the first transition whose target status is in the Done category. */
async function moveToDone(call, key) {
  const { transitions } = await call('GET', `/rest/api/3/issue/${key}/transitions`);
  const done = transitions.find((t) => t.to?.statusCategory?.key === 'done');
  if (!done) throw new Error(`No transition to a Done status is available for ${key}`);
  await call('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: done.id } });
}

/** Stage 1: creates the epic, issues, links, pages, labels and the remote link. Returns the created keys and ids. */
async function applyStage1(plan, call, site, log) {
  const me = await call('GET', '/rest/api/3/myself');
  const created = { issues: {}, pages: {} };

  const makeIssue = async (item, parentKey) => {
    const fields = {
      project: { key: plan.projectKey },
      issuetype: { name: item.issueType },
      summary: item.summary,
      description: adf(item.description)
    };
    if (parentKey) fields.parent = { key: parentKey };
    if (item.dueDate) fields.duedate = item.dueDate;
    if (item.priority) fields.priority = { name: item.priority };
    if (item.assignToMe) fields.assignee = { accountId: me.accountId };
    const issue = await call('POST', '/rest/api/3/issue', { fields });
    log(`Created issue ${issue.key}: ${item.summary}`);
    return issue.key;
  };

  created.epicKey = await makeIssue(plan.epic);
  for (const item of plan.issues) {
    created.issues[item.ref] = await makeIssue(item, created.epicKey);
    if (item.transitionToDone) await moveToDone(call, created.issues[item.ref]);
  }
  for (const link of plan.links) {
    await call('POST', '/rest/api/3/issueLink', {
      type: { name: link.type },
      inwardIssue: { key: created.issues[link.from] },
      outwardIssue: { key: created.issues[link.to] }
    });
    log(`Linked ${created.issues[link.from]} ${link.type.toLowerCase()} ${created.issues[link.to]}`);
  }
  for (const page of plan.pages) {
    const body = page.body.replace(/\{\{epic\.key\}\}/g, created.epicKey);
    const result = await call('POST', '/wiki/rest/api/content', {
      type: 'page',
      title: page.title,
      space: { key: plan.spaceKey },
      body: { storage: { value: `<p>${escapeXml(body)}</p>`, representation: 'storage' } }
    });
    created.pages[page.ref] = result.id;
    log(`Created page ${result.id}: ${page.title}`);
    if (page.labels.length) {
      await call('POST', `/wiki/rest/api/content/${result.id}/label`, page.labels.map((name) => ({ prefix: 'global', name })));
      log(`  labels: ${page.labels.join(', ')}`);
    }
    if (page.linkFromEpic) {
      // A Jira remote link to a Confluence page is the "smart link" discovery path.
      await call('POST', `/rest/api/3/issue/${created.epicKey}/remotelink`, {
        object: { url: `${site}/wiki/spaces/${plan.spaceKey}/pages/${result.id}`, title: page.title }
      });
      log(`  remote link added to ${created.epicKey}`);
    }
  }
  log('');
  log(`Done. Milestone to use in the demo: "Q1 Campaign Launch" (seed key ${created.epicKey}).`);
  return created;
}

/** Stage 2: finds the seeded objects by title and edits them. */
async function applyStage2(plan, call, log) {
  const jql = `project = "${plan.projectKey}" AND issuetype = Epic AND summary ~ "${plan.epic.summary}"`;
  const epics = await call('GET', `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary`);
  if (!epics.issues?.length) throw new Error('Seeded epic not found. Run stage 1 first.');
  const epicKey = epics.issues[0].key;

  for (const ref of plan.stage2.completeIssues) {
    const summary = plan.issues.find((i) => i.ref === ref).summary;
    const found = await call('GET', `/rest/api/3/search/jql?jql=${encodeURIComponent(`parent = ${epicKey} AND summary ~ "${summary}"`)}&fields=summary`);
    if (!found.issues?.length) throw new Error(`Issue "${summary}" not found under ${epicKey}`);
    await moveToDone(call, found.issues[0].key);
    log(`Moved ${found.issues[0].key} to Done`);
  }
  for (const edit of plan.stage2.editPages) {
    const title = plan.pages.find((p) => p.ref === edit.ref).title;
    const found = await call('GET', `/wiki/rest/api/content?title=${encodeURIComponent(title)}&spaceKey=${encodeURIComponent(plan.spaceKey)}&expand=version,body.storage`);
    const page = found.results?.[0];
    if (!page) throw new Error(`Page "${title}" not found. Run stage 1 first.`);
    const html = `${page.body.storage.value}<p>${escapeXml(edit.appendText)}</p>`;
    await call('PUT', `/wiki/rest/api/content/${page.id}`, {
      type: 'page',
      title: page.title,
      version: { number: page.version.number + 1 },
      body: { storage: { value: html, representation: 'storage' } }
    });
    log(`Edited page ${page.id}: ${title}`);
  }
}

/**
 * Command entry point, separated from the process so tests can call it.
 *
 * @param {string[]} argv Command line arguments (without node and script path).
 * @param {Record<string, string|undefined>} env Environment variables.
 * @param {{ fetch?: Function, log?: Function, today?: Date }} [deps] Injectable fetch, logger and clock.
 * @returns {Promise<number>} Process exit code.
 */
export async function run(argv, env, deps = {}) {
  const log = deps.log || ((line) => console.log(line));
  const fetchImpl = deps.fetch || globalThis.fetch;
  const apply = argv.includes('--apply');
  const stageArg = argv.find((a) => a.startsWith('--stage='));
  const stage = stageArg ? Number(stageArg.split('=')[1]) : 1;
  if (![1, 2].includes(stage)) {
    log('Unknown stage. Use --stage=1 (default) or --stage=2.');
    return 2;
  }
  const plan = buildSeedPlan({ projectKey: env.JIRA_PROJECT_KEY, spaceKey: env.CONFLUENCE_SPACE_KEY, today: deps.today });

  if (!apply) {
    describePlan(plan, stage, log);
    return 0;
  }

  // From here on the script talks to a real site. Check inputs before any request.
  const site = (env.SITE_URL || '').replace(/\/+$/, '');
  const email = env.ATLASSIAN_EMAIL;
  const token = env.ATLASSIAN_API_TOKEN;
  if (!site || !email || !token) {
    log('--apply needs SITE_URL, ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN in the environment. Nothing was sent.');
    return 2;
  }
  if (!site.startsWith('https://')) {
    log('SITE_URL must start with https://. Nothing was sent.');
    return 2;
  }
  if (!env.JIRA_PROJECT_KEY || !env.CONFLUENCE_SPACE_KEY) {
    log('--apply needs JIRA_PROJECT_KEY and CONFLUENCE_SPACE_KEY in the environment. Nothing was sent.');
    return 2;
  }
  const call = makeClient(site, email, token, fetchImpl);
  log(`Applying stage ${stage} to ${site}`);
  if (stage === 1) await applyStage1(plan, call, site, log);
  else await applyStage2(plan, call, log);
  return 0;
}

// Run only when started from the command line, not when a test imports this file.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2), process.env).then(
    (code) => { process.exitCode = code; },
    (error) => { console.error(error.message); process.exitCode = 1; }
  );
}
