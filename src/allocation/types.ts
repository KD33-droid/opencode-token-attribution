/**
 * Phase 3D-C allocation engine public contract.
 *
 * Every value crossing this boundary is an ID, an enum, a derived ordinal, a
 * finite integer or a reason code. No prompt, tool argument, serialized
 * argument string, result, error body or other content is represented.
 */

/** Content-free result of the structural byte proxy (plan §8–§9). */
export interface WeightMeasurement {
  bytes: number;
  ok: boolean;
  reason?: "arg_serialization_failed" | "name_invalid";
  nameBytes?: number;
  argBytes?: number;
}

/**
 * One deduplicated call submitted for step-level allocation.
 *
 * `eligible` is target membership for the step (plan §9); a nested Code Mode
 * call (`codemode:true`) is never a target (§14). `weight` is the integer
 * proxy measured once at `execute.before`, or absent when measurement failed.
 */
export interface AllocationCall {
  callID: string;
  ordinal: number;
  eligible: boolean;
  weight?: number;
  lifecycle?: string;
  codemode: boolean;
  mcpResolved?: boolean;
}

/** A producing step with its authoritative measured output bucket. */
export interface AllocationInput {
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  output: number;
  calls: readonly AllocationCall[];
}

/**
 * Per-call allocation row.
 *
 * `allocationClass` is a closed enum describing the class of this row's token
 * figure: `estimated` only for an eligible target with a usable `weight` (the
 * number is a derived estimate, never measured); `unavailable` for every other
 * row — ineligible calls, nested Code Mode calls
 * (`nested_codemode_not_model_emitted`) and eligible calls whose weight
 * measurement failed (`weight:null`, row reason `weight_unavailable`). An
 * unavailable row always has `allocated:0`; its nominal WIDTH share stays
 * unallocated and is never redistributed. `weight` is the weight actually used
 * (null when unavailable).
 */
export interface AllocationRow {
  callID: string;
  allocated: number;
  eligible: boolean;
  weight: number | null;
  allocationClass: "estimated" | "unavailable";
  reason?: string;
}

/**
 * Exact-conservation result. Every token number is `estimated`; the engine
 * never produces `measured` values and never invents tokens.
 */
export interface AllocationResult {
  stepKey: string;
  output: number;
  rows: AllocationRow[];
  allocated: number;
  unallocated: number;
  status: "final" | "incomplete" | "unavailable";
  method: "output_weight_largest_remainder_v1";
  reasons: string[];
}

/** Ledger-facing shape; the step key carries the `(sessionID, assistantMessageID)` key. */
export interface LedgerStepInput {
  stepKey: string;
  output: number;
  calls: readonly AllocationCall[];
}
