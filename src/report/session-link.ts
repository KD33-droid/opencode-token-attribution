/**
 * Phase 3E Gate 0 (SA-02/SA-06) — derived session linkage projection.
 *
 * Linkage is DERIVED METADATA ONLY, never a token addend. It reads only
 * allowlisted, safe session ID fields from pinned OpenCode v2.4.1 sources:
 *
 *   - `session_created_parentID` : `data.sessionID` (child) + `data.parentID`
 *   - `idle_background`          : `sessionID` (parent) + `childSessionID`
 *                                  (experimental.idle probe-only hook)
 *   - `job_childSessionID`       : `sessionID` (parent) + `childSessionID`
 *                                  (durable JobSubagent record)
 *   - `fork_boundary`            : `data.sessionID` (forked child) +
 *                                  `data.parentID`, requiring a `boundary`
 *                                  marker (session.forked reference)
 *
 * It NEVER reads or returns `description`, `prompt`, `error`, titles, paths,
 * config, native payloads or tool content. IDs are SAFE_SCALAR gated and the
 * projection fails closed (returns null) on missing, malformed, unsafe,
 * self-referential or non-finite inputs. No parentCallID or parentAgentID is
 * invented; parentSessionID is taken only from a pinned parentID/sessionID.
 */
import { safeScalar } from "../privacy/scalars.ts";

export interface SessionLinkRecord {
  childSessionID: string;
  parentSessionID: string;
  basis: "session_created_parentID" | "idle_background" | "job_childSessionID" | "fork_boundary";
  confidence: "high" | "medium" | "low";
  at: number;
}

/** Confidence bands are fixed per linkage source, never inferred from content. */
const BASIS_CONFIDENCE: Record<SessionLinkRecord["basis"], SessionLinkRecord["confidence"]> = {
  session_created_parentID: "high",
  job_childSessionID: "high",
  idle_background: "medium",
  fork_boundary: "low",
};

function recordOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Event envelopes carry IDs under `data`; raw durable records carry them at
 * the top level. Unwrap `data` only when it is itself a plain object.
 */
function unwrapData(value: unknown): Record<string, unknown> | null {
  const outer = recordOf(value);
  if (outer === null) return null;
  const data = recordOf(outer.data);
  return data ?? outer;
}

/** SAFE_SCALAR-gated, non-empty session ID. Rejects every content sentinel. */
function safeID(value: unknown): string | null {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : null;
}

/**
 * Project a derived session link from a pinned event/durable shape.
 *
 * Returns null unless a valid child/parent ID pair can be read for the
 * requested basis and `at` is a finite, non-negative integer-like timestamp.
 */
export function projectSessionLink(
  input: unknown,
  basis: SessionLinkRecord["basis"],
  at: number,
): SessionLinkRecord | null {
  if (!Object.hasOwn(BASIS_CONFIDENCE, basis)) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0) return null;

  const source = unwrapData(input);
  if (source === null) return null;

  let childID: string | null = null;
  let parentID: string | null = null;

  if (basis === "session_created_parentID" || basis === "fork_boundary") {
    childID = safeID(source.sessionID);
    parentID = safeID(source.parentID);
    // A fork reference is only a link when the boundary marker is present.
    if (basis === "fork_boundary" && recordOf(source.boundary) === null) return null;
  } else if (basis === "job_childSessionID") {
    // Durable JobSubagent records may nest IDs under `info`.
    const info = recordOf(source.info);
    childID = safeID(source.childSessionID) ?? (info === null ? null : safeID(info.childSessionID));
    parentID = safeID(source.sessionID) ?? (info === null ? null : safeID(info.sessionID));
  } else {
    // idle_background: probe-only experimental.idle hook.
    const info = recordOf(source.info);
    childID = safeID(source.childSessionID) ?? (info === null ? null : safeID(info.childSessionID));
    parentID = safeID(source.sessionID);
  }

  // Missing, unsafe, or self-referential links fail closed.
  if (childID === null || parentID === null || childID === parentID) return null;

  return {
    childSessionID: childID,
    parentSessionID: parentID,
    basis,
    confidence: BASIS_CONFIDENCE[basis],
    at,
  };
}
