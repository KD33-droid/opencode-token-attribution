/**
 * Session-aware live source selection.
 *
 * The correlator writes JSONL relative to its own process cwd; a TUI plugin
 * may have a different cwd. Choosing the first non-empty candidate can read
 * stale logs from another session or directory. Select the candidate that
 * actually contains records for the invoking session instead.
 */
export interface LiveSourceCandidate {
  readonly attributionPath: string;
  readonly ledgerPath: string;
  readonly attributionRecords: readonly unknown[];
  readonly ledgerRecords: readonly unknown[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sessionCount(records: readonly unknown[], sessionID: string): number {
  let count = 0;
  for (const raw of records) {
    if (isRecord(raw) && raw.sessionID === sessionID) count += 1;
  }
  return count;
}

/**
 * Return the first candidate containing records for `sessionID`, or
 * `undefined` when no candidate contains that session. Caller order encodes
 * precedence, so explicit env/option paths win over cwd/home defaults.
 */
export function selectLiveSource(
  candidates: readonly LiveSourceCandidate[],
  sessionID: string,
): LiveSourceCandidate | undefined {
  for (const candidate of candidates) {
    const score = sessionCount(candidate.attributionRecords, sessionID)
      + sessionCount(candidate.ledgerRecords, sessionID);
    // Caller order encodes precedence (explicit env/option paths first), so
    // the first candidate that actually contains the session wins.
    if (score > 0) return candidate;
  }
  return undefined;
}
