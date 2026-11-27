import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAttributionSnapshot,
  type SnapshotInput,
  type StepAttributionRecord,
  type ToolAttributionRecord,
  type UnavailableStepView,
} from "../src/report/index.ts";
import { createEvictionRecordStore, evictionFinalityReasons } from "../src/tools/eviction-records.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_1";
const STEP = "ses_1:msg_1";
const CALL = "call_1";

function tokens(output = 10) {
  return { input: 2, output, reasoning: 1, cache: { read: 0, write: 0 } };
}

function step(output = 10) {
  return {
    stepKey: STEP,
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    output,
    tokens: tokens(output),
    costUSD: 0.001,
    rank: 1 as const,
  };
}

function allocation(output = 10) {
  return {
    stepKey: STEP,
    output,
    rows: [{
      callID: CALL,
      allocated: output,
      eligible: true,
      weight: 20,
      allocationClass: "estimated" as const,
    }],
    allocated: output,
    unallocated: 0,
    status: "final" as const,
    method: "output_weight_largest_remainder_v1" as const,
    reasons: [],
  };
}

function call(overrides: Partial<ToolAttributionRecord> = {}): ToolAttributionRecord {
  return {
    callID: CALL,
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    stepKey: STEP,
    promptKey: "prompt_1",
    promptConfidence: "high",
    promptBasis: "singleton_active_in_turn",
    toolName: "shell",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: {
      identityKey: "native:shell",
      sourceClass: "native",
      serverKey: null,
      rawServerName: null,
      normalizedTool: "shell",
      resolution: "native",
      confidence: "high",
      evidence: [],
      candidates: [],
      collision: false,
    },
    allocation: {
      classification: "estimated",
      row: allocation().rows[0],
      reason: undefined,
    },
    corrections: 0,
    ...overrides,
  };
}

function unavailableStep(
  basis: UnavailableStepView["basis"],
  stepKey = basis === "conflict" ? "ses_1:msg_conflict" : "ses_1:msg_malformed",
): UnavailableStepView {
  return {
    stepKey,
    sessionID: SESSION,
    assistantMessageID: stepKey.split(":")[1] ?? "msg_1",
    rank: 1,
    reason: basis === "conflict" ? "conflicted_usage_unresolved" : "malformed_or_missing_tokens",
    conflictCount: basis === "conflict" ? 1 : 0,
    candidates: basis === "conflict"
      ? [{ seq: 2, aggregateID: SESSION, fingerprint: "1|100|0|0|0|0.1", authority: "equal_seq" }]
      : [],
    basis,
  };
}

function input(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [],
    calls: [],
    allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
    ledgerSnapshot: { sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0 },
    reconciliation: [],
    unavailableSteps: [],
    terminalEvidenceSessions: [],
    evictionRecords: [],
    diagnostics: {
      collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural", partialConsumption: false },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: { indeterminate: 0, consistent_diagnostic: 0, negative_residual: 0, missing_snapshot: 0, invalid_inputs: 0 },
        negativeResidualSessions: [], indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    },
    ...overrides,
  };
}

function codes(snapshot: ReturnType<typeof buildAttributionSnapshot>): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

test("X-01 eviction plus legitimate terminal evidence is never a legitimate empty session", () => {
  const snapshot = buildAttributionSnapshot(input({
    evictionRecords: [{ sessionID: SESSION, callID: CALL, basis: "tool:capacity" }],
    terminalEvidenceSessions: [SESSION],
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 1 },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["tool_call_capacity_eviction"]);
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, true);
});

test("X-02 malformed authoritative usage plus terminal evidence is non-final", () => {
  const snapshot = buildAttributionSnapshot(input({
    unavailableSteps: [unavailableStep("malformed_authoritative_usage")],
    unavailableStepTotal: 1,
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("authoritative_usage_unavailable"));
});

test("X-03 fallback failure with tool calls forces incomplete", () => {
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    diagnostics: {
      ...input().diagnostics,
      assistantFallback: { attempted: true, availableSessions: [], unavailableSessions: [SESSION] },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.ok(codes(snapshot).includes("assistant_fallback_unavailable"));
});

function correlationFixture() {
  return {
    sessions: [{
      sessionID: SESSION,
      degraded: false,
      conflictSignals: 1,
      outOfOrderSignals: 0,
      expiredWithStep: 0,
      cancelledWithStep: 0,
      correctionsWithStep: 0,
      affectedStepKeys: [STEP],
      truncated: false,
      saturated: false,
    }],
    gapSignals: 0,
    expiryBasisCounts: {},
    sessionsTruncated: false,
  };
}

test("X-04 correlation degradation with otherwise measured attribution", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    diagnostics: { ...diagnostics, correlation: correlationFixture() },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.ok(codes(snapshot).includes("correlation_degraded"));
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptConfidence, "low");
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptBasis, "correlation_degraded");
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 10);
  assert.equal(snapshot.measuredSteps[0].conservation.allocated + snapshot.measuredSteps[0].conservation.unallocated, 10);
});

test("X-12 degraded correlation and stale high-confidence binding", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call({ promptConfidence: "high", promptBasis: "singleton_active_in_turn" })],
    allocationResults: [allocation()],
    diagnostics: { ...diagnostics, correlation: correlationFixture() },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptKey, "prompt_1");
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptConfidence, "low");
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].allocation.row?.allocated, 10);
});

test("X-05 natural termination with zero-step session remains final", () => {
  const snapshot = buildAttributionSnapshot(input({ terminalEvidenceSessions: [SESSION] }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), ["legitimate_empty_session"]);
  assert.equal(snapshot.diagnostics.collection.partialConsumption, false);
});

test("X-06 natural termination with incomplete session is incomplete, not aborted", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    collectorStats: { ...input().collectorStats, droppedUnknown: 1 },
    diagnostics: { ...diagnostics, collection: { ...diagnostics.collection, consumerTermination: "natural" } },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["dropped_event"]);
});

test("X-07 expected abort versus unexpected consumer failure", () => {
  const base = {
    steps: [step()], calls: [call()], allocationResults: [allocation()],
  };
  const diagnostics = input().diagnostics;
  const expected = buildAttributionSnapshot(input({
    ...base,
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, consumerTermination: "cleanup_stop", abort: false, partialConsumption: true },
    },
  }));
  assert.equal(expected.status, "final");
  assert.deepEqual(codes(expected), []);

  const unexpected = buildAttributionSnapshot(input({
    ...base,
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, consumerTermination: "unexpected_abort", abort: true, partialConsumption: true },
    },
  }));
  assert.equal(unexpected.status, "incomplete");
  assert.deepEqual(codes(unexpected), ["stream_abort"]);

  const failed = buildAttributionSnapshot(input({
    ...base,
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, consumerTermination: "error", abort: false, errors: 2, errorKinds: ["TypeError"], partialConsumption: true },
    },
  }));
  assert.equal(failed.status, "incomplete");
  assert.deepEqual(codes(failed), ["consumer_error"]);
});

test("X-08 multiple simultaneous loss signals are deduped and sorted", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    collectorStats: { ...input().collectorStats, droppedUnknown: 1 },
    toolSnapshot: { calls: 1, completed: 1, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 1, expired: 1, evicted: 1 },
    evictionRecords: [{ sessionID: SESSION, callID: CALL, basis: "tool:age" }],
    unavailableSteps: [unavailableStep("conflict"), unavailableStep("malformed_authoritative_usage")],
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, errors: 1, errorKinds: ["Error"] },
      cleanup: { completed: false, failedStages: ["registry_refresh"] },
      correlation: correlationFixture(),
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), [...codes(snapshot)].sort());
  assert.equal(new Set(codes(snapshot)).size, codes(snapshot).length);
  assert.ok(codes(snapshot).includes("cleanup_incomplete"));
  assert.ok(codes(snapshot).includes("tool_call_age_expiry"));
  assert.ok(codes(snapshot).includes("authoritative_usage_unavailable"));
});

test("X-09 cleanup failure interacting with loss diagnostics never yields final", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    diagnostics: {
      ...diagnostics,
      cleanup: { completed: false, failedStages: ["correlation_flush"] },
      correlation: correlationFixture(),
      collection: { ...diagnostics.collection, consumerTermination: "cleanup_stop", partialConsumption: true },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.ok(codes(snapshot).includes("cleanup_incomplete"));
});

test("X-10 eviction-record trimming with counter backstop stays hard", () => {
  const store = createEvictionRecordStore();
  for (let i = 0; i < 65; i += 1) {
    store.add({ sessionID: SESSION, callID: `call_${i}`, basis: "tool:capacity" });
  }
  assert.equal(store.records().length, 64);
  assert.equal(store.truncated(), true);
  const result = evictionFinalityReasons(store.records(), { evicted: 65, expired: 0 });
  assert.ok(result.overlapping);
  assert.ok(result.reasons.some((reason) => reason.code === "tool_call_capacity_eviction"));
});

test("X-11 malformed-step conflict and supersession representation", () => {
  const conflict = buildAttributionSnapshot(input({
    unavailableSteps: [unavailableStep("conflict")],
    terminalEvidenceSessions: [SESSION],
  }));
  assert.equal(conflict.status, "unavailable");
  assert.ok(codes(conflict).includes("step_conflict"));

  const malformed = buildAttributionSnapshot(input({
    unavailableSteps: [unavailableStep("malformed_authoritative_usage")],
    terminalEvidenceSessions: [SESSION],
  }));
  assert.equal(malformed.status, "unavailable");
  assert.ok(codes(malformed).includes("authoritative_usage_unavailable"));
  assert.equal(codes(malformed).includes("step_conflict"), false);
});

test("X-13 termination classification and reason-code deduplication", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, consumerTermination: "error", abort: false, errors: 1, errorKinds: ["Error"] },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.deepEqual(codes(snapshot), ["consumer_error"]);
});
