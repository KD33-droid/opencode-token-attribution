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
