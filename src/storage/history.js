import { kvs } from '@forge/kvs';

function historyKey(milestone) {
  const normalized = String(milestone).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
  return `briefing:${normalized || 'unknown'}`;
}

export async function getPreviousBriefing(milestone) {
  return (await kvs.get(historyKey(milestone))) || null;
}

export async function saveBriefing(milestone, briefing, issues = []) {
  await kvs.set(historyKey(milestone), {
    milestone,
    generatedAt: briefing.generatedAt,
    overall: briefing.overall,
    counts: briefing.counts,
    pageUrl: briefing.pageUrl || null,
    issueSnapshot: issues.map((issue) => ({ key: issue.key, summary: issue.summary, status: issue.status, priority: issue.priority, assignee: issue.assignee, dueDate: issue.dueDate, updated: issue.updated }))
  });
}
