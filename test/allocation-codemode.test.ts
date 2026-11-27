/**
 * Phase 3E Gate 0 — Code Mode allocation-classification tests (CM-03/CM-04).
 *
 * Preserves the Phase 3D methodology: the outer `execute` (codemode:false) is
 * the sole allocation target; nested calls (codemode:true) are recorded with
 * identity/weight but allocated 0, excluded from every denominator and rollup,
 * and labeled `unavailable`. No pricing, tokenizer or content retention is
 * introduced: only IDs, enum/int metadata, reason codes and derived estimates
 * are inspected.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateStepOutput,
  WIDTH,
  type AllocationCall,
  type AllocationInput,
  type AllocationResult,
} from "../src/allocation/index.ts";

/** Closed set of every reason code the engine can emit. */
const CLOSED_REASONS = new Set([
  "invalid_step_identity",
  "missing_call_id",
  "duplicate_call_id_deduped",
  "invalid_step_output",
  "zero_step_output",
  "no_eligible_calls",
  "all_weights_unavailable",
  "allocation_overflow",
  "remainder_anomaly",
  "conservation_failed",
  "nested_codemode_not_model_emitted",
  "ineligible_call",
  "weight_unavailable",
]);

const SENTINEL = "NEVER_REVEAL_code_mode_script_body";

function call(
  callID: string,
  weight: number | undefined,
  ordinal: number,
  extra: Partial<AllocationCall> = {},
): AllocationCall {
  return { callID, ordinal, eligible: true, codemode: false, weight, ...extra };
}

function nested(callID: string, ordinal: number, extra: Partial<AllocationCall> = {}): AllocationCall {
  return { callID, ordinal, eligible: true, codemode: true, ...extra };
}

function step(output: number, calls: AllocationCall[]): AllocationInput {
  return { stepKey: "sesC:msgC", sessionID: "sesC", assistantMessageID: "msgC", output, calls };
}

function row(result: AllocationResult, callID: string) {
  const found = result.rows.find((candidate) => candidate.callID === callID);
  assert.ok(found, `missing row ${callID}`);
  return found;
}

/** Reasons stay closed and no content/sentinel survives into the result. */
function assertClosedAndPrivate(result: AllocationResult): void {
  for (const reason of result.reasons) {
    assert.ok(CLOSED_REASONS.has(reason), `closed step reason: ${reason}`);
  }
  for (const item of result.rows) {
    assert.ok(item.allocationClass === "estimated" || item.allocationClass === "unavailable");
    assert.equal(item.allocationClass, item.eligible && item.weight !== null ? "estimated" : "unavailable");
    if (item.reason !== undefined) {
      assert.ok(CLOSED_REASONS.has(item.reason), `closed row reason: ${item.reason}`);
    }
  }
  const projected = JSON.stringify(result);
  assert.ok(!projected.includes(SENTINEL), "no Code Mode script content retained");
}

// ---------------------------------------------------------------------------
// CM-03: nested-only and outer+nested boundaries
// ---------------------------------------------------------------------------

test("nested-only step: all output unallocated, every row unavailable", () => {
  const result = allocateStepOutput(step(50, [
    nested("n1", 1, { weight: 100 }),
    nested("n2", 2, { weight: 200 }),
  ]));
  assert.equal(result.status, "incomplete");
  assert.equal(result.allocated, 0);
  assert.equal(result.unallocated, 50);
  for (const item of result.rows) {
    assert.equal(item.allocated, 0);
    assert.equal(item.eligible, false);
    assert.equal(item.allocationClass, "unavailable");
    assert.equal(item.reason, "nested_codemode_not_model_emitted");
  }
  assert.ok(result.reasons.includes("no_eligible_calls"));
  assert.ok(result.reasons.includes("nested_codemode_not_model_emitted"));
  assert.equal(result.allocated + result.unallocated, 50, "conservation holds");
  assertClosedAndPrivate(result);
});

test("outer+nested step: outer eligible and conserved, nested zero/unavailable", () => {
  const result = allocateStepOutput(step(100, [
    call("outer", 84, 1),
    nested("nested", 2, { weight: 999 }),
  ]));
  assert.equal(result.status, "final");
  assert.equal(result.allocated, 100);
  assert.equal(result.unallocated, 0);
  assert.equal(row(result, "outer").allocated, 100);
  assert.equal(row(result, "outer").eligible, true);
  assert.equal(row(result, "outer").allocationClass, "estimated");
  assert.equal(row(result, "nested").allocated, 0);
  assert.equal(row(result, "nested").eligible, false);
  assert.equal(row(result, "nested").weight, 999, "weight recorded but excluded from denominator");
  assert.equal(row(result, "nested").allocationClass, "unavailable");
  assert.equal(row(result, "nested").reason, "nested_codemode_not_model_emitted");
  assert.equal(result.allocated + result.unallocated, 100, "conservation holds");
  assertClosedAndPrivate(result);
});

// ---------------------------------------------------------------------------
// CM-04: mixed eligibility, nominal share, shuffle determinism
// ---------------------------------------------------------------------------

test("mixed eligibility: nominal WIDTH share stays unallocated, never redistributed", () => {
  const result = allocateStepOutput(step(100, [
    call("valid", 84, 1),
    call("noWeight", undefined, 2),
    call("late", 10, 3, { eligible: false }),
    nested("nested", 4, { weight: 500 }),
  ]));
  assert.equal(WIDTH, 16);
  assert.equal(result.status, "final");
  assert.equal(row(result, "valid").allocated, 84, "no redistribution of the nominal share");
  assert.equal(row(result, "noWeight").allocated, 0);
  assert.equal(row(result, "noWeight").weight, null);
  assert.ok(row(result, "noWeight").reason?.includes("weight_unavailable"));
  // Amended rule (4C-L-17): an eligible call with no usable weight is
  // unavailable — the weight gap is no longer mislabeled as estimated.
  assert.equal(row(result, "noWeight").allocationClass, "unavailable");
  assert.equal(row(result, "late").allocated, 0);
  assert.equal(row(result, "late").allocationClass, "unavailable");
  assert.equal(row(result, "nested").allocated, 0);
  assert.equal(row(result, "nested").allocationClass, "unavailable");
  assert.equal(result.unallocated, WIDTH, "nominal share stays unallocated");
  assert.equal(result.allocated + result.unallocated, 100, "conservation holds");
  assertClosedAndPrivate(result);
});

test("shuffle-order determinism across mixed eligibility and duplicate callIDs", () => {
  const base: AllocationCall[] = [
    call("valid", 84, 1),
    call("noWeight", undefined, 2),
    call("late", 10, 3, { eligible: false }),
    nested("nested", 4, { weight: 500 }),
    call("dup", 10, 5),
    call("dup", 999, 8),
    call("other", 20, 6),
  ];
  const expected = allocateStepOutput(step(100, base));
  const shuffles: AllocationCall[][] = [
    [...base].reverse(),
    [base[4], base[0], base[6], base[3], base[5], base[2], base[1]],
    [base[2], base[5], base[1], base[6], base[0], base[4], base[3]],
  ];
  for (const shuffled of shuffles) {
    assert.deepEqual(allocateStepOutput(step(100, shuffled)), expected, "shuffle is byte-identical");
  }
  assert.deepEqual(
    expected.rows.map((item) => item.callID),
    ["dup", "late", "nested", "noWeight", "other", "valid"],
    "rows are sorted by callID",
  );
  assert.equal(row(expected, "dup").weight, 10, "canonical lowest ordinal wins after shuffle");
  assert.equal(row(expected, "nested").allocationClass, "unavailable");
  assert.equal(expected.allocated + expected.unallocated, 100, "conservation holds");
  assertClosedAndPrivate(expected);
});

// ---------------------------------------------------------------------------
// Zero / invalid output with a nested row present
// ---------------------------------------------------------------------------

test("zero output with outer+nested: all zero, final, classification preserved", () => {
  const result = allocateStepOutput(step(0, [
    call("outer", 84, 1),
    nested("nested", 2, { weight: 999 }),
  ]));
  assert.equal(result.status, "final");
  assert.equal(result.allocated, 0);
  assert.equal(result.unallocated, 0);
  assert.ok(result.reasons.includes("zero_step_output"));
  assert.equal(row(result, "outer").allocationClass, "estimated");
  assert.equal(row(result, "outer").allocated, 0);
  assert.equal(row(result, "nested").allocationClass, "unavailable");
  assert.equal(row(result, "nested").allocated, 0);
  assert.equal(row(result, "nested").reason, "nested_codemode_not_model_emitted");
  assertClosedAndPrivate(result);
});

test("invalid output with outer+nested: unavailable, zero allocated, rows still visible", () => {
  for (const output of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = allocateStepOutput(step(output, [
      call("outer", 84, 1),
      nested("nested", 2, { weight: 999 }),
    ]));
    assert.equal(result.status, "unavailable", `output ${String(output)}`);
    assert.ok(result.reasons.includes("invalid_step_output"));
    assert.equal(result.allocated, 0);
    assert.equal(result.unallocated, 0, "no fabricated unallocated figure");
    assert.equal(result.rows.length, 2, "submitted calls remain visible");
    assert.equal(row(result, "outer").allocationClass, "estimated");
    assert.equal(row(result, "outer").allocated, 0);
    assert.equal(row(result, "nested").allocationClass, "unavailable");
    assert.equal(row(result, "nested").reason, "nested_codemode_not_model_emitted");
    assertClosedAndPrivate(result);
  }
});
