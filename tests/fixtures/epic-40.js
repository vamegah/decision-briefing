/**
 * Fixture: an epic with 40 child issues, used to prove the briefing stays on one page.
 *
 *  - 15 issues are done (GREEN)
 *  - 15 are in progress (AMBER; every third one is unassigned, so "at risk")
 *  - 10 are blocked by an unresolved issue (RED)
 * One summary contains a <script> tag, to prove source text is escaped.
 */
/** The moment the briefing is generated in the tests. */
export const NOW = new Date('2026-12-01T12:00:00Z');
/**
 * Build the 40 normalized issues.
 * @returns {object[]}
 */
export function epic40Issues() {
  const issues = [];
  for (let i = 1; i <= 40; i += 1) {
    const done = i <= 15;
    const blocked = i > 30;
    issues.push({
      id: String(1000 + i),
      key: `MKT-${i}`,
      summary: i === 3 ? 'Review <script>alert(1)</script> copy' : `Campaign task ${i}`,
      status: done ? 'Done' : blocked ? 'In Review' : 'In Progress',
      statusCategory: done ? 'done' : 'indeterminate',
      priority: ['Highest', 'High', 'Medium', 'Low'][i % 4],
      assignee: i % 3 === 0 && !done && !blocked ? null : 'Dana',
      dueDate: null,
      labels: [],
      blockedByKeys: blocked ? [{ key: 'ENG-1', resolved: false }] : [],
      updated: '2026-11-30T00:00:00Z',
      url: `https://example.atlassian.net/browse/MKT-${i}`,
      discovery: { source: 'link', via: i === 1 ? 'Seed epic MKT-0' : 'Child of epic MKT-0', distance: 1 }
    });
  }
  return issues;
}
/**
 * Build the Confluence pages: one approved by Legal, none for Finance.
 * @returns {object[]}
 */
export function epic40Pages() {
  return [{
    id: '501',
    title: 'Campaign copy',
    labels: ['legal-approved'],
    text: 'Copy approved.',
    version: 3,
    lastEditor: 'Sam',
    changedAt: '2026-11-29T10:00:00Z',
    url: 'https://example.atlassian.net/wiki/spaces/MKT/pages/501',
    discovery: { source: 'link', via: 'Jira remote link on MKT-1', distance: 1 }
  }];
}
