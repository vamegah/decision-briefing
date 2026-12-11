/**
 * Render a briefing as Confluence "storage format" (XHTML plus Confluence macros).
 *
 * The page layout, top to bottom:
 *   1. Title, overall status lozenge and the generated date
 *   2. Executive summary (one-sentence verdict and the top three decisions)
 *   3. Changed since last briefing
 *   4. GREEN / AMBER / RED sections (ranked, capped, overflow inside an "expand" macro)
 *   5. Possible matches, Sources (numbered) and Evidence limits
 *
 * SECURITY: text from Jira and Confluence is untrusted. Every piece of it goes through
 * escapeHtml, and links only allow http(s) URLs. The macro names and colours are fixed strings
 * written in this file, never taken from source data.
 *
 * LENGTH: the result is kept under MAX_PAGE_CHARS (see shrinkToFit).
 */
import { MAX_PAGE_CHARS } from '../config.js';
import { isAccountId } from './confluence-links.js';
/**
 * Escape characters that are special in HTML so source text cannot inject markup.
 * @param {string} [value] Raw text.
 * @returns {string} Escaped text.
 */
function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
/**
 * Return the URL only when it is a plain http(s) link, otherwise null (blocks `javascript:` links).
 * @param {string|null} url Raw URL.
 * @returns {string|null}
 */
function safeUrl(url) {
  return /^https?:\/\//i.test(String(url || '')) ? String(url) : null;
}
/** Longest item title written to the page. Longer text is cut with an ellipsis so one huge summary cannot fill the page. */
const TITLE_CHARS = 200;
/**
 * Cut text to TITLE_CHARS characters.
 * @param {string} [value] Raw text.
 * @returns {string}
 */
function clip(value = '') {
  const text = String(value);
  return text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS)}...` : text;
}
/** Lozenge colours for each status (Confluence status macro colour names). */
const LOZENGE_COLOUR = { GREEN: 'Green', AMBER: 'Yellow', RED: 'Red' };
/**
 * A Confluence status lozenge (the small coloured label).
 * @param {string} status "GREEN", "AMBER" or "RED".
 * @param {string} [text] Text shown in the lozenge; defaults to the status.
 * @returns {string} Storage-format macro.
 */
function lozenge(status, text = status) {
  const colour = LOZENGE_COLOUR[status] || 'Grey';
  return `<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${colour}</ac:parameter><ac:parameter ac:name="title">${escapeHtml(text)}</ac:parameter></ac:structured-macro>`;
}
/**
 * The Confluence macro that draws each section as a coloured panel. Confluence Cloud shows these
 * as its own coloured panels: "warning" is red, "note" is yellow, "tip" is green. (The generic
 * "panel" macro with bgColor/titleBGColor was used first, but the Cloud editor dropped those
 * colours on the published page, 2026-12-10.)
 */
const SECTION_MACRO = { RED: 'warning', AMBER: 'note', GREEN: 'tip' };
/** Heading text colour for each section (fixed values, never from source text). */
const HEADING_COLOUR = { RED: '#ae2e24', AMBER: '#a54800', GREEN: '#216e4e' };
/**
 * Wrap a section in its coloured Confluence panel.
 * @param {string} title Panel title (escaped here).
 * @param {"GREEN"|"AMBER"|"RED"} status Section status; picks the macro from SECTION_MACRO.
 * @param {string} body Already-escaped storage-format body.
 * @returns {string}
 */
function panel(title, status, body) {
  return `<ac:structured-macro ac:name="${SECTION_MACRO[status]}"><ac:parameter ac:name="title">${escapeHtml(title)}</ac:parameter><ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`;
}
/**
 * Wrap content in a collapsed "expand" macro (the "Show more" arrow).
 * @param {string} title Title shown on the arrow (escaped here).
 * @param {string} body Already-escaped storage-format body.
 * @returns {string}
 */
function expand(title, body) {
  return `<ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">${escapeHtml(title)}</ac:parameter><ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`;
}
/**
 * Render "[n]" for a citation number.
 * @param {number|null} n Citation number.
 * @returns {string}
 */
function mark(n) {
  return n ? `[${n}]` : '';
}
/**
 * The owner of an item. When only an account id is known (pages read through Confluence v2
 * carry no name), a Confluence user mention is written instead: Confluence shows the person's
 * current name, and the app never has to store or look up a name.
 * @param {{owner?: string, ownerAccountId?: string}} item
 * @returns {string} Storage-format HTML.
 */
function renderOwner(item) {
  const unnamed = !item.owner || item.owner === 'Not identified';
  if (unnamed && isAccountId(item.ownerAccountId)) {
    return `<ac:link><ri:user ri:account-id="${item.ownerAccountId}" /></ac:link>`;
  }
  return escapeHtml(item.owner || 'Not identified');
}
/**
 * The "Development" line of a Jira item (pull requests, builds, deployments from the Teamwork
 * Graph), with a link to the most useful artifact. Empty when there is none.
 * @param {{development?: string|null, developmentUrl?: string|null}} item Briefing item.
 * @returns {string}
 */
function renderDevelopment(item) {
  if (!item.development) return '';
  const link = safeUrl(item.developmentUrl);
  return `<em>Development:</em> ${escapeHtml(item.development)}${link ? ` (<a href="${escapeHtml(link)}">open</a>)` : ''}<br/>`;
}
/**
 * Render one fully shown item, starting with its status label.
 * @param {object} item Briefing item.
 * @param {"GREEN"|"AMBER"|"RED"} status The section the item is in.
 * @returns {string} A list item.
 */
function renderItem(item, status) {
  const link = safeUrl(item.url);
  const source = link ? `<a href="${escapeHtml(link)}">${escapeHtml(item.sourceType)} source</a>` : `${escapeHtml(item.sourceType)} (no link available)`;
  // Every item starts with its own status label, so it keeps its colour when copied elsewhere.
  return `<li>${lozenge(status)} <strong>${mark(item.citation)} ${escapeHtml(clip(item.title))}</strong><br/>${escapeHtml(item.risk || item.reason)}<br/><em>What changed:</em> ${escapeHtml(item.changed)}<br/>${renderDevelopment(item)}${item.flagged ? '<em>Warning:</em> this source contains text that looks like instructions to an AI. The app treated it as data and did not act on it.<br/>' : ''}<em>Owner:</em> ${renderOwner(item)}${item.dueDate ? ` | <em>Due:</em> ${escapeHtml(item.dueDate)}` : ''} | ${source}</li>`;
}
/**
 * Render one section: heading, count lozenge, the visible items and the compact overflow.
 * @param {string} heading Section heading text.
 * @param {"GREEN"|"AMBER"|"RED"} status Section status.
 * @param {string} colour Panel border colour.
 * @param {{total: number, items: object[], more: number, overflow: object[]}} section Section from the briefing.
 * @param {boolean} withOverflow False drops the overflow list (used when the page is too long).
 * @returns {string}
 */
function renderSection(heading, status, section, withOverflow) {
  const rows = section.items.length ? `<ul>${section.items.map((item) => renderItem(item, status)).join('')}</ul>` : '<p>No verified items found.</p>';
  let more = '';
  if (section.more) {
    const listed = withOverflow ? section.overflow : [];
    const list = listed.length ? `<ul>${listed.map((item) => `<li>${mark(item.citation)} ${escapeHtml(clip(item.title))} (${escapeHtml(clip(item.status))})</li>`).join('')}</ul>` : '';
    const note = section.more > listed.length ? `<p>${section.more - listed.length} more not listed.</p>` : '';
    more = expand(`Show ${section.more} more`, `${list}${note}`);
  }
  return `<h2><span style="color: ${HEADING_COLOUR[status]};">${escapeHtml(heading)}</span> ${lozenge(status, String(section.total))}</h2>${panel(heading, status, rows + more)}`;
}
/**
 * Render the agenda for the launch meeting: one numbered point per decision with what to ask,
 * the cited item and its owner. Empty when nothing needs a decision.
 * @param {{items: object[], more: number, changesToReview: number}|undefined} agenda From the briefing.
 * @returns {string}
 */
function renderAgenda(agenda) {
  if (!agenda) return '';
  const points = agenda.items.map((item) => `<li><strong>${escapeHtml(item.ask)}:</strong> ${escapeHtml(clip(item.topic))} ${mark(item.citation)} (owner: ${renderOwner(item)})</li>`);
  if (agenda.more) points.push(`<li>${agenda.more} more item(s) in the Red and Amber sections below.</li>`);
  if (agenda.changesToReview) points.push(`<li><strong>Review:</strong> ${agenda.changesToReview} change(s) since the last briefing (see "Changed since last briefing").</li>`);
  const body = points.length ? `<ol>${points.join('')}</ol>` : '<p>Nothing needs a decision: no Red or at-risk items were found.</p>';
  return `<h2>Agenda for the launch meeting</h2>${body}`;
}
/**
 * Render the "Changed since last briefing" section.
 * @param {object} changedSince The changedSince part of the briefing.
 * @returns {string}
 */
function renderChanged(changedSince) {
  const rows = changedSince.items.length
    ? `<ul>${changedSince.items.map((item) => {
      const compare = safeUrl(item.url);
      return `<li>${escapeHtml(item.text)} ${mark(item.citation)}${compare ? ` <a href="${escapeHtml(compare)}">Compare versions</a>` : ''}</li>`;
    }).join('')}</ul>`
    : '<p>No verified changes found.</p>';
  const more = changedSince.more ? `<p>${changedSince.more} more change(s) not listed.</p>` : '';
  const version = safeUrl(changedSince.baseline?.versionUrl);
  const baseline = version ? ` <a href="${escapeHtml(version)}">Open that briefing (version ${escapeHtml(String(changedSince.baseline.pageVersion))})</a>` : '';
  return `<h2>Changed since last briefing</h2><p>${escapeHtml(changedSince.summary)}${baseline}</p>${rows}${more}`;
}
/**
 * Build the whole page from the briefing.
 * @param {object} briefing Briefing from buildDecisionBriefing.
 * @param {{overflow: boolean, maxSources: number}} options What to include.
 * @returns {string} Storage-format HTML.
 */
function build(briefing, { overflow, maxSources }) {
  const { summary } = briefing;
  const decisions = summary.topDecisions.length
    ? `<ol>${summary.topDecisions.map((item) => `<li>${escapeHtml(clip(item.decision))} ${mark(item.citation)}: ${escapeHtml(clip(item.why))} (owner: ${escapeHtml(item.owner)})</li>`).join('')}</ol>`
    : '<p>No immediate decisions identified by the current rules.</p>';
  const sources = briefing.citations.slice(0, maxSources).map((citation) => {
    const link = safeUrl(citation.url);
    const name = link ? `<a href="${escapeHtml(link)}">${escapeHtml(clip(citation.title))}</a>` : escapeHtml(clip(citation.title));
    return `<li>${name} (${escapeHtml(citation.sourceType)}; found by: ${escapeHtml(citation.via)})</li>`;
  }).join('');
  const hiddenSources = briefing.citations.length - Math.min(briefing.citations.length, maxSources);
  const limits = [...briefing.evidenceLimitations];
  if (!overflow) limits.push('The page was shortened to fit the length limit: compact overflow lists were removed.');
  if (hiddenSources) limits.push(`The Sources list was shortened: ${hiddenSources} source(s) are not listed.`);
  // Goals the milestone contributes to, found through the Teamwork Graph. Shown under the summary.
  const goals = (briefing.goals || []).length
    ? `<h2>Linked goals</h2><ul>${briefing.goals.map((goal) => {
      const link = safeUrl(goal.url);
      const name = link ? `<a href="${escapeHtml(link)}">${escapeHtml(clip(goal.name))}</a>` : escapeHtml(clip(goal.name));
      return `<li>${name} ${mark(goal.citation)} <em>(found by: ${escapeHtml(goal.via)})</em></li>`;
    }).join('')}</ul>`
    : '';
  const matches = briefing.possibleMatches.length
    ? `<h2>Possible matches (not counted above)</h2><p>These were found by text search only. Check them before relying on them.</p><ul>${briefing.possibleMatches.map((match) => {
      const link = safeUrl(match.url);
      return `<li>${link ? `<a href="${escapeHtml(link)}">${escapeHtml(match.title)}</a>` : escapeHtml(match.title)} (${escapeHtml(match.key)})</li>`;
    }).join('')}</ul>`
    : '';
  return [
    `<h1>Decision Briefing: ${escapeHtml(briefing.milestone)}</h1>`,
    `<p>${lozenge(briefing.overall)} <strong>Generated:</strong> ${escapeHtml(briefing.generatedAt)}</p>`,
    `<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">Executive summary</ac:parameter><ac:rich-text-body><p><strong>${escapeHtml(summary.verdict)}</strong></p>${decisions}</ac:rich-text-body></ac:structured-macro>`,
    renderAgenda(briefing.agenda),
    goals,
    renderChanged(briefing.changedSince),
    renderSection('RED — DECISION NEEDED', 'RED', briefing.sections.red, overflow),
    renderSection('AMBER — WATCH', 'AMBER', briefing.sections.amber, overflow),
    renderSection('GREEN — READY', 'GREEN', briefing.sections.green, overflow),
    matches,
    `<h2>Sources</h2><ol>${sources}</ol>`,
    '<h2>Evidence limits</h2>',
    limits.length ? `<ul>${limits.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p>No additional evidence limitations were detected.</p>',
    '<p><em>Generated by Decision Briefing Agent. Statuses are evidence-based signals and do not replace formal approval processes.</em></p>'
  ].join('\n');
}
/**
 * Render a briefing as Confluence storage-format HTML, no longer than MAX_PAGE_CHARS.
 *
 * shrinkToFit: first try the full page. If it is too long, drop the compact overflow lists.
 * If it is still too long, cut the Sources list until it fits. Every cut is stated in the
 * "Evidence limits" section of the page.
 *
 * @param {object} briefing Briefing from buildDecisionBriefing.
 * @returns {string} HTML for the page body.
 */
export function renderBriefingHtml(briefing) {
  let html = build(briefing, { overflow: true, maxSources: Infinity });
  if (html.length <= MAX_PAGE_CHARS) return html;
  html = build(briefing, { overflow: false, maxSources: Infinity });
  if (html.length <= MAX_PAGE_CHARS) return html;
  // Remove sources in steps of 10% until the page fits (or only the first few remain).
  let keep = briefing.citations.length;
  while (html.length > MAX_PAGE_CHARS && keep > 3) {
    keep = Math.max(3, Math.floor(keep * 0.9));
    html = build(briefing, { overflow: false, maxSources: keep });
  }
  return html;
}
