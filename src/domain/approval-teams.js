/**
 * Read the approval teams a user asked for in one request.
 *
 * The `approvalTeams` action input is free text from the agent, for example
 * "Legal, Finance, Security" or "brand review". Each team becomes a key ("brand-review") whose
 * labels are `<key>-approved`, `<key>-rejected` and `<key>-pending`. With no input the default
 * teams (Legal and Finance) are used. The teams replace the defaults, so a user who wants
 * Legal as well as Security names both.
 *
 * This file is pure logic. It makes no API calls.
 */

import { APPROVAL_TEAM_PATTERN, EXPECTED_APPROVERS, MAX_APPROVAL_TEAMS } from '../config.js';

/**
 * Turn the `approvalTeams` input into team keys.
 * @param {string|string[]|undefined} input Comma- or semicolon-separated team names, or a list.
 * @returns {string[]} Unique team keys in the order given; the defaults when the input is empty.
 * @throws {Error} When a name cannot be a label, or more than MAX_APPROVAL_TEAMS are given.
 */
export function readApprovalTeams(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,;\n]+/);
  const names = raw.map((name) => String(name).trim()).filter(Boolean);
  if (!names.length) return [...EXPECTED_APPROVERS];

  const keys = [];
  for (const name of names) {
    const key = name.toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
    if (key.length < 2 || key.length > 30 || !APPROVAL_TEAM_PATTERN.test(key)) {
      throw new Error(`"${name.slice(0, 40)}" is not a usable approval team name. Use letters, digits and spaces, for example "Security" or "Brand review".`);
    }
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length > MAX_APPROVAL_TEAMS) {
    throw new Error(`Ask for at most ${MAX_APPROVAL_TEAMS} approval teams in one request; ${keys.length} were given.`);
  }
  return keys;
}

/**
 * The display name of a team key.
 * @param {string} team For example "brand-review".
 * @returns {string} For example "Brand review".
 */
export function teamName(team) {
  const words = String(team).split('-');
  return [words[0].charAt(0).toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ');
}

/**
 * The teams as a readable list, for example "Legal and Finance" or "Legal, Finance and Security".
 * @param {string[]} teams Team keys.
 * @returns {string}
 */
export function teamList(teams) {
  const names = teams.map(teamName);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '';
}
