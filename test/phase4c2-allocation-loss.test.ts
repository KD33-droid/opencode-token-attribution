/**
 * Gate 4C-2 — Agent D: `4C-L-17` unavailable-weight allocation representation
 * and `4C-L-18` zero-eligible vs all-weights-unavailable finality mapping.
 *
 * All fixtures are content-free: IDs, closed enums/codes and finite integers.
 * No network, credentials, global config, dependency or commit is used. The
 * rollup expectations are the amended contract behavior owned by main in
 * `src/report/snapshot.ts`; this file only asserts them.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateStepOutput,
  WIDTH,
  type AllocationCall,
  type AllocationInput,
  type AllocationResult,
  type AllocationRow,
} from "../src/allocation/index.ts";
import { buildAttributionSnapshot } from "../src/report/snapshot.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";
import type {
  SnapshotDiagnostics,
  SnapshotInput,
  ToolAttributionRecord,
} from "../src/report/types.ts";
import type { MeasuredStepView } from "../src/ledger/types.ts";
import type { McpIdentity } from "../src/mcp/types.ts";

const SESSION = "sesL";
const MESSAGE = "msgL";
const STEP = `${SESSION}:${MESSAGE}`;
const SENTINEL = "NEVER_REVEAL_unavailable_weight_content";

/** Every reason code the allocation engine may emit (unchanged by 4C-L-17). */
const CLOSED_STEP_REASONS = new Set([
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

function call(
  callID: string,
  weight: number | undefined,
  ordinal: number,
  extra: Partial<AllocationCall> = {},
): AllocationCall {
  return { callID, ordinal, eligible: true, codemode: false, weight, ...extra };
}

function stepInput(
  output: number,
  calls: AllocationCall[],
  stepKey = STEP,
): AllocationInput {
  return { stepKey, sessionID: SESSION, assistantMessageID: MESSAGE, output, calls };
}

function rowOf(result: AllocationResult, callID: string): AllocationRow {
  const found = result.rows.find((candidate) => candidate.callID === callID);
  assert.ok(found, `missing row ${callID}`);
  return found;
}

function assertConserved(result: AllocationResult, output: number): void {
  assert.equal(result.allocated + result.unallocated, output, "conservation");
  const sum = result.rows.reduce((total, item) => total + item.allocated, 0);
  assert.equal(sum, result.allocated, "row sum equals allocated");
  for (const item of result.rows) {
    assert.ok(Number.isSafeInteger(item.allocated) && item.allocated >= 0);
    assert.ok(item.allocated <= output);
    // Amended rule: class follows eligibility AND weight availability.
    assert.equal(
      item.allocationClass,
      item.eligible && item.weight !== null ? "estimated" : "unavailable",
    );
    if (item.allocationClass === "unavailable") {
      assert.equal(item.allocated, 0, "unavailable row is never allocated");
    }
    if (item.reason !== undefined) assert.ok(CLOSED_STEP_REASONS.has(item.reason));
  }
  assert.ok(Number.isSafeInteger(result.unallocated) && result.unallocated >= 0);
  assert.deepEqual(result.reasons, [...new Set(result.reasons)].sort(), "closed, deduped step reasons");
  assert.equal(result.method, "output_weight_largest_remainder_v1");
}

function mixedResult(): AllocationResult {
  return allocateStepOutput(stepInput(100, [call("A", undefined, 1), call("B", 20, 2)]));
}

function identity(): McpIdentity {
  return {
    identityKey: "srv_l|tool_l",
    sourceClass: "mcp_resolved",
    serverKey: "srv_l",
    rawServerName: "srv_l",
    normalizedTool: "tool_l",
    resolution: "resolved",
    confidence: "high",
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function measuredStep(output: number): MeasuredStepView {
  return {
    stepKey: STEP,
    sessionID: SESSION,
    assistantMessageID: MESSAGE,
    output,
    tokens: { input: 0, output, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: null,
    binding: {
      stepKey: STEP,
      promptKey: "prompt_l",
      status: "bound",
      confidence: "high",
      basis: "bound",
      candidates: [],
      bindingVersion: 1,
    },
    rank: 1,
  };
}

function diagnostics(): SnapshotDiagnostics {
  return {
    collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural" },
    evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
    dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
    reconciliation: {
      verdicts: {
        indeterminate: 0,
        consistent_diagnostic: 0,
        negative_residual: 0,
        missing_snapshot: 0,
        invalid_inputs: 0,
      },
      negativeResidualSessions: [],
      indeterminateSessions: [],
    },
    cleanup: { completed: true, failedStages: [] },
    assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
  };
}

function snapshotInput(
  result: AllocationResult,
  overrides: Partial<SnapshotInput> = {},
): SnapshotInput {
  const calls: ToolAttributionRecord[] = result.rows.map((item) => ({
    callID: item.callID,
    sessionID: SESSION,
    assistantMessageID: MESSAGE,
    stepKey: STEP,
    promptKey: "prompt_l",
    promptConfidence: "high",
    promptBasis: "bound",
    toolName: "tool_l",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: identity(),
    allocation: {
      classification: item.allocationClass,
      row: item,
      ...(item.reason !== undefined ? { reason: item.reason } : {}),
    },
    corrections: 0,
  }));
  return {
    steps: [measuredStep(result.output)],
    calls,
    allocationResults: [result],
    registry: { toolList: [], mcpList: {} },
    collectorStats: {
      emitted: 0,
      seenDurable: 0,
      seenEphemeral: 0,
      duplicateDurable: 0,
      duplicateEphemeral: 0,
      droppedUnknown: 0,
      droppedMalformed: 0,
      gaps: 0,
      outOfOrder: 0,
      conflicts: 0,
      errors: 0,
    },
    toolSnapshot: { calls: calls.length, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
    ledgerSnapshot: { sessions: 1, stepRecords: 1, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0 },
    reconciliation: [],
    unavailableSteps: [],
    diagnostics: diagnostics(),
    terminalEvidenceSessions: [],
    evictionRecords: [],
    ...overrides,
  };
}

function codes(snapshot: { finalityReasons: Array<{ code: string }> }): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

// ---------------------------------------------------------------------------
// R1/R2/R3 — reproduction and closed-set invariant
// ---------------------------------------------------------------------------

test("4C-L17-R1 no-weight A + weight-20 B / output 100: A unavailable, B estimated/55, all other fields byte-identical", () => {
  const result = mixedResult();
  const expected: AllocationResult = {
    stepKey: STEP,
    output: 100,
    rows: [
      {
        callID: "A",
        allocated: 0,
        eligible: true,
        weight: null,
        allocationClass: "unavailable",
        reason: "weight_unavailable",
      },
      { callID: "B", allocated: 55, eligible: true, weight: 20, allocationClass: "estimated" },
    ],
    allocated: 55,
    unallocated: 45,
    status: "final",
    method: "output_weight_largest_remainder_v1",
    reasons: ["weight_unavailable"],
  };
  assert.deepEqual(result, expected, "only the A class differs from the frozen baseline result");
  assert.equal(JSON.stringify(result), JSON.stringify(expected), "byte-identical serialization");
  assert.equal(rowOf(result, "A").allocationClass, "unavailable");
  assert.equal(rowOf(result, "A").weight, null);
  assert.equal(rowOf(result, "A").allocated, 0);
  assert.equal(rowOf(result, "A").reason, "weight_unavailable");
  assert.equal(rowOf(result, "B").allocationClass, "estimated");
  assert.equal(rowOf(result, "B").allocated, 55);
  assert.equal(result.status, "final");
  assert.equal(result.unallocated, 45);
  assert.deepEqual(result.reasons, ["weight_unavailable"]);
  assertConserved(result, 100);
});

test("4C-L17-R2 invalid weight forms are all unavailable with output fully unallocated", () => {
  const invalid: unknown[] = [Number.NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "10"];
  for (const weight of invalid) {
    const result = allocateStepOutput(stepInput(10, [call("a", weight as number, 1)]));
    assert.equal(result.status, "unavailable", `weight ${String(weight)}`);
    assert.deepEqual(result.reasons, ["all_weights_unavailable", "weight_unavailable"]);
    const row = rowOf(result, "a");
    assert.equal(row.allocationClass, "unavailable");
    assert.equal(row.weight, null);
    assert.equal(row.allocated, 0);
    assert.equal(row.reason, "weight_unavailable");
    assert.equal(result.allocated, 0);
    assert.equal(result.unallocated, 10);
    assertConserved(result, 10);
  }
});

test("4C-L17-R3 amended class invariant and unchanged closed reason set (both allocation helpers)", () => {
  // The two existing allocation test files (`allocation-engine.test.ts`
  // `assertConserved`, `allocation-codemode.test.ts` `assertClosedAndPrivate`)
  // encode this exact amended rule; the closed reason set is unchanged.
  const cases: AllocationCall[][] = [
    [call("a", 10, 1), call("b", undefined, 2)],
    [call("a", undefined, 1)],
    [call("a", 10, 1, { eligible: false })],
    [call("a", 10, 1, { codemode: true })],
    [call("a", 0, 1), call("b", 7, 2), call("c", undefined, 3, { eligible: false })],
  ];
  for (const calls of cases) {
    const result = allocateStepOutput(stepInput(23, calls));
    assertConserved(result, 23);
    for (const reason of result.reasons) assert.ok(CLOSED_STEP_REASONS.has(reason));
    for (const item of result.rows) {
      assert.ok(item.allocationClass === "estimated" || item.allocationClass === "unavailable");
      if (item.reason !== undefined) assert.ok(CLOSED_STEP_REASONS.has(item.reason));
    }
  }
});

// ---------------------------------------------------------------------------
// REG-01…05 — preserved Phase 3D/3E semantics
// ---------------------------------------------------------------------------

test("4C-L17-REG-01 nested Code Mode calls stay unavailable/zero", () => {
  const nestedOnly = allocateStepOutput(stepInput(50, [
    call("n1", 100, 1, { codemode: true }),
    call("n2", 200, 2, { codemode: true }),
  ]));
  assert.equal(nestedOnly.status, "incomplete");
  assert.ok(nestedOnly.reasons.includes("no_eligible_calls"));
  for (const item of nestedOnly.rows) {
    assert.equal(item.allocated, 0);
    assert.equal(item.eligible, false);
    assert.equal(item.allocationClass, "unavailable");
    assert.equal(item.reason, "nested_codemode_not_model_emitted");
  }
  assertConserved(nestedOnly, 50);

  const mixed = allocateStepOutput(stepInput(100, [
    call("outer", 84, 1),
    call("nested", 999, 2, { codemode: true }),
  ]));
  assert.equal(mixed.status, "final");
  assert.equal(rowOf(mixed, "outer").allocated, 100);
  assert.equal(rowOf(mixed, "outer").allocationClass, "estimated");
  assert.equal(rowOf(mixed, "nested").allocated, 0);
  assert.equal(rowOf(mixed, "nested").allocationClass, "unavailable");
  assert.equal(mixed.unallocated, 0);
  assertConserved(mixed, 100);
});

test("4C-L17-REG-02 ineligible calls stay unavailable/zero and out of the denominator", () => {
  const result = allocateStepOutput(stepInput(100, [
    call("a", 10, 1),
    call("late", 1000, 2, { eligible: false }),
  ]));
  assert.equal(result.status, "final");
  assert.equal(rowOf(result, "a").allocated, 100);
  assert.equal(rowOf(result, "a").allocationClass, "estimated");
  assert.equal(rowOf(result, "late").eligible, false);
  assert.equal(rowOf(result, "late").weight, 1000);
  assert.equal(rowOf(result, "late").allocated, 0);
  assert.equal(rowOf(result, "late").reason, "ineligible_call");
  assert.equal(rowOf(result, "late").allocationClass, "unavailable");
  assert.equal(result.unallocated, 0);
  assertConserved(result, 100);
});

test("4C-L17-REG-03 all-valid allocation is byte-identical to the frozen baseline", () => {
  const result = allocateStepOutput(stepInput(30, [call("a", 10, 1), call("b", 20, 2)]));
  const expected: AllocationResult = {
    stepKey: STEP,
    output: 30,
    rows: [
      { callID: "a", allocated: 10, eligible: true, weight: 10, allocationClass: "estimated" },
      { callID: "b", allocated: 20, eligible: true, weight: 20, allocationClass: "estimated" },
    ],
    allocated: 30,
    unallocated: 0,
    status: "final",
    method: "output_weight_largest_remainder_v1",
    reasons: [],
  };
  assert.deepEqual(result, expected);
  assert.equal(JSON.stringify(result), JSON.stringify(expected));
  assertConserved(result, 30);
});

test("4C-L17-REG-04 duplicate callID canonical lowest-ordinal row stays estimated", () => {
  const calls = [call("dup", 10, 1), call("dup", 999, 9), call("b", 10, 2)];
  const forward = allocateStepOutput(stepInput(20, calls));
  const reversed = allocateStepOutput(stepInput(20, [calls[2], calls[1], calls[0]]));
  assert.deepEqual(reversed, forward, "shuffle is byte-identical");
  assert.equal(rowOf(forward, "dup").weight, 10);
  assert.equal(rowOf(forward, "dup").allocated, 10);
  assert.equal(rowOf(forward, "dup").allocationClass, "estimated");
  assert.ok(forward.reasons.includes("duplicate_call_id_deduped"));
  assertConserved(forward, 20);
});

test("4C-L17-REG-05 zero output and invalid output status/conservation unchanged", () => {
  const zero = allocateStepOutput(stepInput(0, [
    call("ok", 10, 1),
    call("missing", undefined, 2),
    call("out", 5, 3, { eligible: false }),
  ]));
  assert.equal(zero.status, "final");
  assert.deepEqual(zero.reasons, ["ineligible_call", "weight_unavailable", "zero_step_output"]);
  assert.equal(zero.allocated, 0);
  assert.equal(zero.unallocated, 0);
  assert.equal(rowOf(zero, "ok").allocationClass, "estimated");
  assert.equal(rowOf(zero, "missing").allocationClass, "unavailable");
  assert.equal(rowOf(zero, "out").allocationClass, "unavailable");
  assertConserved(zero, 0);

  for (const output of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = allocateStepOutput(stepInput(output, [call("a", 10, 1), call("b", undefined, 2)]));
    assert.equal(result.status, "unavailable");
    assert.deepEqual(result.reasons, ["invalid_step_output", "weight_unavailable"]);
    assert.equal(result.allocated, 0);
    assert.equal(result.unallocated, 0);
    assert.equal(result.rows.length, 2, "calls remain visible");
    assert.equal(rowOf(result, "a").allocationClass, "estimated");
    assert.equal(rowOf(result, "b").allocationClass, "unavailable");
  }
});

// ---------------------------------------------------------------------------
// B-01…05 — boundaries
// ---------------------------------------------------------------------------

test("4C-L17-B-01 zero eligible calls: incomplete/no_eligible_calls, all rows unavailable", () => {
  for (const calls of [[], [call("late", 10, 1, { eligible: false })]]) {
    const result = allocateStepOutput(stepInput(50, calls));
    assert.equal(result.status, "incomplete");
    assert.ok(result.reasons.includes("no_eligible_calls"));
    assert.equal(result.allocated, 0);
    assert.equal(result.unallocated, 50);
    for (const item of result.rows) {
      assert.equal(item.allocationClass, "unavailable");
      assert.equal(item.allocated, 0);
    }
    assertConserved(result, 50);
  }
});

test("4C-L17-B-02 all weights unavailable: unavailable/all_weights_unavailable, output unallocated", () => {
  const result = allocateStepOutput(stepInput(7, [call("a", undefined, 1), call("b", undefined, 2)]));
  assert.equal(result.status, "unavailable");
  assert.deepEqual(result.reasons, ["all_weights_unavailable", "weight_unavailable"]);
  assert.equal(result.allocated, 0);
  assert.equal(result.unallocated, 7);
  for (const item of result.rows) {
    assert.equal(item.allocationClass, "unavailable");
    assert.equal(item.allocated, 0);
    assert.equal(item.reason, "weight_unavailable");
  }
  assertConserved(result, 7);
});

test("4C-L17-B-03 zero output: final/zero_step_output with amended classes and zero totals", () => {
  const result = allocateStepOutput(stepInput(0, [
    call("ok", 10, 1),
    call("missing", undefined, 2),
    call("late", 10, 3, { eligible: false }),
  ]));
  assert.equal(result.status, "final");
  assert.deepEqual(result.reasons, ["ineligible_call", "weight_unavailable", "zero_step_output"]);
  assert.equal(rowOf(result, "ok").allocationClass, "estimated");
  assert.equal(rowOf(result, "missing").allocationClass, "unavailable");
  assert.equal(rowOf(result, "late").allocationClass, "unavailable");
  for (const item of result.rows) assert.equal(item.allocated, 0);
  assertConserved(result, 0);
});

test("4C-L17-B-04 four-state eligibility x weight class matrix", () => {
  const cases: Array<{ label: string; input: AllocationCall; expectedClass: "estimated" | "unavailable" }> = [
    { label: "eligible + usable weight", input: call("a", 5, 1), expectedClass: "estimated" },
    { label: "eligible + null weight", input: call("a", undefined, 1), expectedClass: "unavailable" },
    { label: "ineligible + usable weight", input: call("a", 5, 1, { eligible: false }), expectedClass: "unavailable" },
    { label: "ineligible + null weight", input: call("a", undefined, 1, { eligible: false }), expectedClass: "unavailable" },
  ];
  for (const testCase of cases) {
    const result = allocateStepOutput(stepInput(10, [testCase.input]));
    const item = rowOf(result, "a");
    assert.equal(item.allocationClass, testCase.expectedClass, testCase.label);
    assert.equal(item.eligible, testCase.input.eligible);
    assert.equal(item.weight, testCase.input.weight ?? null);
    assertConserved(result, 10);
  }
});

test("4C-L17-B-05 200 shuffled cases: conservation, amended classes, byte-identical rows", () => {
  let seed = 20261126;
  const next = (): number => {
    seed = (seed * 48271) % 2147483647;
    return seed;
  };
  // Positive usable weights only: an all-zero target denominator is a
  // pre-existing engine anomaly outside 4C-L-17's frozen math scope.
  const weights: unknown[] = [undefined, 1, 7, 20, Number.NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "10"];
  for (let index = 0; index < 200; index += 1) {
    const output = next() % 1001;
    const count = 1 + (next() % 5);
    const calls: AllocationCall[] = [];
    for (let ordinal = 0; ordinal < count; ordinal += 1) {
      calls.push(call(
        `c${ordinal}`,
        weights[next() % weights.length] as number | undefined,
        ordinal,
        { eligible: next() % 7 !== 0, codemode: next() % 13 === 0 },
      ));
    }
    const first = allocateStepOutput(stepInput(output, calls));
    assertConserved(first, output);
    const shuffled = calls.slice();
    for (let position = shuffled.length - 1; position > 0; position -= 1) {
      const target = next() % (position + 1);
      const temporary = shuffled[position];
      shuffled[position] = shuffled[target];
      shuffled[target] = temporary;
    }
    const second = allocateStepOutput(stepInput(output, shuffled));
    assert.deepEqual(second, first, `shuffle ${index} is byte-identical`);
  }
});

// ---------------------------------------------------------------------------
// C-01…05 — builder/snapshot integration
// ---------------------------------------------------------------------------

test("4C-L17-C-01 builder exposes unattributedOutput 45 with honest final status", () => {
  const snapshot = buildAttributionSnapshot(snapshotInput(mixedResult()));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.unattributedOutput, 45);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), []);
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].allocation.unallocated, 45);
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
});

test("4C-L17-C-02 builder classifications and rollup calls=1 after the amended filter", () => {
  const snapshot = buildAttributionSnapshot(snapshotInput(mixedResult()));
  assertSnapshotV2(snapshot);
  const toolCalls = snapshot.measuredSteps[0].toolCalls;
  assert.deepEqual(toolCalls.map((item) => item.callID), ["A", "B"]);
  assert.equal(toolCalls[0].allocation.classification, "unavailable");
  assert.equal(toolCalls[0].allocation.row?.allocationClass, "unavailable");
  assert.equal(toolCalls[0].allocation.reason, "weight_unavailable");
  assert.equal(toolCalls[0].allocation.row?.allocated, 0);
  assert.equal(toolCalls[1].allocation.classification, "estimated");
  assert.equal(toolCalls[1].allocation.row?.allocationClass, "estimated");
  assert.equal(toolCalls[1].allocation.row?.allocated, 55);
  // Main-owned rollup predicate: weight:null rows cannot contribute a call.
  assert.deepEqual(snapshot.mcpRollups, [{
    serverKey: "srv_l",
    sourceClass: "mcp_resolved",
    allocated: 55,
    calls: 1,
    minConfidence: "high",
    unresolved: false,
  }]);
});

test("4C-L17-C-03 builder conservation and schema invariant hold with an unavailable row", () => {
  const result = mixedResult();
  assertConserved(result, 100);
  const snapshot = buildAttributionSnapshot(snapshotInput(result));
  assertSnapshotV2(snapshot);
  const conservation = snapshot.measuredSteps[0].conservation;
  assert.equal(conservation.allocated, 55);
  assert.equal(conservation.unallocated, 45);
  assert.equal(conservation.equalsOutput, true);
  assert.equal(conservation.status, "final");
  for (const item of snapshot.measuredSteps[0].toolCalls) {
    const row = item.allocation.row;
    assert.ok(row !== null);
    if (row.allocationClass === "unavailable") assert.equal(row.allocated, 0);
  }
});

test("4C-L17-C-04 all-unavailable allocation maps to unavailable/allocation_unavailable", () => {
  const result = allocateStepOutput(stepInput(100, [call("A", undefined, 1), call("B", undefined, 2)]));
  const snapshot = buildAttributionSnapshot(snapshotInput(result));
  assertSnapshotV2(snapshot);
  assert.equal(result.status, "unavailable");
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("allocation_unavailable"));
  assert.equal(snapshot.unattributedOutput, 100);
  for (const item of snapshot.measuredSteps[0].toolCalls) {
    assert.equal(item.allocation.classification, "unavailable");
    assert.equal(item.allocation.row?.allocated, 0);
  }
  assert.deepEqual(snapshot.mcpRollups, []);
});

test("4C-L17-C-05 zero-eligible allocation maps to incomplete/allocation_incomplete", () => {
  const result = allocateStepOutput(stepInput(100, [call("late", 10, 1, { eligible: false })]));
  const snapshot = buildAttributionSnapshot(snapshotInput(result));
  assertSnapshotV2(snapshot);
  assert.equal(result.status, "incomplete");
  assert.equal(snapshot.status, "incomplete");
  assert.ok(codes(snapshot).includes("allocation_incomplete"));
  assert.equal(snapshot.unattributedOutput, 100);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].allocation.classification, "unavailable");
  assert.deepEqual(snapshot.mcpRollups, []);
});

// ---------------------------------------------------------------------------
// X-01/X-02/F-01 — cross-signal, interruption and privacy
// ---------------------------------------------------------------------------

test("4C-L17-X-01 eviction loss and unavailable-weight row are both preserved", () => {
  const result = mixedResult();
  const snapshot = buildAttributionSnapshot(snapshotInput(result, {
    evictionRecords: [{ sessionID: SESSION, callID: "B", stepKey: STEP, basis: "tool:capacity" }],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.ok(codes(snapshot).includes("tool_call_capacity_eviction"));
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, true);
  const toolCalls = snapshot.measuredSteps[0].toolCalls;
  assert.equal(toolCalls[0].allocation.classification, "unavailable");
  assert.equal(toolCalls[0].allocation.row?.allocated, 0);
  assert.equal(toolCalls[1].allocation.classification, "estimated");
  assert.equal(toolCalls[1].allocation.row?.allocated, 55);
  assert.equal(snapshot.unattributedOutput, 45);
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
  assert.ok(!JSON.stringify(snapshot).includes(SENTINEL));
});

test("4C-L17-X-02 interruption alone does not change allocation class", () => {
  for (const weight of [undefined, 20]) {
    const completed = allocateStepOutput(stepInput(100, [
      call("a", weight, 1, { lifecycle: "COMPLETED_LIFECYCLE" }),
    ]));
    const interrupted = allocateStepOutput(stepInput(100, [
      call("a", weight, 1, { lifecycle: "INTERRUPTED" }),
    ]));
    assert.deepEqual(interrupted, completed, "lifecycle never changes the allocation row");
  }
  const result = mixedResult();
  const input = snapshotInput(result);
  const interruptedSnapshot = buildAttributionSnapshot({
    ...input,
    calls: input.calls.map((item) => ({ ...item, lifecycle: "INTERRUPTED" as const })),
  });
  assertSnapshotV2(interruptedSnapshot);
  const toolCalls = interruptedSnapshot.measuredSteps[0].toolCalls;
  assert.equal(toolCalls[0].allocation.classification, "unavailable");
  assert.equal(toolCalls[0].allocation.row?.allocated, 0);
  assert.equal(toolCalls[1].allocation.classification, "estimated");
  assert.equal(toolCalls[1].allocation.row?.allocated, 55);
  assert.equal(interruptedSnapshot.unattributedOutput, 45);
  assert.equal(interruptedSnapshot.measuredSteps[0].conservation.equalsOutput, true);
});

test("4C-L17-F01 no estimated/null-weight row, no redistribution and no content leak", () => {
  const sentinelResult = allocateStepOutput(stepInput(100, [
    call("A", undefined, 1, { lifecycle: SENTINEL }),
    call("B", 20, 2),
  ]));
  assert.equal(sentinelResult.unallocated, 45, "nominal WIDTH share is never redistributed");
  assert.equal(WIDTH, 16);
  assert.ok(!JSON.stringify(sentinelResult).includes(SENTINEL), "no raw content in allocation result");

  const snapshot = buildAttributionSnapshot(snapshotInput(sentinelResult));
  assertSnapshotV2(snapshot);
  assert.ok(!JSON.stringify(snapshot).includes(SENTINEL), "no raw content in snapshot");

  const batteries: AllocationCall[][] = [
    [call("a", 84, 1), call("b", undefined, 2)],
    [call("a", undefined, 1)],
    [call("a", 10, 1), call("b", undefined, 2, { eligible: false })],
    [call("a", 10, 1, { codemode: true }), call("b", 20, 2)],
  ];
  let seed = 987654321;
  const next = (): number => {
    seed = (seed * 48271) % 2147483647;
    return seed;
  };
  for (let index = 0; index < 50; index += 1) {
    const calls = Array.from({ length: 1 + (next() % 4) }, (_, ordinal) =>
      call(`c${ordinal}`, next() % 3 === 0 ? undefined : 1 + (next() % 50), ordinal, {
        eligible: next() % 5 !== 0,
      }));
    batteries.push(calls);
  }
  for (const calls of batteries) {
    const result = allocateStepOutput(stepInput(100, calls));
    assertConserved(result, 100);
    for (const item of result.rows) {
      assert.ok(!(item.allocationClass === "estimated" && item.weight === null));
      if (item.weight === null) {
        assert.equal(item.allocationClass, "unavailable");
        assert.equal(item.allocated, 0);
      }
      if (item.eligible !== true) assert.equal(item.allocationClass, "unavailable");
    }
  }
});

// ---------------------------------------------------------------------------
// 4C-L-18 — builder reason mapping
// ---------------------------------------------------------------------------

test("4C-L-18 zero eligible vs all weights unavailable map to distinct builder reasons", () => {
  const zeroEligible = allocateStepOutput(stepInput(100, [call("late", 10, 1, { eligible: false })]));
  const allUnavailable = allocateStepOutput(stepInput(100, [call("a", undefined, 1)]));
  assert.deepEqual(zeroEligible.reasons, ["ineligible_call", "no_eligible_calls"]);
  assert.deepEqual(allUnavailable.reasons, ["all_weights_unavailable", "weight_unavailable"]);

  const zeroSnapshot = buildAttributionSnapshot(snapshotInput(zeroEligible));
  const unavailableSnapshot = buildAttributionSnapshot(snapshotInput(allUnavailable));
  assertSnapshotV2(zeroSnapshot);
  assertSnapshotV2(unavailableSnapshot);
  assert.equal(zeroSnapshot.status, "incomplete");
  assert.deepEqual(codes(zeroSnapshot), ["allocation_incomplete"]);
  assert.equal(unavailableSnapshot.status, "unavailable");
  assert.deepEqual(codes(unavailableSnapshot), ["allocation_unavailable"]);
  assert.equal(zeroSnapshot.unattributedOutput, 100);
  assert.equal(unavailableSnapshot.unattributedOutput, 100);
  assert.deepEqual(zeroSnapshot.finalityReasons[0].sessions, [SESSION]);
  assert.deepEqual(unavailableSnapshot.finalityReasons[0].sessions, [SESSION]);
});
