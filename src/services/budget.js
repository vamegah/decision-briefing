/**
 * A time budget for one briefing run.
 *
 * A Rovo action must answer within Forge's 55-second limit. Instead of fixed caps on how many
 * issues get their remote links or changelogs read, the evidence readers keep going until the
 * budget is used, then stop and say how much they read. The budget only covers evidence
 * gathering; the rest of the 55 seconds is left for building and publishing the page.
 *
 * The reads that are cheap and always needed (the seed, its children, one search page) do not
 * check the budget before their first call, so a briefing always has its core evidence.
 */

import { EVIDENCE_TIME_BUDGET_MS } from '../config.js';

/**
 * Start a budget.
 * @param {number} [ms] Milliseconds available. Defaults to EVIDENCE_TIME_BUDGET_MS.
 * @param {() => number} [clock] Returns the current time in ms. Tests pass a fake clock.
 * @returns {{seconds: number, left: () => number, expired: () => boolean}}
 */
export function createBudget(ms = EVIDENCE_TIME_BUDGET_MS, clock = Date.now) {
  const deadline = clock() + ms;
  return Object.freeze({
    /** The budget in whole seconds, for messages. */
    seconds: Math.round(ms / 1000),
    /** Milliseconds left (never negative). */
    left: () => Math.max(0, deadline - clock()),
    /** True once the budget is used. */
    expired: () => clock() >= deadline
  });
}

/** A budget that never runs out, used when a caller passes none (tests and small lookups). */
export const UNLIMITED = Object.freeze({ seconds: Infinity, left: () => Infinity, expired: () => false });
