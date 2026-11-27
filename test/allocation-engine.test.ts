/**
 * Phase 3D-C allocation engine tests: nominal-weight largest remainder,
 * exact conservation, deterministic tie-breaks and explicit availability.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateLedgerSteps,
  allocateStepOutput,
  WIDTH,
  type AllocationCall,
  type AllocationInput,
  type AllocationResult,
} from "../src/allocation/index.ts";

function call(
  callID: string,
  weight: number | undefined,
  ordinal: number,
  extra: Partial<AllocationCall> = {},
): AllocationCall {
  return { callID, ordinal, eligible: true, codemode: false, weight, ...extra };
}

function step(output: number, calls: AllocationCall[], stepKey = "ses1:msg1"): AllocationInput {
  return { stepKey, sessionID: "ses1", assistantMessageID: "msg1", output, calls };
}

function row(result: AllocationResult, callID: string) {
  const found = result.rows.find((candidate) => candidate.callID === callID);
  assert.ok(found, `missing row ${callID}`);
  return found;
}

function assertConserved(result: AllocationResult, output: number): void {
  assert.equal(result.allocated + result.unallocated, output, "conservation");
  const sum = result.rows.reduce((total, item) => total + item.allocated, 0);
  assert.equal(sum, result.allocated, "row sum equals allocated");
  for (const item of result.rows) {
    assert.ok(Number.isSafeInteger(item.allocated) && item.allocated >= 0, "integer allocation");
    assert.ok(item.allocated <= output, "no allocation exceeds output");
    // Amended rule (4C-L-17): only eligible targets with a usable weight are
    // estimates; excluded rows and unavailable weights are never mislabeled.
    assert.equal(
      item.allocationClass,
      item.eligible && item.weight !== null ? "estimated" : "unavailable",
      "allocationClass matches eligibility and weight availability",
    );
  }
  assert.ok(Number.isSafeInteger(result.unallocated) && result.unallocated >= 0, "integer residual");
  assert.equal(result.method, "output_weight_largest_remainder_v1");
  assert.equal(new Set(result.reasons).size, result.reasons.length, "reasons are deduplicated");
}

// ---------------------------------------------------------------------------
// Basic allocation
// ---------------------------------------------------------------------------

test("single eligible call receives the whole output; conservation holds", () => {
  const result = allocateStepOutput(step(37, [call("a", 21, 1)]));
  assert.equal(result.status, "final");
  assert.equal(result.allocated, 37);
  assert.equal(result.unallocated, 0);
  assert.equal(row(result, "a").allocated, 37);
  assert.equal(row(result, "a").weight, 21);
  assert.equal(row(result, "a").eligible, true);
  assert.deepEqual(result.reasons, []);
  assertConserved(result, 37);
});

test("multiple calls split by weight with exact largest-remainder distribution", () => {
  // W=30: raw 10/3 and 20/3; floors 3+6=9; residual 1 goes to the larger fraction.
  const result = allocateStepOutput(step(10, [call("a", 10, 1), call("b", 20, 2)]));
  assert.equal(result.status, "final");
  assert.equal(row(result, "a").allocated, 3);
  assert.equal(row(result, "b").allocated, 7);
  assert.equal(result.unallocated, 0);
  assertConserved(result, 10);
});

test("remainder follows descending fractional part, not input order", () => {
  // raws: 1.667 / 3.333 / 5 -> floors 1/3/5, residual 1 to "a".
  const calls = [call("c", 3, 3), call("a", 1, 1), call("b", 2, 2)];
  const result = allocateStepOutput(step(10, calls));
  assert.equal(row(result, "a").allocated, 2);
  assert.equal(row(result, "b").allocated, 3);
  assert.equal(row(result, "c").allocated, 5);
  assertConserved(result, 10);
});

test("equal fractions tie-break by callID ascending", () => {
  const result = allocateStepOutput(step(5, [call("z", 10, 1), call("a", 10, 2)]));
  assert.equal(row(result, "a").allocated, 3);
  assert.equal(row(result, "z").allocated, 2);
  assertConserved(result, 5);
});

test("zero output: all zero, unallocated zero, final with zero_step_output", () => {
  const result = allocateStepOutput(step(0, [call("a", 10, 1), call("b", undefined, 2)]));
  assert.equal(result.status, "final");
  assert.equal(result.allocated, 0);
  assert.equal(result.unallocated, 0);
  assert.ok(result.reasons.includes("zero_step_output"));
  assertConserved(result, 0);
});

// ---------------------------------------------------------------------------
// Invalid output and overflow
// ---------------------------------------------------------------------------

test("invalid output (negative, NaN, fractional, unsafe) is unavailable", () => {
  for (const output of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = allocateStepOutput(step(output, [call("a", 10, 1)]));
    assert.equal(result.status, "unavailable", `output ${String(output)}`);
    assert.ok(result.reasons.includes("invalid_step_output"));
    assert.equal(result.allocated, 0);
    assert.equal(result.unallocated, 0);
    assert.equal(result.rows.length, 1, "submitted calls remain visible");
    assert.equal(row(result, "a").allocated, 0);
  }
});

test("overflow on O * W is refused without fabrication", () => {
  const output = Number.MAX_SAFE_INTEGER;
  const result = allocateStepOutput(step(output, [call("a", 1000, 1), call("b", 1000, 2)]));
  assert.equal(result.status, "unavailable");
  assert.ok(result.reasons.includes("allocation_overflow"));
  assert.equal(result.allocated, 0);
  assert.equal(result.unallocated, output);
  assertConserved(result, output);
});

// ---------------------------------------------------------------------------
// Weight availability and nominal share
// ---------------------------------------------------------------------------

test("unavailable weight uses nominal WIDTH and leaves its share unallocated", () => {
  const result = allocateStepOutput(step(100, [call("a", 84, 1), call("b", undefined, 2)]));
  assert.equal(WIDTH, 16);
  assert.equal(row(result, "a").allocated, 84);
  assert.equal(row(result, "b").allocated, 0);
  assert.equal(row(result, "b").weight, null);
  assert.ok(row(result, "b").reason?.includes("weight_unavailable"));
  assert.equal(result.unallocated, 16, "nominal share stays unallocated");
  assert.equal(result.status, "final");
  assertConserved(result, 100);
});

test("fractional nominal share is never rounded away or redistributed", () => {
  // W=50+16: available share = floor(100*50/66) = 75.
  const result = allocateStepOutput(step(100, [call("a", 50, 1), call("b", undefined, 2)]));
  assert.equal(row(result, "a").allocated, 75);
  assert.equal(result.unallocated, 25);
  assertConserved(result, 100);
});

test("invalid weight values are unavailable (not zero-weight targets)", () => {
  const invalidWeights = [Number.NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "10"];
  for (const weight of invalidWeights) {
    const result = allocateStepOutput(step(10, [call("a", weight as number, 1)]));
    assert.equal(result.status, "unavailable", `weight ${String(weight)}`);
    assert.ok(result.reasons.includes("all_weights_unavailable"));
    assert.equal(row(result, "a").allocated, 0);
    assert.equal(row(result, "a").weight, null);
    assert.equal(result.unallocated, 10);
    assertConserved(result, 10);
  }
});

test("all weights unavailable: all output unallocated, explicit unavailable status", () => {
  const result = allocateStepOutput(step(7, [call("a", undefined, 1), call("b", undefined, 2)]));
  assert.equal(result.status, "unavailable");
  assert.ok(result.reasons.includes("all_weights_unavailable"));
  assert.equal(result.allocated, 0);
  assert.equal(result.unallocated, 7);
  assertConserved(result, 7);
});

// ---------------------------------------------------------------------------
// Scope boundaries: dedupe, eligibility, nested Code Mode, late calls
// ---------------------------------------------------------------------------

test("duplicate callIDs are allocated once via canonical lowest ordinal", () => {
  const calls = [
    call("a", 10, 1), // canonical: lowest ordinal, weight 10
    call("a", 999, 2), // collision: higher ordinal, larger weight must not win
    call("b", 10, 3),
  ];
  const result = allocateStepOutput(step(20, calls));
  assert.equal(result.rows.length, 2);
  assert.equal(row(result, "a").allocated, 10);
  assert.equal(row(result, "a").weight, 10);
  assert.equal(row(result, "b").allocated, 10);
  assert.ok(result.reasons.includes("duplicate_call_id_deduped"));
  assertConserved(result, 20);
});

test("REGRESSION: duplicate-callID winner is canonical (lowest ordinal), not input order", () => {
  // Distinct from Agent B's tool correlator conflict: this exercises only the
  // allocation engine's dedup selection with a closed reason code.
  const canonical = call("dup", 10, 1);
  const collision = call("dup", 999, 9);
  const other = call("b", 10, 2);
  const forward = allocateStepOutput(step(20, [canonical, collision, other]));
  const reversed = allocateStepOutput(step(20, [collision, other, canonical]));
  const interleaved = allocateStepOutput(step(20, [other, collision, canonical]));

  assert.equal(forward.rows.length, 2);
  assert.deepEqual(reversed, forward, "reversed input is byte-identical");
  assert.deepEqual(interleaved, forward, "interleaved input is byte-identical");
  assert.equal(row(forward, "dup").allocated, 10, "lowest-ordinal weight wins");
  assert.equal(row(forward, "dup").weight, 10);
  assert.equal(row(forward, "dup").allocationClass, "estimated");
  assert.ok(forward.reasons.includes("duplicate_call_id_deduped"));
  assertConserved(forward, 20);
});

test("REGRESSION: equal-ordinal duplicate collisions resolve deterministically", () => {
  const a = call("dup", 30, 1);
  const b = call("dup", 10, 1);
  const first = allocateStepOutput(step(20, [a, b]));
  const second = allocateStepOutput(step(20, [b, a]));
  assert.deepEqual(second, first, "tie-break is content-derived, never input order");
  assert.ok([10, 30].includes(row(first, "dup").weight as number));
  assertConserved(first, 20);
});

test("ineligible and nested Code Mode calls are excluded from the denominator", () => {
  const calls = [
    call("a", 10, 1),
    call("late", 1000, 2, { eligible: false }),
    call("nested", 10, 3, { codemode: true }),
  ];
  const result = allocateStepOutput(step(100, calls));
  assert.equal(row(result, "a").allocated, 100);
  assert.equal(row(result, "a").allocationClass, "estimated");
  assert.equal(row(result, "late").eligible, false);
  assert.equal(row(result, "late").reason, "ineligible_call");
  assert.equal(row(result, "late").allocationClass, "unavailable");
  assert.equal(row(result, "nested").eligible, false);
  assert.equal(row(result, "nested").reason, "nested_codemode_not_model_emitted");
  assert.equal(row(result, "nested").allocationClass, "unavailable");
  assert.equal(result.unallocated, 0);
  assert.equal(result.status, "final");
  assertConserved(result, 100);
});

test("late/ineligible-only step is incomplete with all output unallocated", () => {
  for (const calls of [[], [call("late", 10, 1, { eligible: false })]]) {
    const result = allocateStepOutput(step(50, calls));
    assert.equal(result.status, "incomplete");
    assert.ok(result.reasons.includes("no_eligible_calls"));
    assert.equal(result.allocated, 0);
    assert.equal(result.unallocated, 50);
    assertConserved(result, 50);
  }
});

test("missing callID is explicit and never allocated", () => {
  const result = allocateStepOutput(step(10, [
    call("a", 10, 1),
    { callID: "", ordinal: 2, eligible: true, codemode: false, weight: 10 },
  ]));
  assert.ok(result.reasons.includes("missing_call_id"));
  assert.equal(result.status, "incomplete");
  assert.equal(result.rows.length, 1);
  assert.equal(row(result, "a").allocated, 10);
  assertConserved(result, 10);
});

test("lifecycle metadata never changes token allocation", () => {
  const beforeOnly = allocateStepOutput(step(10, [call("a", 10, 1, { lifecycle: "MISSING_AFTER" })]));
  const completed = allocateStepOutput(step(10, [call("a", 10, 1, { lifecycle: "COMPLETED_LIFECYCLE" })]));
  assert.deepEqual(beforeOnly, completed);
  assert.equal(beforeOnly.status, "final");
  assertConserved(beforeOnly, 10);
});

// ---------------------------------------------------------------------------
// Determinism and ledger adapter
// ---------------------------------------------------------------------------

test("out-of-order input calls produce byte-identical results", () => {
  const forward = [
    call("a", 1, 1),
    call("b", 2, 2),
    call("c", 3, 3),
    call("d", undefined, 4),
  ];
  const shuffled = [forward[3], forward[1], forward[0], forward[2]];
  const first = allocateStepOutput(step(10, forward));
  const second = allocateStepOutput(step(10, shuffled));
  assert.deepEqual(second, first);
  assert.deepEqual(second.rows.map((item) => item.callID), ["a", "b", "c", "d"]);
  assertConserved(second, 10);
});

test("conservation and integer bounds hold across deterministic generated cases", () => {
  let seed = 123456789;
  const next = (): number => {
    seed = (seed * 48271) % 2147483647;
    return seed;
  };
  for (let index = 0; index < 200; index += 1) {
    const output = next() % 1001;
    const count = 1 + (next() % 5);
    const calls: AllocationCall[] = [];
    for (let ordinal = 0; ordinal < count; ordinal += 1) {
      const weight = next() % 7 === 0 ? undefined : next() % 100;
      calls.push(call(`c${ordinal}`, weight, ordinal, { eligible: next() % 11 !== 0 }));
    }
    const result = allocateStepOutput(step(output, calls));
    assertConserved(result, output);
    assert.ok(["final", "incomplete", "unavailable"].includes(result.status));
  }
});

test("allocateLedgerSteps splits stepKey and keeps steps independent", () => {
  const results = allocateLedgerSteps([
    { stepKey: "ses1:msg1", output: 10, calls: [call("a", 10, 1)] },
    { stepKey: "ses2:msg2", output: 7, calls: [call("b", undefined, 1)] },
    { stepKey: "ses3:msg3", output: -1, calls: [call("c", 10, 1)] },
  ]);
  assert.equal(results.length, 3);
  assert.equal(results[0].stepKey, "ses1:msg1");
  assert.equal(results[0].allocated, 10);
  assert.equal(results[1].status, "unavailable");
  assert.equal(results[1].unallocated, 7);
  assert.equal(results[2].status, "unavailable");
  assertConserved(results[0], 10);
  assertConserved(results[1], 7);
});
