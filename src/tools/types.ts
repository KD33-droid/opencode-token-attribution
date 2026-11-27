/**
 * Phase 3D-A tool lifecycle correlator — public contract.
 *
 * Identity is the native triple `(sessionID, assistantMessageID, callID)`.
 * `assistantMessageID` is a finality/usage scope, never an attempt identifier:
 * retries add `attempt` metadata and are superseded by higher durable `seq`.
 * No synthetic IDs, timestamps, names or content are ever fabricated or
 * retained. No raw tool input, result or error content crosses this boundary.
 * Durable seq authority is per call; duplicate native call IDs inside one step
 * are resolved by the lowest `startedOrdinal` and disclosed as a conflict.
 */
import type { NormalizedEvent } from "../collect/types.ts";
import type { ToolFootprint } from "../estimation/footprint.ts";

export type ToolLifecycle =
  | "BEFORE_ONLY"
  | "RUNNING"
  | "COMPLETED_LIFECYCLE"
  | "FAILED_LIFECYCLE"
  | "UNKNOWN_TOOL_FAILED"
  | "MISSING_AFTER"
  | "INTERRUPTED";

/**
 * Lifecycle completion is not semantic success. A completed after-hook stays
 * `lifecycle_completed_unknown`; only explicit hook/durable failures or an
 * interruption produce a semantic failure label.
 */
export type SemanticOutcome =
  | "lifecycle_completed_unknown"
  | "hook_error"
  | "durable_failed"
  | "interrupted"
  | "unavailable";

export type ToolConfidence = "high" | "medium" | "low";

/** Content-free integer proxy measured at `execute.before` by the integration. */
export interface ToolWeight {
  bytes: number;
  ok: boolean;
  reason?: string;
  nameBytes?: number;
  argBytes?: number;
}

/** Projected `ctx.tool.hook("execute.before"|"execute.after")` payload. */
export interface ToolHookPayload {
  phase: "before" | "after";
  sessionID: string;
  assistantMessageID: string;
  callID: string;
  toolName: string | null;
  agent?: string;
  codemode: boolean;
  status?: "completed" | "error";
  namespaceRaw?: string;
  weight?: ToolWeight;
  ordinal: number;
  created?: number;
}

/**
 * One accepted tool-call observation set. `key` is opaque and derived from
 * native IDs only. `evidence`/`reason` contain closed reason codes, never raw
 * input, result, error, prompt or payload content. Age removal applies only to
 * open, non-finalized calls and is reported as `MISSING_AFTER` with an
 * `EXPIRED:` reason (`ToolCorrelatorSnapshot.expired`). Capacity eviction is a
 * separate, explicit bounded-state event: the record is removed from live
 * state, keeps its terminal lifecycle/semantic outcome, is marked
 * `evicted:true`, and carries an `;EVICTED:call_cap_eviction` reason suffix
 * (counted by `ToolCorrelatorSnapshot.evicted`).
 */
export interface ToolCallRecord {
  key: string;
  sessionID: string;
  assistantMessageID: string;
  callID: string;
  toolName: string | null;
  agent?: string;
  codemode: boolean;
  /**
   * True only when a structurally valid hook payload supplied boolean
   * `codemode`. Durable-first calls default to false, so a nested call whose
   * hook is dropped cannot stay allocation-eligible by defaulting to
   * `codemode:false` (`eligible = codemodeConfirmed ? !codemode : false`).
   */
  codemodeConfirmed: boolean;
  lifecycle: ToolLifecycle;
  semanticOutcome: SemanticOutcome;
  startedOrdinal: number;
  endedOrdinal?: number;
  durable?: { aggregateID: string; seq: number; version: number };
  attempt?: number;
  evidence: string[];
  confidence: ToolConfidence;
  reason?: string;
  corrections: number;
  weight?: ToolWeight;
  namespaceRaw?: string;
  registeredID?: string;
  /** Additive token-footprint estimate; never an input to output allocation. */
  footprint?: ToolFootprint;
  /**
   * True only for an explicit bounded-capacity eviction. Terminal lifecycle
   * and semantic outcome are preserved; this is not an age expiry.
   */
  evicted?: boolean;
}

/** Live counts plus cumulative correction/conflict/expiry/eviction counters. */
export interface ToolCorrelatorSnapshot {
  calls: number;
  completed: number;
  failed: number;
  beforeOnly: number;
  corrections: number;
  conflicts: number;
  /** Cumulative age-only removals of open, non-finalized calls. */
  expired: number;
  /** Cumulative explicit bounded-capacity evictions (lifecycle preserved). */
  evicted: number;
}

export interface ToolCorrelatorOptions {
  /** Bounded live call records; default 4096. */
  maxCalls?: number;
  /** Age cap computed from projected `created` values only; default 3600000. */
  maxAgeMs?: number;
}

export interface ToolCorrelator {
  /** Merge one projected hook payload; returns records changed by it. */
  ingestHook(payload: ToolHookPayload): ToolCallRecord[];
  /** Merge one allowlisted collector event; returns records changed by it. */
  ingestEvent(event: NormalizedEvent): ToolCallRecord[];
  /** Idempotent cleanup flush: open calls become MISSING_AFTER/INTERRUPTED. */
  finalize(): ToolCallRecord[];
  /** Read-only view of all retained call records, including terminal ones. */
  listCalls(): ToolCallRecord[];
  snapshot(): ToolCorrelatorSnapshot;
}
