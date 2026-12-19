/**
 * Milestone 6 — pure, defensive JSONL snapshot selection.
 *
 * Extracted from `scripts/report.ts` without changing its behavior. The CLI
 * and the `/ta-stats` command share this single selection rule: among all
 * well-formed JSON object records that look like an attribution snapshot, the
 * last one in file order wins. Malformed lines and non-object records are
 * ignored. No clock, file, network or environment access happens here.
 */
export type SnapshotLike = Record<string, unknown> & {
  schemaVersion?: unknown;
  status?: unknown;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** True when a snapshot has displayable attribution for one session. */
function snapshotHasSessionData(record: SnapshotLike, sessionID: string): boolean {
  return arrayOf(record.measuredSteps).some((raw) =>
    isObject(raw) && raw.sessionID === sessionID);
}

/** True when a session-bearing snapshot also carries estimated tool/MCP rows. */
function snapshotHasEstimatedRows(record: SnapshotLike): boolean {
  const hasEstimatedTool = arrayOf(record.measuredSteps).some((step) =>
    isObject(step) && arrayOf(step.toolCalls).some((raw) => {
      if (!isObject(raw)) return false;
      const allocation = isObject(raw.allocation) ? raw.allocation : undefined;
      const row = allocation !== undefined && isObject(allocation.row) ? allocation.row : undefined;
      const footprint = isObject(raw.footprint) ? raw.footprint : undefined;
      const footprintEstimated = footprint?.classification === "estimated"
        && typeof footprint.combinedTokens === "number"
        && Number.isFinite(footprint.combinedTokens);
      return footprintEstimated
        || allocation?.classification === "estimated"
        || row?.allocationClass === "estimated";
    }));
  if (hasEstimatedTool) return true;
  return arrayOf(record.mcpRollups).some((raw) =>
    isObject(raw) && typeof raw.allocated === "number" && Number.isFinite(raw.allocated));
}

/** True if the text contains at least one parseable JSON object record. */
export function sawJsonRecord(text: string): boolean {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return true;
    } catch {
      // Ignore malformed marker lines.
    }
  }
  return false;
}

/** Last valid snapshot record in file order, or `undefined` if there is none. */
export function selectLatestSnapshot(text: string): SnapshotLike | undefined {
  let selected: SnapshotLike | undefined;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue; // ignore malformed marker lines
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const record = parsed as SnapshotLike;
    const isSnapshot = record.kind === "attribution_snapshot"
      || (typeof record.schemaVersion === "number" && typeof record.status === "string");
    if (isSnapshot) selected = record; // last valid snapshot wins
  }
  return selected;
}

/**
 * Session-scoped sibling of `selectLatestSnapshot`. Prefer the latest FINAL
 * snapshot with estimated attribution for `sessionID`, then any estimated
 * snapshot, then any snapshot mentioning the session, then the existing global
 * last-wins result.
 * No data is merged or synthesized; the no-argument selector is unchanged so
 * the CLI report keeps its established contract.
 */
export function selectLatestSnapshotForSession(
  text: string,
  sessionID: string,
): SnapshotLike | undefined {
  let lastFinalWithEstimatedRows: SnapshotLike | undefined;
  let lastWithEstimatedRows: SnapshotLike | undefined;
  let lastWithSession: SnapshotLike | undefined;
  let lastGlobal: SnapshotLike | undefined;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const record = parsed as SnapshotLike;
    const isSnapshot = record.kind === "attribution_snapshot"
      || (typeof record.schemaVersion === "number" && typeof record.status === "string");
    if (!isSnapshot) continue;
    lastGlobal = record;
    if (!snapshotHasSessionData(record, sessionID)) continue;
    lastWithSession = record;
    if (snapshotHasEstimatedRows(record)) {
      lastWithEstimatedRows = record;
      if (record.status === "final") lastFinalWithEstimatedRows = record;
    }
  }
  return lastFinalWithEstimatedRows ?? lastWithEstimatedRows ?? lastWithSession ?? lastGlobal;
}
