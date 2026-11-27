/**
 * Phase 4C-3 — Agent A: replay validation for allocation, serializer and
 * report output (catalog rows 4C-A-01 … 4C-A-20).
 *
 * Frozen taxonomy used here:
 *   [I] byte identity only for canonical allocation output, serializer output,
 *       canonical projection and sorted reasons;
 *   [O] fixed-order deterministic only for rollup duplicate-pair ordering
 *       (4C-A-15) and correlation summary producer order (4C-A-19);
 *   [A] timestamp metadata is never authority (4C-A-16).
 *
 * All fixtures are content-free (IDs, closed enums/codes, finite integers).
 * No network, credentials, runtime scripts, global config or production edits.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_DEPTH,
  WIDTH,
  allocateStepOutput,
  measureWeight,
  type AllocationCall,
  type AllocationInput,
  type AllocationResult,
  type AllocationRow,
} from "../src/allocation/index.ts";
import { EMPTY_STATS } from "../src/collect/index.ts";
import { buildAttributionSnapshot } from "../src/report/snapshot.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";
import { rollupMcpScoped, type ScopedRollupInput } from "../src/mcp/rollup-scoped.ts";
import { correlationFinalityReasons } from "../src/correlation/summary-finality.ts";
import type { CorrelationSummary, CorrelationSummarySession } from "../src/correlation/types.ts";
import type { MeasuredStepView, UnavailableStepView } from "../src/ledger/types.ts";
import type { McpIdentity } from "../src/mcp/types.ts";
import type {
  SnapshotDiagnostics,
  SnapshotInput,
  ToolAttributionRecord,
  ToolAttributionSnapshot,
} from "../src/report/types.ts";
import { measureWeight as measureWeightFixture } from "./fixtures/gate1-probe-plugin/serializer.ts";

// ---------------------------------------------------------------------------
// Deterministic permutation helpers (no Math.random, no clock)
// ---------------------------------------------------------------------------

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const copy = items.slice();
  let state = (seed >>> 0) || 1;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 48271) % 2147483647;
    const target = state % (index + 1);
    const temporary = copy[index];
    copy[index] = copy[target];
    copy[target] = temporary;
  }
  return copy;
}

function reversed<T>(items: readonly T[]): T[] {
  return items.slice().reverse();
}

const SENTINEL = "REPLAY_SENTINEL_4CA20_nonauthoritative";
const NAME = "replay.tool";

// ---------------------------------------------------------------------------
// Content-free fixture factories
// ---------------------------------------------------------------------------

function allocCall(
  callID: string,
  weight: number | undefined,
  ordinal: number,
  extra: Partial<AllocationCall> = {},
): AllocationCall {
  return { callID, ordinal, eligible: true, codemode: false, weight, ...extra };
}

interface StepIdentity {
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
}

function allocInput(
  output: number,
  calls: readonly AllocationCall[],
  identity: StepIdentity = {
    stepKey: "sesA:msg1",
    sessionID: "sesA",
    assistantMessageID: "msg1",
  },
  callsCopy: readonly AllocationCall[] = calls,
): AllocationInput {
  return {
    stepKey: identity.stepKey,
    sessionID: identity.sessionID,
    assistantMessageID: identity.assistantMessageID,
    output,
    calls: callsCopy,
  };
}

function rowOf(result: AllocationResult, callID: string): AllocationRow {
  const found = result.rows.find((candidate) => candidate.callID === callID);
  assert.ok(found, `missing allocation row ${callID}`);
  return found;
}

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

const CLOSED_SERIALIZER_REASONS = new Set(["arg_serialization_failed", "name_invalid"]);

function assertConserved(result: AllocationResult, output: number): void {
  assert.equal(result.allocated + result.unallocated, output, "step conservation");
  assert.equal(result.rows.reduce((sum, item) => sum + item.allocated, 0), result.allocated, "row sum");
  for (const item of result.rows) {
    assert.ok(Number.isSafeInteger(item.allocated) && item.allocated >= 0);
    assert.equal(
      item.allocationClass,
      item.eligible && item.weight !== null ? "estimated" : "unavailable",
    );
    if (item.allocationClass === "unavailable") assert.equal(item.allocated, 0);
    if (item.reason !== undefined) assert.ok(CLOSED_STEP_REASONS.has(item.reason));
    assert.ok(!JSON.stringify(item).includes(SENTINEL), "no sentinel in allocation row");
  }
  assert.deepEqual(result.reasons, [...new Set(result.reasons)].sort(), "sorted, deduped reasons");
  assert.equal(result.method, "output_weight_largest_remainder_v1");
}

function mcpIdentity(
  serverKey: string | null = "srv.replay",
  sourceClass: McpIdentity["sourceClass"] = "mcp_resolved",
  confidence: McpIdentity["confidence"] = "high",
): McpIdentity {
  return {
    identityKey: `${serverKey ?? "unresolved"}|tool.replay`,
    sourceClass,
    serverKey,
    rawServerName: serverKey,
    normalizedTool: "tool.replay",
    resolution: serverKey === null ? "unresolved" : "resolved",
    confidence,
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function nativeIdentity(): McpIdentity {
  return {
    identityKey: "native:tool.replay",
    sourceClass: "native",
    serverKey: null,
    rawServerName: null,
    normalizedTool: "tool.replay",
    resolution: "native",
    confidence: "high",
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function measuredStep(
  sessionID: string,
  assistantMessageID: string,
  output: number,
): MeasuredStepView {
  return {
    stepKey: `${sessionID}:${assistantMessageID}`,
    sessionID,
    assistantMessageID,
    output,
    tokens: { input: 0, output, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: null,
    binding: {
      stepKey: `${sessionID}:${assistantMessageID}`,
      promptKey: `${sessionID}:prompt`,
      status: "bound",
      confidence: "high",
      basis: "bound",
      candidates: [],
      bindingVersion: 1,
    },
    rank: 1,
  };
}

function toolCall(
  row: AllocationRow,
  step: MeasuredStepView,
  identity: McpIdentity = mcpIdentity(),
  extra: Partial<ToolAttributionRecord> = {},
): ToolAttributionRecord {
  return {
    callID: row.callID,
    sessionID: step.sessionID,
    assistantMessageID: step.assistantMessageID,
    stepKey: step.stepKey,
    promptKey: `${step.sessionID}:prompt`,
    promptConfidence: "high",
    promptBasis: "bound",
    toolName: "tool.replay",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity,
    allocation: {
      classification: row.allocationClass,
      row,
      ...(row.reason !== undefined ? { reason: row.reason } : {}),
    },
    corrections: 0,
    ...extra,
  };
}

function baseDiagnostics(): SnapshotDiagnostics {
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

function baseInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [],
    calls: [],
    allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: { ...EMPTY_STATS },
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
    ledgerSnapshot: { sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0 },
    reconciliation: [],
    unavailableSteps: [],
    diagnostics: baseDiagnostics(),
    terminalEvidenceSessions: [],
    evictionRecords: [],
    ...overrides,
  };
}

function unavailableStep(
  basis: "conflict" | "malformed_authoritative_usage",
  sessionID: string,
  assistantMessageID: string,
  fingerprint = "1|10|0|0|0|0",
): UnavailableStepView {
  return {
    stepKey: `${sessionID}:${assistantMessageID}`,
    sessionID,
    assistantMessageID,
    rank: 1,
    reason: basis === "conflict" ? "conflicted_usage_unresolved" : "malformed_or_missing_tokens",
    conflictCount: basis === "conflict" ? 1 : 0,
    candidates: basis === "conflict"
      ? [{ seq: 2, aggregateID: sessionID, fingerprint, authority: "equal_seq" }]
      : [],
    basis,
  };
}

function codes(snapshot: ToolAttributionSnapshot): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function correlationSession(
  sessionID: string,
  extra: Partial<CorrelationSummarySession> = {},
): CorrelationSummarySession {
  return {
    sessionID,
    degraded: false,
    conflictSignals: 0,
    outOfOrderSignals: 0,
    expiredWithStep: 0,
    cancelledWithStep: 0,
    correctionsWithStep: 0,
    affectedStepKeys: [],
    truncated: false,
    saturated: false,
    ...extra,
  };
}

function correlationSummary(sessions: readonly CorrelationSummarySession[]): CorrelationSummary {
  return {
    sessions: sessions.slice(),
    gapSignals: 0,
    expiryBasisCounts: {},
    sessionsTruncated: false,
  };
}

function shuffledDiagnostics(
  diagnostics: SnapshotDiagnostics,
  mode: (values: readonly string[]) => string[],
): SnapshotDiagnostics {
  return {
    ...diagnostics,
    collection: { ...diagnostics.collection, errorKinds: mode(diagnostics.collection.errorKinds) },
    reconciliation: {
      ...diagnostics.reconciliation,
      negativeResidualSessions: mode(diagnostics.reconciliation.negativeResidualSessions),
      indeterminateSessions: mode(diagnostics.reconciliation.indeterminateSessions),
    },
    cleanup: { ...diagnostics.cleanup, failedStages: mode(diagnostics.cleanup.failedStages) },
    assistantFallback: {
      ...diagnostics.assistantFallback,
      availableSessions: mode(diagnostics.assistantFallback.availableSessions),
      unavailableSessions: mode(diagnostics.assistantFallback.unavailableSessions),
    },
  };
}

// ---------------------------------------------------------------------------
// 4C-A-01 … 4C-A-06 — allocation engine [I]
// ---------------------------------------------------------------------------

test("4C-A-01 shuffled byte identity: one step, five mixed calls, reverse plus three interleavings [I]", () => {
  const calls = [
    allocCall("e", 10, 1),
    allocCall("d", undefined, 2),
    allocCall("c", 7, 3, { eligible: false }),
    allocCall("b", 9, 4, { codemode: true }),
    allocCall("a", 4, 5),
  ];
  const base = allocateStepOutput(allocInput(37, calls));
  const permutations = [
    reversed(calls),
    shuffled(calls, 101),
    shuffled(calls, 202),
    shuffled(calls, 303),
  ];
  for (const [index, permutation] of permutations.entries()) {
    const replay = allocateStepOutput(allocInput(37, permutation));
    assert.equal(JSON.stringify(replay), JSON.stringify(base), `permutation ${index} byte identity`);
  }
  assert.deepEqual(base.rows.map((item) => item.callID), ["a", "b", "c", "d", "e"], "rows callID-sorted");
  assert.deepEqual(base.reasons, [...base.reasons].sort(), "reasons sorted");
  assert.equal(new Set(base.reasons).size, base.reasons.length, "reasons deduped");
  assertConserved(base, 37);
});

test("4C-A-02 equal-weight tie-break: residual callIDs stable under shuffle, a before z [I]", () => {
  const calls = [allocCall("z", 10, 1), allocCall("m", 10, 2), allocCall("a", 10, 3)];
  const base = allocateStepOutput(allocInput(5, calls));
  // Floors 1/1/1 = 3; two residual tokens go to the two lowest callIDs.
  assert.equal(rowOf(base, "a").allocated, 2);
  assert.equal(rowOf(base, "m").allocated, 2);
  assert.equal(rowOf(base, "z").allocated, 1);
  assert.equal(base.allocated, 5);
  assert.equal(base.unallocated, 0);

  for (const seed of [11, 22, 33]) {
    const permutation = shuffled(calls, seed).map((call, index) => ({ ...call, ordinal: 100 + index }));
    const replay = allocateStepOutput(allocInput(5, permutation));
    assert.equal(JSON.stringify(replay), JSON.stringify(base), "ordinal leg unreachable under tie");
  }
  assertConserved(base, 5);
});

function canonicalProjection(result: AllocationResult): unknown {
  return {
    stepKey: result.stepKey,
    output: result.output,
    rows: result.rows.map((item) => ({
      callID: item.callID,
      allocated: item.allocated,
      eligible: item.eligible,
      weight: item.weight,
      allocationClass: item.allocationClass,
    })),
    allocated: result.allocated,
    unallocated: result.unallocated,
    status: result.status,
    method: result.method,
  };
}

function reasonMultiset(result: AllocationResult): string[] {
  return [...result.reasons, ...result.rows.flatMap((item) => (item.reason === undefined ? [] : [item.reason]))].sort();
}

test("4C-A-03 duplicate callID canonicalization: canonical projection byte identity, one dedup reason [I]", () => {
  const low = allocCall("dup", 10, 1);
  const high = allocCall("dup", 999, 9);
  const other = allocCall("b", 10, 2);
  const orders = [
    [low, high, other],
    [other, high, low],
    [high, other, low],
    shuffled([low, high, other], 404),
  ];
  const base = allocateStepOutput(allocInput(20, orders[0]));
  for (const order of orders) {
    const replay = allocateStepOutput(allocInput(20, order));
    assert.equal(JSON.stringify(canonicalProjection(replay)), JSON.stringify(canonicalProjection(base)));
    assert.deepEqual(reasonMultiset(replay), reasonMultiset(base), "raw reason order is a sorted multiset [O]");
    assert.equal(replay.reasons.filter((reason) => reason === "duplicate_call_id_deduped").length, 1);
    assert.equal(rowOf(replay, "dup").weight, 10, "lowest ordinal wins");
    assert.equal(rowOf(replay, "dup").allocated, 10);
    assertConserved(replay, 20);
  }

  // Equal-ordinal collisions with identical fields: canonical projection is unchanged.
  const twin = allocCall("dup", 10, 1);
  const twinReplay = allocateStepOutput(allocInput(20, [other, twin, low]));
  assert.equal(JSON.stringify(canonicalProjection(twinReplay)), JSON.stringify(canonicalProjection(base)));
  assert.equal(twinReplay.rows.filter((item) => item.callID === "dup").length, 1);
  assert.equal(twinReplay.reasons.filter((reason) => reason === "duplicate_call_id_deduped").length, 1);
});

test("4C-A-04 class rule: eligible, null-weight, ineligible, nested and invalid-weight rows under shuffle [I]", () => {
  const calls = [
    allocCall("a", 5, 1),
    allocCall("b", undefined, 2),
    allocCall("c", 100, 3, { eligible: false }),
    allocCall("d", 100, 4, { codemode: true }),
    allocCall("e", -1, 5),
  ];
  const base = allocateStepOutput(allocInput(10, calls));
  assert.equal(rowOf(base, "a").allocationClass, "estimated");
  assert.equal(rowOf(base, "b").reason, "weight_unavailable");
  assert.equal(rowOf(base, "c").reason, "ineligible_call");
  assert.equal(rowOf(base, "d").reason, "nested_codemode_not_model_emitted", "nested reason has precedence");
  assert.equal(rowOf(base, "e").reason, "weight_unavailable");
  for (const callID of ["b", "c", "d", "e"]) {
    assert.equal(rowOf(base, callID).allocationClass, "unavailable");
    assert.equal(rowOf(base, callID).allocated, 0);
  }
  assert.deepEqual(base.rows.map((item) => item.callID), ["a", "b", "c", "d", "e"]);
  for (const seed of [505, 606, 707]) {
    assert.equal(
      JSON.stringify(allocateStepOutput(allocInput(10, shuffled(calls, seed)))),
      JSON.stringify(base),
    );
  }
  assertConserved(base, 10);
});

test("4C-A-05 WIDTH conservation: A84, B null, C ineligible, D nested, output100 [I]", () => {
  const calls = [
    allocCall("A", 84, 1),
    allocCall("B", undefined, 2),
    allocCall("C", 1000, 3, { eligible: false }),
    allocCall("D", 1000, 4, { codemode: true }),
  ];
  const base = allocateStepOutput(allocInput(100, calls));
  assert.equal(WIDTH, 16);
  assert.equal(rowOf(base, "A").allocated, 84);
  assert.equal(rowOf(base, "B").allocated, 0);
  assert.equal(rowOf(base, "B").weight, null);
  assert.equal(rowOf(base, "C").allocated, 0);
  assert.equal(rowOf(base, "D").allocated, 0);
  assert.equal(base.allocated, 84);
  assert.equal(base.unallocated, 16, "nominal WIDTH share is never redistributed");
  for (const permutation of [reversed(calls), shuffled(calls, 808), shuffled(calls, 909)]) {
    const replay = allocateStepOutput(allocInput(100, permutation));
    assert.equal(JSON.stringify(replay), JSON.stringify(base));
    assertConserved(replay, 100);
  }
});

test("4C-A-06 deterministic reason codes: invalid output, missing callID, bad identity under shuffle [I]", () => {
  const good = allocCall("a", 10, 1);
  const nullWeight = allocCall("b", undefined, 2);
  const emptyCall = { callID: "", ordinal: 3, eligible: true, codemode: false, weight: 10 };
  const cases: Array<{ label: string; input: AllocationInput; status: AllocationResult["status"] }> = [
    {
      label: "invalid output",
      input: allocInput(-1, [good, nullWeight]),
      status: "unavailable",
    },
    {
      label: "missing callID",
      input: allocInput(10, [good, emptyCall]),
      status: "incomplete",
    },
    {
      label: "bad identity",
      input: {
        ...allocInput(10, [good, nullWeight]),
        sessionID: undefined as unknown as string,
        assistantMessageID: undefined as unknown as string,
      },
      status: "incomplete",
    },
  ];
  for (const testCase of cases) {
    const base = allocateStepOutput(testCase.input);
    assert.equal(base.status, testCase.status, testCase.label);
    assert.deepEqual(base.reasons, [...base.reasons].sort(), testCase.label);
    assert.equal(new Set(base.reasons).size, base.reasons.length, testCase.label);
    for (const reason of base.reasons) assert.ok(CLOSED_STEP_REASONS.has(reason));
    for (const seed of [111, 222, 333]) {
      const replay = allocateStepOutput({ ...testCase.input, calls: shuffled(testCase.input.calls, seed) });
      assert.equal(JSON.stringify(replay), JSON.stringify(base), `${testCase.label} byte identity`);
    }
  }
  assert.deepEqual(
    allocateStepOutput(cases[0].input).reasons,
    ["invalid_step_output", "weight_unavailable"],
  );
  assert.ok(allocateStepOutput(cases[1].input).reasons.includes("missing_call_id"));
  assert.ok(allocateStepOutput(cases[2].input).reasons.includes("invalid_step_identity"));
});

// ---------------------------------------------------------------------------
// 4C-A-07 … 4C-A-09 — serializer [I]
// ---------------------------------------------------------------------------

function permutedValue(value: unknown, seed: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return shuffled(value.map((item) => permutedValue(item, seed)), seed + 1);
  const record = value as Record<string, unknown>;
  const entries = shuffled(Object.entries(record), seed + 2);
  const result: Record<string, unknown> = {};
  for (const [key, item] of entries) result[key] = permutedValue(item, seed + 3);
  return result;
}

test("4C-A-07 serializer canonical: 100 key/array permutations yield identical WeightMeasurement [I]", () => {
  const decoded = {
    z: 1,
    a: [SENTINEL, "bb"],
    m: { q: true, b: null },
    k: { nested: ["pp", "qq"] },
  };
  const base = measureWeight(NAME, decoded);
  assert.equal(base.ok, true);
  assert.equal(base.bytes, base.nameBytes! + base.argBytes! + WIDTH, "bytes=name+arg+16");
  assert.ok(base.argBytes! > 0, "structural byte proxy measured the decoded object");
  assert.ok(!JSON.stringify(base).includes(SENTINEL), "no content emitted");
  for (let index = 0; index < 100; index += 1) {
    const result = measureWeight(NAME, permutedValue(decoded, index + 1));
    assert.deepEqual(result, base, `permutation ${index} is byte-identical`);
    assert.equal(JSON.stringify(result), JSON.stringify(base));
  }
});

test("4C-A-08 serializer fail-closed: cycles, getters, toJSON and depth33 under shuffled hostile inputs [I]", () => {
  const counters = { getter: 0, toJSON: 0, method: 0 };
  const cyclic: Record<string, unknown> = { a: 1 };
  cyclic.self = cyclic;
  const cyclicArray: unknown[] = [1];
  cyclicArray.push(cyclicArray);
  const withGetter = Object.defineProperty({}, "a", {
    enumerable: true,
    get(): string { counters.getter += 1; return SENTINEL; },
  });
  const withToJSON = {
    a: 1,
    toJSON(): unknown { counters.toJSON += 1; return { leak: SENTINEL }; },
  };
  class Hostile {
    public a = 1;
    public valueOf(): number { counters.method += 1; return 42; }
  }
  const deep: unknown = (() => {
    let value: unknown = {};
    for (let index = 0; index <= MAX_DEPTH; index += 1) value = { a: value };
    return value;
  })();
  const hostile: unknown[] = [
    cyclic,
    cyclicArray,
    withGetter,
    withToJSON,
    deep,
    1n,
    Symbol(SENTINEL),
    (): string => SENTINEL,
    new Map([[SENTINEL, 1]]),
    new Set([SENTINEL]),
    [1, , 3],
    Hostile ? new Hostile() : {},
    new Proxy({}, { ownKeys(): string[] { throw new Error(SENTINEL); } }),
  ];
  const orders = [hostile, reversed(hostile), shuffled(hostile, 1212), shuffled(hostile, 1313)];
  for (const order of orders) {
    for (const input of order) {
      let result!: ReturnType<typeof measureWeight>;
      assert.doesNotThrow(() => { result = measureWeight(NAME, input); });
      assert.equal(result.ok, false);
      assert.equal(result.reason, "arg_serialization_failed");
      assert.ok(CLOSED_SERIALIZER_REASONS.has(result.reason ?? ""));
      assert.ok(!JSON.stringify(result).includes(SENTINEL), "no user content emitted");
      assert.equal(typeof JSON.stringify(result), "string");
    }
  }
  assert.equal(counters.getter, 0, "getter never invoked");
  assert.equal(counters.toJSON, 0, "toJSON never invoked");
  assert.equal(counters.method, 0, "prototype method never invoked");
});

test("4C-A-09 gate1 byte count: production serializer equals frozen fixture serializer [I]", () => {
  const cycle: Record<string, unknown> = { a: 1 };
  cycle.self = cycle;
  const inputs: Array<[unknown, unknown]> = [
    [NAME, undefined],
    [NAME, null],
    [NAME, 0],
    [NAME, "é中😀"],
    [NAME, { b: 2, a: [1, "x", null] }],
    [NAME, { z: 1, a: { y: 2, b: 3 } }],
    [NAME, [SENTINEL, "bb"]],
    [NAME, cycle],
    [NAME, { a: 1n }],
    [NAME, new Map([[SENTINEL, 1]])],
    [undefined, { a: 1 }],
  ];
  for (const [name, input] of inputs) {
    const production = measureWeight(name, input);
    const fixture = measureWeightFixture(name, input);
    assert.deepEqual(production, fixture, `fixture/production divergence for ${String(name)}`);
    assert.equal(JSON.stringify(production), JSON.stringify(fixture));
    if (production.reason !== undefined) {
      assert.ok(CLOSED_SERIALIZER_REASONS.has(production.reason));
    }
    assert.ok(!JSON.stringify(production).includes(SENTINEL), "no content emitted");
  }
});

// ---------------------------------------------------------------------------
// 4C-A-10 … 4C-A-14 — snapshot builder [I]
// ---------------------------------------------------------------------------

function richSnapshotInput(): SnapshotInput {
  const stepA = measuredStep("sesA", "msgA", 30);
  const stepB = measuredStep("sesB", "msgB", 20);
  const resultA = allocateStepOutput(allocInput(30, [allocCall("c1", 10, 1), allocCall("c2", 20, 2)], {
    stepKey: stepA.stepKey, sessionID: stepA.sessionID, assistantMessageID: stepA.assistantMessageID,
  }));
  const resultB = allocateStepOutput(allocInput(20, [allocCall("c3", 20, 1)], {
    stepKey: stepB.stepKey, sessionID: stepB.sessionID, assistantMessageID: stepB.assistantMessageID,
  }));
  const diagnostics = baseDiagnostics();
  diagnostics.collection.errorKinds = ["b", "a"];
  diagnostics.cleanup.failedStages = ["z", "a"];
  diagnostics.reconciliation.negativeResidualSessions = ["sesB", "sesA"];
  diagnostics.reconciliation.indeterminateSessions = ["sesB", "sesA"];
  diagnostics.assistantFallback.availableSessions = ["sesA"];
  diagnostics.assistantFallback.unavailableSessions = ["sesB"];
  return baseInput({
    steps: [stepA, stepB],
    calls: [
      toolCall(resultA.rows[0], stepA),
      toolCall(resultA.rows[1], stepA, mcpIdentity("srv.second")),
      toolCall(resultB.rows[0], stepB, nativeIdentity()),
    ],
    allocationResults: [resultA, resultB],
    unavailableSteps: [
      unavailableStep("conflict", "sesC", "msgC", "2|30|0|0|0|0"),
      unavailableStep("malformed_authoritative_usage", "sesD", "msgD"),
    ],
    evictionRecords: [
      { sessionID: "sesA", callID: "c1", basis: "tool:capacity" },
      { sessionID: "sesB", callID: "c3", basis: "tool:age" },
    ],
    diagnostics,
    terminalEvidenceSessions: ["sesE", "sesA"],
  });
}

test("4C-A-10 shuffled signals: calls, evictions, unavailable steps and diagnostics arrays [I]", () => {
  const base = buildAttributionSnapshot(richSnapshotInput());
  assertSnapshotV2(base);
  const baseline = JSON.stringify(base);
  const permutations: SnapshotInput[] = [];
  const modes: Array<<T>(values: readonly T[]) => T[]> = [
    reversed,
    (values) => shuffled(values, 1414),
  ];
  for (const mode of modes) {
    const input = richSnapshotInput();
    input.calls = mode(input.calls);
    input.evictionRecords = mode(input.evictionRecords);
    input.unavailableSteps = mode(input.unavailableSteps);
    input.terminalEvidenceSessions = mode(input.terminalEvidenceSessions);
    input.diagnostics = shuffledDiagnostics(input.diagnostics, mode);
    permutations.push(input);
  }
  // Paired permutation of steps and allocation results keeps stepKey lookup dominant.
  const pairs = [
    { step: richSnapshotInput().steps[0], result: richSnapshotInput().allocationResults[0] },
    { step: richSnapshotInput().steps[1], result: richSnapshotInput().allocationResults[1] },
  ];
  for (const paired of [reversed(pairs), shuffled(pairs, 1515)]) {
    const input = richSnapshotInput();
    input.steps = paired.map((item) => item.step);
    input.allocationResults = paired.map((item) => item.result);
    permutations.push(input);
  }
  for (const [index, input] of permutations.entries()) {
    const replay = buildAttributionSnapshot(input);
    assertSnapshotV2(replay);
    assert.equal(JSON.stringify(replay), baseline, `signal permutation ${index} byte identity`);
    assert.deepEqual(codes(replay), [...codes(replay)].sort(), "reasons sorted");
    for (const step of replay.measuredSteps) {
      assert.equal(step.conservation.allocated + step.conservation.unallocated, step.measuredOutput);
    }
  }
});

test("4C-A-11 one-code-one-cause: four allocation_incomplete sources merge to one sorted code [I]", () => {
  const sessions = ["sesA", "sesB", "sesC", "sesD"];
  const steps = sessions.map((session) => measuredStep(session, "msg1", 10));
  const results = steps.map((step, index) => {
    const result = allocateStepOutput(allocInput(10, [allocCall(`c${index}`, 10, 1)], {
      stepKey: step.stepKey, sessionID: step.sessionID, assistantMessageID: step.assistantMessageID,
    }));
    return index === 0
      ? { ...result, status: "incomplete" as const, unallocated: 10, allocated: 0, reasons: ["allocation_incomplete"] }
      : result;
  });
  const calls = steps.map((step, index) => {
    const overrides: Partial<ToolAttributionRecord> = {};
    if (index === 1) {
      overrides.lifecycle = "MISSING_AFTER";
      overrides.semanticOutcome = "unavailable";
      overrides.reason = "finalize_flush_no_terminal_observation";
      overrides.evidence = ["finalize"];
    }
    if (index === 2) {
      overrides.lifecycle = "INTERRUPTED";
      overrides.allocation = { classification: "estimated", row: results[2].rows[0] };
    }
    return toolCall(results[index].rows[0], step, mcpIdentity(), overrides);
  });
  const summary = correlationSummary([
    correlationSession("sesD", { expiredWithStep: 1 }),
  ]);
  const diagnostics = { ...baseDiagnostics(), correlation: summary };
  const input = baseInput({ steps, calls, allocationResults: results, diagnostics });

  const base = buildAttributionSnapshot(input);
  assertSnapshotV2(base);
  assert.deepEqual(codes(base), ["allocation_incomplete"]);
  assert.deepEqual(base.finalityReasons[0].sessions, sessions.slice().sort());

  for (const seed of [1616, 1717, 1818]) {
    const replayInput = baseInput({
      steps: shuffled(steps, seed),
      calls: shuffled(calls, seed),
      allocationResults: shuffled(results, seed),
      diagnostics: { ...diagnostics, correlation: correlationSummary(shuffled(summary.sessions, seed)) },
    });
    const replay = buildAttributionSnapshot(replayInput);
    assertSnapshotV2(replay);
    assert.equal(JSON.stringify(replay.finalityReasons), JSON.stringify(base.finalityReasons));
    assert.deepEqual(codes(replay), ["allocation_incomplete"]);
  }
});

function twoStepInput(): SnapshotInput {
  const stepA = measuredStep("sesA", "msgA", 12);
  const stepB = measuredStep("sesB", "msgB", 7);
  const resultA = allocateStepOutput(allocInput(12, [allocCall("c1", 12, 1)], {
    stepKey: stepA.stepKey, sessionID: stepA.sessionID, assistantMessageID: stepA.assistantMessageID,
  }));
  const resultB = allocateStepOutput(allocInput(7, [allocCall("c2", 7, 1)], {
    stepKey: stepB.stepKey, sessionID: stepB.sessionID, assistantMessageID: stepB.assistantMessageID,
  }));
  return baseInput({
    steps: [stepA, stepB],
    calls: [toolCall(resultA.rows[0], stepA), toolCall(resultB.rows[0], stepB)],
    allocationResults: [resultA, resultB],
  });
}

test("4C-A-12 builder step permutation: paired and steps-only permutations are byte-identical [I]", () => {
  const base = buildAttributionSnapshot(twoStepInput());
  assertSnapshotV2(base);
  const baseline = JSON.stringify(base);
  const pairs = [
    { step: twoStepInput().steps[0], result: twoStepInput().allocationResults[0] },
    { step: twoStepInput().steps[1], result: twoStepInput().allocationResults[1] },
  ];
  const variants: SnapshotInput[] = [];
  for (const paired of [reversed(pairs), shuffled(pairs, 1919)]) {
    const input = twoStepInput();
    input.steps = paired.map((item) => item.step);
    input.allocationResults = paired.map((item) => item.result);
    variants.push(input);
  }
  // Steps alone: stepKey lookup dominates the index-paired fallback.
  for (const stepOrder of [reversed(twoStepInput().steps), shuffled(twoStepInput().steps, 2020)]) {
    const input = twoStepInput();
    input.steps = stepOrder;
    variants.push(input);
  }
  // Results alone with a mismatched index pairing: still stepKey-dominant.
  const mismatched = twoStepInput();
  mismatched.allocationResults = reversed(mismatched.allocationResults);
  variants.push(mismatched);

  for (const [index, input] of variants.entries()) {
    const replay = buildAttributionSnapshot(input);
    assertSnapshotV2(replay);
    assert.equal(JSON.stringify(replay), baseline, `step permutation ${index} byte identity`);
  }
  assert.deepEqual(base.measuredSteps.map((step) => step.stepKey), ["sesA:msgA", "sesB:msgB"]);
});

test("4C-A-13 unavailable steps: conflict and malformed shuffle to byte-identical sorted output [I]", () => {
  const steps = [
    unavailableStep("conflict", "sesC", "msgC", "3|40|0|0|0|0"),
    unavailableStep("malformed_authoritative_usage", "sesD", "msgD"),
    unavailableStep("conflict", "sesA", "msgA", "4|50|0|0|0|0"),
    unavailableStep("malformed_authoritative_usage", "sesB", "msgB"),
  ];
  const input = baseInput({ unavailableSteps: steps, unavailableStepTotal: 4 });
  const base = buildAttributionSnapshot(input);
  assertSnapshotV2(base);
  const baseline = JSON.stringify(base);
  assert.deepEqual(
    base.unavailableSteps.map((step) => step.stepKey),
    ["sesA:msgA", "sesB:msgB", "sesC:msgC", "sesD:msgD"],
    "sorted output",
  );
  for (const order of [reversed(steps), shuffled(steps, 2121), shuffled(steps, 2222)]) {
    const replay = buildAttributionSnapshot(baseInput({ unavailableSteps: order, unavailableStepTotal: 4 }));
    assertSnapshotV2(replay);
    assert.equal(JSON.stringify(replay), baseline);
    const measuredKeys = new Set(replay.measuredSteps.map((step) => step.stepKey));
    for (const step of replay.unavailableSteps) {
      assert.ok(!measuredKeys.has(step.stepKey), "measured/unavailable disjoint");
      assert.ok(step.candidates.length <= 16);
    }
  }
});

test("4C-A-14 rollup class filter: estimated, unavailable, ineligible and non-MCP rows under shuffle [I]", () => {
  const step = measuredStep("sesA", "msgA", 100);
  const rows: AllocationRow[] = [
    { callID: "m1", allocated: 60, eligible: true, weight: 60, allocationClass: "estimated" },
    { callID: "n1", allocated: 40, eligible: true, weight: 40, allocationClass: "estimated" },
    { callID: "u1", allocated: 0, eligible: true, weight: null, allocationClass: "unavailable", reason: "weight_unavailable" },
    { callID: "i1", allocated: 0, eligible: false, weight: 40, allocationClass: "unavailable", reason: "ineligible_call" },
  ];
  const result: AllocationResult = {
    stepKey: step.stepKey,
    output: 100,
    rows,
    allocated: 100,
    unallocated: 0,
    status: "final",
    method: "output_weight_largest_remainder_v1",
    reasons: [],
  };
  assertConserved(result, 100);
  const calls = [
    toolCall(rows[0], step, mcpIdentity()),
    toolCall(rows[1], step, nativeIdentity()),
    toolCall(rows[2], step, mcpIdentity("srv.unavailable")),
    toolCall(rows[3], step, mcpIdentity("srv.ineligible")),
  ];
  const build = (order: readonly ToolAttributionRecord[]): ToolAttributionSnapshot => {
    const snapshot = buildAttributionSnapshot(baseInput({
      steps: [step],
      calls: order.slice(),
      allocationResults: [result],
    }));
    assertSnapshotV2(snapshot);
    return snapshot;
  };
  const base = build(calls);
  assert.deepEqual(base.mcpRollups, [{
    serverKey: "srv.replay",
    sourceClass: "mcp_resolved",
    allocated: 60,
    calls: 1,
    minConfidence: "high",
    unresolved: false,
  }], "only the estimated MCP row contributes");
  assert.equal(base.measuredSteps[0].conservation.allocated + base.measuredSteps[0].conservation.unallocated, 100);
  for (const order of [reversed(calls), shuffled(calls, 2323), shuffled(calls, 2424)]) {
    assert.equal(JSON.stringify(build(order)), JSON.stringify(base));
  }
});

// ---------------------------------------------------------------------------
// 4C-A-15 — deferred [O] rollup duplicate-pair ordering
// ---------------------------------------------------------------------------

test("4C-A-15 F4C-11 deferral: duplicate pair differing allocated asserts bounds, not byte identity [O]", () => {
  const low: ScopedRollupInput = {
    sessionID: "sesA",
    callID: "dup",
    identity: mcpIdentity(),
    allocated: 3,
    eligible: true,
  };
  const high: ScopedRollupInput = { ...low, allocated: 30 };
  const forward = rollupMcpScoped([low, high]);
  const reverse = rollupMcpScoped([high, low]);

  for (const result of [forward, reverse]) {
    assert.equal(result.length, 1, "MCP-only, one session-scoped bucket");
    assert.equal(result[0].calls, 1, "first occurrence dedupes the pair");
    assert.ok(result[0].allocated === 3 || result[0].allocated === 30, "closed bound, no fabricated tokens");
    assert.equal(result[0].serverKey, "srv.replay");
    assert.equal(result[0].sourceClass, "mcp_resolved");
    assert.equal(result[0].unresolved, false);
    assert.ok(!(result[0].unresolved && result[0].minConfidence === "high"));
    assert.equal(result[0].minConfidence, "high");
  }
  assert.equal(forward[0].allocated, 3, "forward first occurrence");
  assert.equal(reverse[0].allocated, 30, "reverse first occurrence");
  assert.notDeepEqual(forward, reverse, "first-occurrence order is [O]/deferred, not an invariant");
});

// ---------------------------------------------------------------------------
// 4C-A-16 — timestamp metadata [A]
// ---------------------------------------------------------------------------

const TIME_KEYS = ["created", "at", "refreshedAt", "timestamp", "timeCompleted"];

function collectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      collectKeys(item, out);
    }
  }
  return out;
}

test("4C-A-16 timestamp variants: no timestamp field, reasons unchanged [A]", () => {
  const input = twoStepInput();
  const base = buildAttributionSnapshot(input);
  assertSnapshotV2(base);
  const baseline = JSON.stringify(base);

  for (const key of TIME_KEYS) {
    assert.ok(!collectKeys(input).has(key), `SnapshotInput has no ${key} authority field`);
    assert.ok(!collectKeys(base).has(key), `snapshot emits no ${key} field`);
  }
  assert.equal(base.schemaVersion, 2);
  assert.equal(base.targetVersion, "2.4.1");

  // Injection attempts into unused input positions are metadata, never authority.
  for (const created of [0, 1, 1_000_000]) {
    const variant = {
      ...input,
      created,
      at: created,
      registry: { ...input.registry, created, at: created },
      reconciliation: [{ ...MINIMAL_RECONCILIATION, reasons: [SENTINEL] }],
    } as SnapshotInput;
    const replay = buildAttributionSnapshot(variant);
    assertSnapshotV2(replay);
    assert.equal(JSON.stringify(replay), baseline, "timestamp variants never change the snapshot");
    assert.deepEqual(codes(replay), codes(base));
    assert.ok(!JSON.stringify(replay).includes(SENTINEL), "unused reconciliation content is not emitted");
  }
});

const MINIMAL_RECONCILIATION = {
  sessionID: "sesA",
  verdict: "consistent_diagnostic" as const,
  C: { value: null, label: "unavailable" as const, source: { kind: "snapshot" as const } },
  P: { value: 0, label: "measured" as const, source: { kind: "snapshot" as const } },
  F: { value: 0, label: "measured" as const, source: { kind: "snapshot" as const } },
  A: { value: 0, label: "measured" as const, source: { kind: "snapshot" as const } },
  residual: { value: 0, label: "unavailable" as const, source: { kind: "derived" as const } },
  reasons: [] as string[],
  disjointness: { additiveSet: "enforced" as const, subsetOfC: "unproven" as const },
};

// ---------------------------------------------------------------------------
// 4C-A-17 / 4C-A-18 — conservation and F-09/F-10 unattributedOutput
// ---------------------------------------------------------------------------

test("4C-A-17 conservation with measured, unavailable and fallback/orphan step [I]", () => {
  const measured1 = measuredStep("sesA", "msgA", 100);
  const measured2 = measuredStep("sesB", "msgB", 20);
  // The orphan step stays at index >= allocationResults.length so the builder
  // legitimately uses its unavailable fallback allocation.
  const orphan = measuredStep("sesC", "msgC", 40);
  const result1 = allocateStepOutput(allocInput(100, [allocCall("c1", 84, 1), allocCall("c2", undefined, 2)], {
    stepKey: measured1.stepKey, sessionID: measured1.sessionID, assistantMessageID: measured1.assistantMessageID,
  }));
  const result2 = allocateStepOutput(allocInput(20, [allocCall("c3", 20, 1)], {
    stepKey: measured2.stepKey, sessionID: measured2.sessionID, assistantMessageID: measured2.assistantMessageID,
  }));
  assert.equal(result1.unallocated, 16);
  assert.equal(result2.unallocated, 0);
  const calls = [
    toolCall(result1.rows[0], measured1),
    toolCall(result1.rows[1], measured1),
    toolCall(result2.rows[0], measured2),
    toolCall({ callID: "c4", allocated: 0, eligible: true, weight: null, allocationClass: "unavailable" }, orphan),
  ];
  const build = (
    swapMeasured: boolean,
    callOrder: readonly ToolAttributionRecord[],
  ): ToolAttributionSnapshot => {
    const first = swapMeasured
      ? { step: measured2, result: result2 }
      : { step: measured1, result: result1 };
    const second = swapMeasured
      ? { step: measured1, result: result1 }
      : { step: measured2, result: result2 };
    const snapshot = buildAttributionSnapshot(baseInput({
      steps: [first.step, second.step, orphan],
      calls: callOrder.slice(),
      allocationResults: [first.result, second.result],
    }));
    assertSnapshotV2(snapshot);
    return snapshot;
  };
  const base = build(false, calls);
  const reversedOrder = build(true, reversed(calls));
  const shuffledOrder = build(true, shuffled(calls, 2525));

  for (const snapshot of [base, reversedOrder, shuffledOrder]) {
    for (const step of snapshot.measuredSteps) {
      assert.equal(
        step.conservation.allocated + step.conservation.unallocated,
        step.measuredOutput,
        "per-step conservation",
      );
      assert.equal(step.conservation.equalsOutput, true);
    }
  }
  assert.equal(reversedOrder.unattributedOutput, base.unattributedOutput, "unattributedOutput stable under permutation");
  assert.equal(shuffledOrder.unattributedOutput, base.unattributedOutput, "unattributedOutput stable under permutation");
  assert.equal(base.unattributedOutput, 56, "unavailable share plus fallback/orphan output is reported");

  // F-09: aggregate identity must include fallback/orphan allocations too.
  const perStepTotal = base.measuredSteps.reduce(
    (sum, step) => sum + step.conservation.unallocated,
    0,
  );
  assert.equal(perStepTotal, 56);
  assert.equal(base.unattributedOutput, perStepTotal, "F-09 aggregate conservation includes fallback/orphan output");
});

function fractionalResult(
  step: MeasuredStepView,
  callID: string,
  allocated: number,
  unallocated: number,
): AllocationResult {
  return {
    stepKey: step.stepKey,
    output: allocated + unallocated,
    rows: [{
      callID,
      allocated,
      eligible: true,
      weight: Math.round(allocated * 100),
      allocationClass: "estimated",
    }],
    allocated,
    unallocated,
    status: "final",
    method: "output_weight_largest_remainder_v1",
    reasons: [],
  };
}

test("4C-A-18 end-to-end null-weight availability and F-10 fractional replay [I]", () => {
  const step = measuredStep("sesA", "msgA", 100);
  const result = allocateStepOutput(allocInput(100, [allocCall("A", undefined, 1), allocCall("B", 20, 2)], {
    stepKey: step.stepKey, sessionID: step.sessionID, assistantMessageID: step.assistantMessageID,
  }));
  const calls = [
    toolCall(result.rows[0], step),
    toolCall(result.rows[1], step),
  ];
  const build = (order: readonly ToolAttributionRecord[]): ToolAttributionSnapshot => {
    const snapshot = buildAttributionSnapshot(baseInput({
      steps: [step],
      calls: order.slice(),
      allocationResults: [result],
    }));
    assertSnapshotV2(snapshot);
    return snapshot;
  };
  const base = build(calls);
  assert.equal(JSON.stringify(build(reversed(calls))), JSON.stringify(base));
  assert.equal(JSON.stringify(build(shuffled(calls, 2727))), JSON.stringify(base));
  const toolCalls = base.measuredSteps[0].toolCalls;
  assert.equal(rowOf(result, "A").allocated, 0);
  assert.equal(toolCalls[0].callID, "A");
  assert.equal(toolCalls[0].allocation.classification, "unavailable");
  assert.equal(toolCalls[0].allocation.row?.allocated, 0);
  assert.equal(toolCalls[1].callID, "B");
  assert.equal(toolCalls[1].allocation.row?.allocated, 55);
  assert.deepEqual(base.mcpRollups, [{
    serverKey: "srv.replay",
    sourceClass: "mcp_resolved",
    allocated: 55,
    calls: 1,
    minConfidence: "high",
    unresolved: false,
  }], "unavailable rows excluded from rollup");
  assert.equal(base.measuredSteps[0].conservation.allocated + base.measuredSteps[0].conservation.unallocated, 100);

  // F-10: fractional unallocated values must not depend on reducer order.
  const steps = ["a", "b", "c"].map((name) => measuredStep(`ses${name}`, `msg${name}`, 1));
  const results = [
    fractionalResult(steps[0], "fa", 0.9, 0.1),
    fractionalResult(steps[1], "fb", 0.8, 0.2),
    fractionalResult(steps[2], "fc", 0.7, 0.3),
  ];
  const callsForFractions = steps.map((item, index) => toolCall(results[index].rows[0], item));
  const fractional = (order: readonly AllocationResult[]): ToolAttributionSnapshot => {
    const snapshot = buildAttributionSnapshot(baseInput({
      steps: steps.slice(),
      calls: callsForFractions.slice(),
      allocationResults: order.slice(),
    }));
    assertSnapshotV2(snapshot);
    return snapshot;
  };
  const forward = fractional(results);
  const reverse = fractional(reversed(results));
  for (const snapshot of [forward, reverse]) {
    for (const step of snapshot.measuredSteps) {
      assert.equal(
        step.conservation.allocated + step.conservation.unallocated,
        step.measuredOutput,
        "exact per-step conservation with fractional values",
      );
    }
  }
  assert.equal(forward.unattributedOutput, reverse.unattributedOutput, "F-10 stable unattributedOutput under permutation");
});

// ---------------------------------------------------------------------------
// 4C-A-19 — correlation summary producer order [O] / reasons [I]
// ---------------------------------------------------------------------------

test("4C-A-19 correlation summary: one correlation_degraded reason, byte-identical under session shuffle [O reasons I]", () => {
  const sessions = ["sesA", "sesB"];
  const steps = sessions.map((session) => measuredStep(session, "msg1", 5));
  const results = steps.map((step, index) => allocateStepOutput(allocInput(5, [allocCall(`c${index}`, 5, 1)], {
    stepKey: step.stepKey, sessionID: step.sessionID, assistantMessageID: step.assistantMessageID,
  })));
  const calls = steps.map((step, index) => toolCall(results[index].rows[0], step));
  const summarySessions = [
    correlationSession("sesA", { degraded: true, conflictSignals: 1, affectedStepKeys: [steps[0].stepKey] }),
    correlationSession("sesB", { degraded: true, outOfOrderSignals: 1, affectedStepKeys: [steps[1].stepKey] }),
  ];
  const forwardSummary = correlationSummary(summarySessions);
  const shuffledSummary = correlationSummary(reversed(summarySessions));
  assert.notDeepEqual(forwardSummary.sessions, shuffledSummary.sessions, "producer order is [O]");

  const expectedReasons = correlationFinalityReasons(forwardSummary, sessions);
  assert.deepEqual(expectedReasons, [{
    code: "correlation_degraded",
    sessions: ["sesA", "sesB"],
    detail: "collector_conflict",
  }], "exactly one correlation_degraded reason");
  assert.deepEqual(correlationFinalityReasons(shuffledSummary, reversed(sessions)), expectedReasons);

  const build = (summary: CorrelationSummary): ToolAttributionSnapshot => {
    const snapshot = buildAttributionSnapshot(baseInput({
      steps: steps.slice(),
      calls: calls.map((call) => ({ ...call })),
      allocationResults: results.slice(),
      diagnostics: { ...baseDiagnostics(), correlation: summary },
    }));
    assertSnapshotV2(snapshot);
    return snapshot;
  };
  const base = build(forwardSummary);
  const replay = build(shuffledSummary);
  assert.equal(JSON.stringify(replay.finalityReasons), JSON.stringify(base.finalityReasons));
  assert.deepEqual(codes(base), ["correlation_degraded"]);
  assert.equal(base.measuredSteps[0].conservation.allocated + base.measuredSteps[0].conservation.unallocated, 5);
  assert.equal(replay.measuredSteps[1].conservation.allocated + replay.measuredSteps[1].conservation.unallocated, 5);
});

// ---------------------------------------------------------------------------
// 4C-A-20 — privacy-safe replay [I]
// ---------------------------------------------------------------------------

test("4C-A-20 privacy replay: sentinel-bearing non-authoritative fields never emitted [I]", () => {
  // Serializer: content is reduced to integers and a closed reason.
  const serialized = measureWeight(NAME, { command: SENTINEL, nested: { value: SENTINEL } });
  assert.ok(!JSON.stringify(serialized).includes(SENTINEL));
  if (serialized.reason !== undefined) assert.ok(CLOSED_SERIALIZER_REASONS.has(serialized.reason));

  // Allocation: lifecycle metadata is never copied into a result row.
  const calls = [
    allocCall("p1", 10, 1, { lifecycle: SENTINEL }),
    allocCall("p2", 20, 2, { lifecycle: SENTINEL }),
  ];
  const result = allocateStepOutput(allocInput(30, calls));
  assertConserved(result, 30);
  assert.ok(!JSON.stringify(result).includes(SENTINEL));
  for (const order of [reversed(calls), shuffled(calls, 2828)]) {
    const replay = allocateStepOutput(allocInput(30, order));
    assert.equal(JSON.stringify(replay), JSON.stringify(result));
    assert.ok(!JSON.stringify(replay).includes(SENTINEL));
  }

  // Rollup: identity evidence/reason is not part of the emitted bucket shape.
  const identity = mcpIdentity();
  identity.reason = SENTINEL;
  identity.evidence = [SENTINEL];
  const rollupInputs: ScopedRollupInput[] = [
    { sessionID: "sesA", callID: "p1", identity, allocated: 10, eligible: true },
    { sessionID: "sesB", callID: "p2", identity, allocated: 20, eligible: true },
  ];
  const rollup = rollupMcpScoped(rollupInputs);
  assert.ok(!JSON.stringify(rollup).includes(SENTINEL));
  assert.equal(rollup.length, 1, "two session-scoped calls share one server bucket");
  assert.equal(rollup[0].calls, 2);
  assert.equal(rollup[0].allocated, 30);
  assert.equal(JSON.stringify(rollupMcpScoped(reversed(rollupInputs))), JSON.stringify(rollup));

  // Snapshot: unused reconciliation/registry positions carry the sentinel;
  // no emitted field is allowed to contain it under any permutation.
  const step = measuredStep("sesA", "msgA", 30);
  const base = buildAttributionSnapshot(baseInput({
    steps: [step],
    calls: [toolCall(result.rows[0], step), toolCall(result.rows[1], step)],
    allocationResults: [result],
    registry: { toolList: [SENTINEL], mcpList: { note: SENTINEL } },
    reconciliation: [{ ...MINIMAL_RECONCILIATION, reasons: [SENTINEL] }],
  }));
  assertSnapshotV2(base);
  assert.ok(!JSON.stringify(base).includes(SENTINEL), "no sentinel in snapshot");
  assert.deepEqual(codes(base), []);
  const snapshotCalls = [toolCall(result.rows[0], step), toolCall(result.rows[1], step)];
  for (const order of [reversed(snapshotCalls), shuffled(snapshotCalls, 2929)]) {
    const replay = buildAttributionSnapshot(baseInput({
      steps: [step],
      calls: order,
      allocationResults: [result],
      registry: { toolList: [SENTINEL], mcpList: { note: SENTINEL } },
      reconciliation: [{ ...MINIMAL_RECONCILIATION, reasons: [SENTINEL] }],
    }));
    assertSnapshotV2(replay);
    assert.equal(JSON.stringify(replay), JSON.stringify(base));
    assert.ok(!JSON.stringify(replay).includes(SENTINEL));
  }
});
