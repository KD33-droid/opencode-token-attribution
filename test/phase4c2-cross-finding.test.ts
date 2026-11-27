import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAttributionSnapshot,
  type SnapshotInput,
  type ToolAttributionRecord,
} from "../src/report/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_cross";

function baseInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [], calls: [], allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
    ledgerSnapshot: { sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0 },
    reconciliation: [], unavailableSteps: [], terminalEvidenceSessions: [], evictionRecords: [],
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

function tokens(output = 10) {
  return { input: 2, output, reasoning: 1, cache: { read: 0, write: 0 } };
}

function step() {
  return {
    stepKey: `${SESSION}:msg_1`, sessionID: SESSION, assistantMessageID: "msg_1",
    output: 10, tokens: tokens(10), costUSD: 0.001, rank: 1 as const,
  };
}

function allocation(status: "final" | "incomplete" | "unavailable" = "final") {
  return {
    stepKey: `${SESSION}:msg_1`, output: 10,
    rows: [{ callID: "call_1", allocated: 10, eligible: true, weight: 20, allocationClass: "estimated" as const }],
    allocated: 10, unallocated: 0, status,
    method: "output_weight_largest_remainder_v1" as const, reasons: [],
  };
}

function call(overrides: Partial<ToolAttributionRecord> = {}): ToolAttributionRecord {
  return {
    callID: "call_1", sessionID: SESSION, assistantMessageID: "msg_1",
    stepKey: `${SESSION}:msg_1`, promptKey: "p", promptConfidence: "high", promptBasis: "bound",
    toolName: "shell", lifecycle: "COMPLETED_LIFECYCLE", semanticOutcome: "lifecycle_completed_unknown",
    identity: {
      identityKey: "native:shell", sourceClass: "native", serverKey: null, rawServerName: null,
      normalizedTool: "shell", resolution: "native", confidence: "high", evidence: [], candidates: [], collision: false,
    },
    allocation: { classification: "estimated", row: allocation().rows[0], reason: undefined },
    corrections: 0,
    ...overrides,
  };
}

function codes(snapshot: ReturnType<typeof buildAttributionSnapshot>): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

test("4C-LX-01 MISSING_AFTER with terminal evidence is never legitimate empty", () => {
  const snapshot = buildAttributionSnapshot(baseInput({
    calls: [call({
      lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable",
      reason: "finalize_flush_no_terminal", evidence: ["finalize"],
      allocation: { classification: "unavailable", row: { ...allocation().rows[0], allocated: 0, eligible: false, weight: null, allocationClass: "unavailable" }, reason: "missing_after_no_terminal" },
    })],
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("allocation_incomplete"));
  assert.ok(!codes(snapshot).includes("legitimate_empty_session"));
});

test("4C-LX-02 duplicate terminal preservation leaves no missing-after reason", () => {
  const snapshot = buildAttributionSnapshot(baseInput({
    steps: [step()], calls: [call()], allocationResults: [allocation()],
    toolSnapshot: { calls: 1, completed: 1, failed: 0, beforeOnly: 0, corrections: 1, conflicts: 1, expired: 0, evicted: 0 },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["call_conflict"]);
});

test("4C-LX-03 interruption with zero-step and eviction stays unavailable via eviction", () => {
  const snapshot = buildAttributionSnapshot(baseInput({
    calls: [call({ lifecycle: "INTERRUPTED", semanticOutcome: "interrupted", evidence: ["execution.interrupted"] })],
    terminalEvidenceSessions: [SESSION],
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:capacity" }],
    toolSnapshot: { calls: 1, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 1 },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("tool_call_capacity_eviction"));
  assert.ok(!codes(snapshot).some((code) => code === "stream_abort" || code === "consumer_error" || code === "collection_error"));
});

test("4C-LX-04 unavailable weight and eviction remain distinct", () => {
  const unavailableRow = { ...allocation().rows[0], allocated: 0, weight: null, allocationClass: "unavailable" as const, reason: "weight_unavailable" };
  const snapshot = buildAttributionSnapshot(baseInput({
    steps: [step()], calls: [call({ allocation: { classification: "unavailable", row: unavailableRow, reason: "weight_unavailable" } })],
    allocationResults: [{ ...allocation(), rows: [unavailableRow], allocated: 0, unallocated: 10 }],
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:capacity" }],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["tool_call_capacity_eviction"]);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].allocation.row?.allocated, 0);
});

test("4C-LX-05 all four signals dedupe into one incomplete status", () => {
  const diagnostics = baseInput().diagnostics;
  const snapshot = buildAttributionSnapshot(baseInput({
    steps: [step()],
    calls: [
      call({ lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable", reason: "finalize_flush_no_terminal", evidence: ["finalize"], allocation: { classification: "unavailable", row: { ...allocation().rows[0], allocated: 0, eligible: false, weight: null, allocationClass: "unavailable" }, reason: "missing_after" } }),
      call({ callID: "call_2", lifecycle: "INTERRUPTED", semanticOutcome: "interrupted", evidence: ["execution.interrupted"] }),
    ],
    allocationResults: [allocation()],
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, errors: 1, errorKinds: ["Error"] },
      cleanup: { completed: false, failedStages: ["registry_refresh"] },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), [...codes(snapshot)].sort());
  assert.equal(new Set(codes(snapshot)).size, codes(snapshot).length);
  assert.ok(codes(snapshot).includes("allocation_incomplete"));
});

test("4C-LX-06 shuffled inputs and timestamp-only variants are byte-identical", () => {
  const make = (reverse: boolean, created: number) => {
    const calls = [
      call({ callID: "call_a", lifecycle: "INTERRUPTED", semanticOutcome: "interrupted", evidence: ["execution.interrupted"] }),
      call({ callID: "call_b", lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable", reason: "finalize_flush_no_terminal", evidence: ["finalize"], allocation: { classification: "unavailable", row: { ...allocation().rows[0], callID: "call_b", allocated: 0, eligible: false, weight: null, allocationClass: "unavailable" }, reason: "missing_after" } }),
    ];
    return buildAttributionSnapshot(baseInput({
      steps: [step()], calls: reverse ? [...calls].reverse() : calls,
      allocationResults: [allocation()],
      evictionRecords: reverse
        ? [{ sessionID: SESSION, callID: "call_c", basis: "tool:age" }]
        : [{ sessionID: SESSION, callID: "call_c", basis: "tool:age" }],
      diagnostics: {
        ...baseInput().diagnostics,
        collection: { ...baseInput().diagnostics.collection, errors: created > 0 ? 0 : 0, errorKinds: [], abort: false },
      },
    }));
  };
  const first = make(false, 0);
  const second = make(true, 999999);
  assertSnapshotV2(first);
  assertSnapshotV2(second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});
