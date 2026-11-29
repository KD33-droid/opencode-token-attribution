/**
 * Phase 3D-C allocation engine: nominal-weight largest remainder with exact
 * conservation (plan §9–§11).
 *
 * Only a producing step's measured `output` bucket is allocated. All per-call
 * numbers here are `estimated`; unavailable weights keep a nominal WIDTH share
 * that stays unallocated. No residual is rounded away or redistributed.
 */
import { WIDTH } from "./serializer.ts";
import type {
  AllocationCall,
  AllocationInput,
  AllocationResult,
  AllocationRow,
  LedgerStepInput,
} from "./types.ts";

const METHOD = "output_weight_largest_remainder_v1" as const;

interface Entry {
  callID: string;
  ordinal: number;
  /** True for the deduplicated eligible targets in this step. */
  eligible: boolean;
  /** Usable real weight, or null when measurement failed / was invalid. */
  weight: number | null;
  /** Denominator contribution: real weight or nominal WIDTH. */
  w: number;
  floor: number;
  frac: number;
  allocated: number;
  reason?: string;
}

function isValidWeight(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One observed occurrence of a callID, pending canonical selection. */
interface Occurrence {
  call: AllocationCall;
  ordinal: number;
}

/**
 * Total order over duplicate occurrences of the same callID. Primary key is
 * the lowest ordinal (input order is never an authority, plan §6/MT-05). The
 * remaining content-free keys are deterministic tie-breaks for the degenerate
 * case of two duplicates carrying the same ordinal; they read only enum/int
 * metadata and can never depend on arrival order or retain content.
 */
function compareOccurrence(a: Occurrence, b: Occurrence): number {
  if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
  const aEligible = a.call.eligible === true ? 1 : 0;
  const bEligible = b.call.eligible === true ? 1 : 0;
  if (aEligible !== bEligible) return bEligible - aEligible; // prefer eligible
  const aCodemode = a.call.codemode === true ? 1 : 0;
  const bCodemode = b.call.codemode === true ? 1 : 0;
  if (aCodemode !== bCodemode) return aCodemode - bCodemode; // prefer non-nested
  const aWeight = isValidWeight(a.call.weight) ? a.call.weight : -1;
  const bWeight = isValidWeight(b.call.weight) ? b.call.weight : -1;
  if (aWeight !== bWeight) return aWeight - bWeight; // prefer smaller usable weight
  return 0;
}

/**
 * Allocate one producing step's output. The result is a pure function of the
 * input: call order never changes any allocation or row ordering.
 */
export function allocateStepOutput(input: AllocationInput): AllocationResult {
  const stepKey = typeof input?.stepKey === "string" ? input.stepKey : "";
  const output = input?.output as number;
  const reasons: string[] = [];
  const reason = (code: string): void => {
    if (!reasons.includes(code)) reasons.push(code);
  };

  const entries: Entry[] = [];
  const buildRows = (): AllocationRow[] =>
    entries
      .slice()
      .sort((a, b) => compareStrings(a.callID, b.callID))
      .map((entry) => {
        const row: AllocationRow = {
          callID: entry.callID,
          allocated: entry.allocated,
          eligible: entry.eligible,
          weight: entry.weight,
          allocationClass: entry.eligible && entry.weight !== null ? "estimated" : "unavailable",
        };
        if (entry.reason !== undefined) row.reason = entry.reason;
        return row;
      });

  const finish = (
    status: "final" | "incomplete" | "unavailable",
    allocated: number,
    unallocated: number,
  ): AllocationResult => ({
    stepKey,
    output,
    rows: buildRows(),
    allocated,
    unallocated,
    status,
    method: METHOD,
    // Reason codes are a closed set; emit them in a canonical order so shuffle
    // or interleaved delivery never changes the serialized result.
    reasons: [...reasons].sort(compareStrings),
  });

  let identityValid = true;
  if (
    typeof input?.sessionID !== "string" ||
    typeof input?.assistantMessageID !== "string"
  ) {
    identityValid = false;
    reason("invalid_step_identity");
  }

  let missingCallID = false;
  const byID = new Map<string, Occurrence>();
  const calls: readonly AllocationCall[] = Array.isArray(input?.calls) ? input.calls : [];

  // 2. Group by callID. The canonical occurrence is the one with the lowest
  //    ordinal, never the one that happened to arrive first (plan §6/MT-05).
  //    The closed reason `duplicate_call_id_deduped` is emitted once per step
  //    whenever a collision is collapsed. Rows are emitted for ineligible
  //    calls too, so their exclusion is explicit (never silent).
  for (const call of calls) {
    const callID = call?.callID;
    if (typeof callID !== "string" || callID.length === 0) {
      missingCallID = true;
      reason("missing_call_id");
      continue;
    }
    const ordinal =
      typeof call?.ordinal === "number" && Number.isFinite(call.ordinal)
        ? call.ordinal
        : Number.MAX_SAFE_INTEGER;
    const occurrence: Occurrence = { call, ordinal };
    const existing = byID.get(callID);
    if (existing === undefined) {
      byID.set(callID, occurrence);
      continue;
    }
    reason("duplicate_call_id_deduped");
    if (compareOccurrence(occurrence, existing) < 0) byID.set(callID, occurrence);
  }

  // Build one entry per canonical occurrence. The math below is unchanged:
  // only eligibility/weight/ordinal feed the denominator and ranking.
  for (const { call, ordinal } of byID.values()) {
    const weight = isValidWeight(call.weight) ? call.weight : null;

    let eligible = call.eligible === true;
    let callReason: string | undefined;
    if (call.codemode === true && call.mcpResolved !== true) {
      // Nested Code Mode calls are script-generated, not model-emitted (§14).
      eligible = false;
      callReason = "nested_codemode_not_model_emitted";
      reason(callReason);
    } else if (!eligible) {
      callReason = "ineligible_call";
      reason(callReason);
    } else if (weight === null) {
      callReason = "weight_unavailable";
      reason(callReason);
    }

    entries.push({
      callID: call.callID,
      ordinal,
      eligible,
      weight,
      w: weight ?? WIDTH,
      floor: 0,
      frac: 0,
      allocated: 0,
      reason: callReason,
    });
  }

  // Output must be a non-negative safe integer (plan §9). Invalid output has
  // no valid scope: nothing is allocated or reported as unallocated, but the
  // submitted calls are still visible in the rows.
  if (!Number.isSafeInteger(output) || output < 0) {
    reason("invalid_step_output");
    return finish("unavailable", 0, 0);
  }

  // Zero output short-circuits: exact conservation, nothing to distribute.
  if (output === 0) {
    reason("zero_step_output");
    return finish("final", 0, 0);
  }

  const targets = entries.filter((entry) => entry.eligible);
  if (targets.length === 0) {
    reason("no_eligible_calls");
    return finish("incomplete", 0, output);
  }

  const available = targets.filter((entry) => entry.weight !== null);
  if (available.length === 0) {
    reason("all_weights_unavailable");
    return finish("unavailable", 0, output);
  }

  let denominator = 0;
  let eligibleWeight = 0;
  for (const entry of targets) denominator += entry.w;
  for (const entry of available) eligibleWeight += entry.weight as number;

  // Integer-safe arithmetic requires O * W to stay a safe integer.
  if (!Number.isSafeInteger(output * denominator) || output * denominator > Number.MAX_SAFE_INTEGER) {
    reason("allocation_overflow");
    return finish("unavailable", 0, output);
  }

  let floorSum = 0;
  for (const entry of available) {
    const raw = (output * (entry.weight as number)) / denominator;
    const floored = Math.floor(raw);
    entry.floor = floored;
    entry.frac = raw - floored;
    entry.allocated = floored;
    floorSum += floored;
  }
  for (const entry of targets) {
    if (entry.weight === null) {
      entry.floor = 0;
      entry.frac = 0;
      entry.allocated = 0;
    }
  }

  const share = Math.floor((output * eligibleWeight) / denominator);
  const remainder = share - floorSum;
  if (
    !Number.isSafeInteger(remainder) ||
    remainder < 0 ||
    remainder > available.length
  ) {
    // Honest anomaly: keep the computed floors and expose the residual.
    reason("remainder_anomaly");
    return finish("incomplete", floorSum, output - floorSum);
  }

  // Total order: fractional part descending, callID ascending, ordinal
  // ascending. Never timestamps or map iteration order (plan §10).
  const ranked = available.slice().sort((a, b) => {
    if (a.frac !== b.frac) return b.frac - a.frac;
    const byID = compareStrings(a.callID, b.callID);
    if (byID !== 0) return byID;
    return a.ordinal - b.ordinal;
  });
  for (let index = 0; index < remainder; index += 1) ranked[index].allocated += 1;

  let allocated = 0;
  for (const entry of entries) allocated += entry.allocated;
  const unallocated = output - allocated;

  if (
    allocated + unallocated !== output ||
    allocated < 0 ||
    unallocated < 0 ||
    !Number.isSafeInteger(allocated) ||
    !Number.isSafeInteger(unallocated)
  ) {
    reason("conservation_failed");
    return finish("incomplete", allocated, unallocated);
  }

  const status = missingCallID || !identityValid ? "incomplete" : "final";
  return finish(status, allocated, unallocated);
}

/**
 * Ledger-facing adapter. The step key is the canonical
 * `${sessionID}:${assistantMessageID}` scope; splitting on the first colon
 * recovers both IDs without inventing identity (plan §3.2, §5).
 */
export function allocateLedgerSteps(steps: readonly LedgerStepInput[]): AllocationResult[] {
  const list: readonly LedgerStepInput[] = Array.isArray(steps) ? steps : [];
  return list.map((step) => {
    const stepKey = typeof step?.stepKey === "string" ? step.stepKey : "";
    const separator = stepKey.indexOf(":");
    const sessionID = separator > 0 ? stepKey.slice(0, separator) : stepKey;
    const assistantMessageID = separator >= 0 ? stepKey.slice(separator + 1) : stepKey;
    return allocateStepOutput({
      stepKey,
      sessionID,
      assistantMessageID,
      output: step?.output as number,
      calls: Array.isArray(step?.calls) ? step.calls : [],
    });
  });
}
