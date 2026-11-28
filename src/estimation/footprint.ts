/**
 * Dependency-free token-footprint estimation for tool arguments and results.
 *
 * No model-specific tokenizer is locally verifiable for this project, so the
 * estimator uses the existing bounded structural byte proxy and a documented
 * bytes-to-tokens heuristic. All figures are estimates, never measured usage.
 */
import { measureWeight } from "../allocation/index.ts";

export const FOOTPRINT_METHOD = "fallback_bytes_over_4_v1";
export const BYTES_PER_TOKEN = 4;

/**
 * Correlation key for transient footprint parts. A bare callID is not unique
 * across sessions in this runtime; (sessionID, callID) matches the
 * cross-channel reconciliation group and avoids cross-session estimate bleed.
 */
export function footprintKey(sessionID: string | null | undefined, callID: string): string {
  return `${sessionID ?? ""}\u0000${callID}`;
}

export type FootprintReason =
  | "argument_missing"
  | "result_missing"
  | "argument_serialization_failed"
  | "result_serialization_failed";

export interface FootprintPart {
  readonly estimatedTokens: number;
  readonly structuralBytes: number;
  readonly ok: true;
}

export interface FootprintMissing {
  readonly ok: false;
  readonly reason: FootprintReason;
}

export type FootprintEstimate = FootprintPart | FootprintMissing;

export interface ToolFootprint {
  readonly method: typeof FOOTPRINT_METHOD;
  readonly classification: "estimated" | "unavailable";
  readonly arg?: FootprintEstimate;
  readonly result?: FootprintEstimate;
  readonly combinedTokens?: number;
  readonly reason?: FootprintReason;
}

function isPart(value: FootprintEstimate | undefined): value is FootprintPart {
  return value !== undefined && value.ok === true;
}

/**
 * Single validation gate for persisted footprint fields, shared by the live
 * snapshot reader and the CLI formatter. A missing method or a non-finite
 * combined token count means the value is not displayable; it is never
 * converted into zero.
 */
export function isValidFootprint(value: unknown): value is ToolFootprint {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.classification !== "estimated" && record.classification !== "unavailable") return false;
  if (typeof record.method !== "string" || record.method.length === 0) return false;
  if (record.classification === "estimated"
    && (typeof record.combinedTokens !== "number" || !Number.isFinite(record.combinedTokens))) return false;
  return true;
}

/** Estimate a transient payload. Raw content is never retained. */
export function estimateFootprintPart(
  toolName: string | null,
  value: unknown,
  missing: FootprintReason,
  failed: FootprintReason,
): FootprintEstimate {
  if (value === undefined || value === null) return { ok: false, reason: missing };
  const weight = measureWeight(toolName, value);
  if (!weight.ok) return { ok: false, reason: failed };
  return {
    ok: true,
    estimatedTokens: Math.ceil(weight.bytes / BYTES_PER_TOKEN),
    structuralBytes: weight.bytes,
  };
}

/** Build an additive footprint record from separately estimated parts. */
export function buildToolFootprint(
  arg: FootprintEstimate | undefined,
  result: FootprintEstimate | undefined,
): ToolFootprint {
  const combined = (isPart(arg) ? arg.estimatedTokens : 0)
    + (isPart(result) ? result.estimatedTokens : 0);
  const complete = (arg === undefined || isPart(arg)) && (result === undefined || isPart(result));
  const reason = arg !== undefined && !isPart(arg) ? arg.reason
    : result !== undefined && !isPart(result) ? result.reason
      : undefined;
  return {
    method: FOOTPRINT_METHOD,
    classification: complete ? "estimated" : "unavailable",
    ...(arg !== undefined ? { arg } : {}),
    ...(result !== undefined ? { result } : {}),
    ...(complete ? { combinedTokens: combined } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}
