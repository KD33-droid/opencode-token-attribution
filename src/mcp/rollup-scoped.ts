/**
 * Phase 3E Gate 0 (SA-05) — session-scoped MCP rollup.
 *
 * The Phase 3D `rollupMcp()` dedupes by bare `callID` and groups only by
 * server. A parent and a child session may legitimately reuse the same native
 * callID (callIDs are scoped to a session/assistant message, not globally),
 * so that helper can silently collapse two distinct calls into one bucket.
 *
 * This helper is the corrected, drop-in basis for subagent validation:
 *   - dedupe key is the pair (sessionID, callID), never the bare callID;
 *   - rows with `eligible: false` are excluded from BOTH call counts and
 *     token totals (nested Code Mode / ineligible calls do not contribute);
 *   - unresolved (`serverKey: null`) identities remain a first-class bucket;
 *   - output is deterministically sorted and carries the ordinal
 *     `minConfidence` across contributing rows.
 *
 * This is derived metadata only. It never invents a parentCallID,
 * parentAgentID or parentSessionID, and it is never a token addend: the
 * `allocated` values are pre-computed by the allocation engine and merely
 * aggregated here. No content (arguments, prompts, paths or errors) is read.
 */
import { isMcpIdentityClass, type McpIdentity, type McpRollup } from "../mcp/types.ts";

export interface ScopedRollupInput {
  sessionID: string;
  identity: McpIdentity;
  allocated: number;
  callID: string;
  eligible: boolean;
}

const CONFIDENCE_RANK = { none: 0, low: 1, medium: 2, high: 3 } as const;

interface Bucket {
  serverKey: string | null;
  sourceClass: McpRollup["sourceClass"];
  allocated: number;
  calls: number;
  minConfidence: McpRollup["minConfidence"];
}

/** Safe, non-empty string check; avoids content-bearing or malformed keys. */
function usableID(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Aggregate MCP allocations with per-session call deduplication.
 *
 * Only the four MCP source classes may contribute. The class filter runs
 * BEFORE the dedupe key is added, so a non-MCP row can never consume a
 * `(sessionID, callID)` slot. Rows are also ignored when the record is
 * malformed, when the pair was already seen, or when `eligible !== true`.
 * The first eligible MCP occurrence wins for a given pair (deterministic
 * under reordering of duplicates).
 */
export function rollupMcpScoped(inputs: readonly ScopedRollupInput[]): McpRollup[] {
  if (!Array.isArray(inputs)) return [];

  const seen = new Set<string>();
  const buckets = new Map<string, Bucket>();

  for (const input of inputs) {
    if (input === null || typeof input !== "object") continue;
    // Fail closed: ineligible rows contribute neither calls nor tokens.
    if (input.eligible !== true) continue;
    if (!usableID(input.sessionID) || !usableID(input.callID)) continue;

    const identity = input.identity;
    const identityObject =
      identity !== null && typeof identity === "object"
        ? (identity as unknown as Record<string, unknown>)
        : null;
    // F4A-P0-02: class filter precedes dedupe so non-MCP rows cannot burn a
    // dedupe slot. Fail closed on missing/malformed identity.
    if (identityObject === null || !isMcpIdentityClass(identityObject.sourceClass)) continue;
    const sourceClass = identityObject.sourceClass;

    const rawServerKey = identityObject.serverKey;
    const serverKey = typeof rawServerKey === "string" && rawServerKey.length > 0 ? rawServerKey : null;
    // Only `mcp_unresolved` may occupy the null-server bucket; a resolved MCP
    // class without a server is malformed and must be skipped (fail closed).
    if (serverKey === null && sourceClass !== "mcp_unresolved") continue;

    const dedupeKey = `${input.sessionID}\u0000${input.callID}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    // Group key is server-scoped only; session separation is enforced by the
    // dedupe key above, so two sessions may contribute to the same bucket.
    const groupKey = serverKey === null ? "\u0000unresolved" : `s\u0000${serverKey}`;
    let bucket = buckets.get(groupKey);
    if (bucket === undefined) {
      bucket = {
        serverKey,
        // Preserve the authoritative MCP class verbatim; never synthesize
        // the generic "unresolved" class.
        sourceClass,
        allocated: 0,
        calls: 0,
        minConfidence: "high",
      };
      buckets.set(groupKey, bucket);
    }

    const allocated = typeof input.allocated === "number" && Number.isFinite(input.allocated) ? input.allocated : 0;
    bucket.allocated += allocated;
    bucket.calls += 1;

    const rawConfidence = identityObject.confidence;
    const confidence =
      typeof rawConfidence === "string" && Object.hasOwn(CONFIDENCE_RANK, rawConfidence)
        ? (rawConfidence as McpRollup["minConfidence"])
        : "none";
    if (CONFIDENCE_RANK[confidence] < CONFIDENCE_RANK[bucket.minConfidence]) {
      bucket.minConfidence = confidence;
    }
  }

  const result: McpRollup[] = [];
  for (const bucket of buckets.values()) {
    // `unresolved` is a class predicate, not a server-key predicate. An
    // mcp_unresolved bucket is capped at "low": unresolved/high is impossible.
    const minConfidence =
      bucket.sourceClass === "mcp_unresolved" && CONFIDENCE_RANK[bucket.minConfidence] > CONFIDENCE_RANK.low
        ? "low"
        : bucket.minConfidence;
    result.push({
      serverKey: bucket.serverKey,
      sourceClass: bucket.sourceClass,
      allocated: bucket.allocated,
      calls: bucket.calls,
      minConfidence,
      unresolved: bucket.sourceClass === "mcp_unresolved",
    });
  }

  // Deterministic order: resolved servers ascending, unresolved bucket last.
  result.sort((left, right) => {
    if (left.serverKey === null) return right.serverKey === null ? 0 : 1;
    if (right.serverKey === null) return -1;
    return left.serverKey < right.serverKey ? -1 : left.serverKey > right.serverKey ? 1 : 0;
  });
  return result;
}
