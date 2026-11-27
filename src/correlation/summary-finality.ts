/**
 * Phase 4C F4C-04: pure consumers of the bounded correlation summary.
 *
 * No timestamps, no wall clock, no I/O and no content from prompt text, tool
 * payloads, error bodies or paths. Both functions are safe on `undefined`
 * summaries (older producers / forward-compatible v2 fixtures).
 */
import type { CorrelationSummary, CorrelationSummarySession } from "./types.ts";

export type CorrelationFinalityCode =
  | "correlation_degraded"
  | "allocation_incomplete"
  | "collection_error";

export interface CorrelationFinalityReason {
  code: CorrelationFinalityCode;
  sessions: string[];
  /** Closed detail code only; never raw content. */
  detail?: string;
}

/** Minimal call shape needed by the confidence floor; extra fields are untouched. */
export interface CorrelatorCallLike {
  sessionID: string;
  stepKey: string;
  promptConfidence?: "high" | "medium" | "low";
  promptBasis?: string;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function compareReasons(a: CorrelationFinalityReason, b: CorrelationFinalityReason): number {
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  const left = a.sessions.join("\u0000");
  const right = b.sessions.join("\u0000");
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Derives hard finality reasons from degradation signals.
 *
 * - Only sessions present in `attributionSessions` can produce a reason;
 *   all other summarized sessions remain diagnostics only.
 * - `gapSignals` and `expiryBasisCounts` never produce a reason on their own;
 *   `stop_flush` without a bound step is therefore benign.
 * - One reason per code; sessions deduped/sorted; codes sorted. A closed
 *   `detail` is preserved for `correlation_degraded` (conflict wins over
 *   out-of-order when both are present).
 */
export function correlationFinalityReasons(
  summary: CorrelationSummary | undefined,
  attributionSessions: readonly string[],
): CorrelationFinalityReason[] {
  if (!summary) return [];
  const attributed = new Set(attributionSessions);
  const degraded: string[] = [];
  const conflicted: string[] = [];
  const outOfOrder: string[] = [];
  const incomplete: string[] = [];

  const sessions = [...summary.sessions].sort((a, b) =>
    a.sessionID < b.sessionID ? -1 : a.sessionID > b.sessionID ? 1 : 0);
  for (const session of sessions) {
    if (!attributed.has(session.sessionID)) continue;
    const hasConflict = session.conflictSignals > 0;
    const hasOutOfOrder = session.outOfOrderSignals > 0;
    if (hasConflict) conflicted.push(session.sessionID);
    if (hasOutOfOrder) outOfOrder.push(session.sessionID);
    if (session.degraded || hasConflict || hasOutOfOrder) degraded.push(session.sessionID);
    if (session.expiredWithStep > 0 || session.cancelledWithStep > 0 || session.correctionsWithStep > 0) {
      incomplete.push(session.sessionID);
    }
  }

  const reasons: CorrelationFinalityReason[] = [];
  // F-02: bounded-summary trimming must not erase a hard degradation signal.
  // `sessionsTruncated` and per-session `saturated` use an empty-session
  // backstop because the dropped/saturated identity is intentionally not
  // retained; they still force non-final.
  if (summary.sessionsTruncated || sessions.some((session) => session.saturated)) {
    reasons.push({ code: "allocation_incomplete", sessions: [] });
  }
  if (degraded.length > 0) {
    const reason: CorrelationFinalityReason = {
      code: "correlation_degraded",
      sessions: sortedUnique(degraded),
    };
    if (conflicted.length > 0) reason.detail = "collector_conflict";
    else if (outOfOrder.length > 0) reason.detail = "collector_out_of_order";
    reasons.push(reason);
  }
  if (incomplete.length > 0) {
    reasons.push({ code: "allocation_incomplete", sessions: sortedUnique(incomplete) });
  }
  return reasons.sort(compareReasons);
}

/** Returns the summarized entry for a session, if one exists. */
function summarizedSession(
  bySession: ReadonlyMap<string, CorrelationSummarySession>,
  sessionID: string,
): CorrelationSummarySession | undefined {
  return bySession.get(sessionID);
}

/**
 * Applies the conservative confidence floor in place.
 *
 * Only `promptConfidence` (high|medium -> low) and `promptBasis` are written.
 * promptKey, tokens, allocation rows and conservation are never touched, and
 * an existing low confidence is never changed or upgraded.
 */
export function applyCorrelationConfidenceFloor(
  calls: readonly CorrelatorCallLike[],
  summary: CorrelationSummary | undefined,
): void {
  if (!summary) return;
  const bySession = new Map(summary.sessions.map((session) => [session.sessionID, session]));
  // Conservative floor: when the summary itself is truncated, every
  // attributed call may have lost its summary entry.
  for (const call of calls) {
    const session = summarizedSession(bySession, call.sessionID);
    if (!session) {
      if (!summary.sessionsTruncated) continue;
    } else if (session.truncated !== true && session.saturated !== true
      && !session.affectedStepKeys.includes(call.stepKey)) {
      continue;
    }
    if (call.promptConfidence !== "high" && call.promptConfidence !== "medium") continue;
    call.promptConfidence = "low";
    call.promptBasis = "correlation_degraded";
  }
}
