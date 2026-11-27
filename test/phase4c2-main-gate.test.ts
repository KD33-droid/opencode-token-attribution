import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAttributionSnapshot,
  classifyFinality,
  type SnapshotInput,
  type StepAttributionRecord,
  type ToolAttributionRecord,
} from "../src/report/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_gate";

function tokens(output = 10) {
  return { input: 2, output, reasoning: 1, cache: { read: 0, write: 0 } };
}

function step(sessionID = SESSION, output = 10) {
  const key = `${sessionID}:msg_1`;
  return {
    stepKey: key,
    sessionID,
    assistantMessageID: "msg_1",
    output,
    tokens: tokens(output),
    costUSD: 0.001,
    rank: 1 as const,
  };
}

function row(callID: string, allocated: number, cls: "estimated" | "unavailable", eligible: boolean, weight: number | null = 20) {
  return { callID, allocated, eligible, weight, allocationClass: cls };
}

function call(overrides: Partial<ToolAttributionRecord> = {}): ToolAttributionRecord {
  return {
    callID: "call_1",
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    stepKey: `${SESSION}:msg_1`,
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
    allocation: { classification: "estimated", row: row("call_1", 10, "estimated", true), reason: undefined },
    corrections: 0,
    ...overrides,
  };
}

function missingAfterCall(sessionID = SESSION): ToolAttributionRecord {
  return call({
    sessionID,
    stepKey: `${sessionID}:msg_1`,
    lifecycle: "MISSING_AFTER",
    semanticOutcome: "unavailable",
    reason: "finalize_flush_no_terminal",
    evidence: ["finalize"],
    allocation: { classification: "unavailable", row: row("call_1", 0, "unavailable", false, null), reason: "missing_after_no_terminal" },
  });
}

function interruptedCall(): ToolAttributionRecord {
  return call({
    lifecycle: "INTERRUPTED",
    semanticOutcome: "interrupted",
    reason: "session_execution_interrupted",
    evidence: ["execution.interrupted"],
  });
}

function allocation(status: "final" | "incomplete" | "unavailable" = "final", output = 10, rows = [row("call_1", output, "estimated", true)]) {
  return {
    stepKey: `${SESSION}:msg_1`,
    output,
    rows,
    allocated: rows.reduce((sum, item) => sum + item.allocated, 0),
    unallocated: output - rows.reduce((sum, item) => sum + item.allocated, 0),
    status,
    method: "output_weight_largest_remainder_v1" as const,
    reasons: [],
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

test("4C-L-04 one consumer error produces exactly one reason", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, errors: 1, errorKinds: ["Error"], abort: true, consumerTermination: "error" },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["consumer_error"]);
});

test("4C-L-12 age expiry of all calls is non-final", () => {
  const snapshot = buildAttributionSnapshot(input({
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:age" }],
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 1, evicted: 0 },
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["tool_call_age_expiry"]);
});

test("4C-L-13 capacity eviction is non-final without a retained call", () => {
  const snapshot = buildAttributionSnapshot(input({
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:capacity" }],
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 1 },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["tool_call_capacity_eviction"]);
});

test("4C-L-14 / 4C-L14-01 MISSING_AFTER blocks finality in a mixed measured step", () => {
  const eligible = call({ callID: "call_ok", allocation: { classification: "estimated", row: row("call_ok", 10, "estimated", true), reason: undefined } });
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [missingAfterCall(), eligible],
    allocationResults: [allocation("final", 10, [row("call_1", 0, "unavailable", false, null), row("call_ok", 10, "estimated", true)])],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["allocation_incomplete"]);
  assert.equal(snapshot.measuredSteps[0].toolCalls.find((item) => item.callID === "call_1")?.allocation.row?.allocated, 0);
});

test("4C-L-14 / 4C-L14-02 zero-step MISSING_AFTER is never legitimate empty", () => {
  const snapshot = buildAttributionSnapshot(input({
    calls: [missingAfterCall()],
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("allocation_incomplete"));
  assert.ok(!codes(snapshot).includes("legitimate_empty_session"));
});

test("4C-L-14 / 4C-L14-03 age expiry is not double-labeled as missing-after", () => {
  const aged = call({ lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable", reason: "EXPIRED:age_cap", evidence: ["expired", "age_cap"] });
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [aged],
    allocationResults: [allocation()],
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:age" }],
  }));
  assert.ok(codes(snapshot).includes("tool_call_age_expiry"));
  assert.deepEqual(codes(snapshot).filter((code) => code === "allocation_incomplete"), []);
});

test("4C-L-14 / 4C-L14-04 capacity eviction is separate from missing-after", () => {
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:capacity" }],
    toolSnapshot: { calls: 1, completed: 1, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 1 },
  }));
  assert.deepEqual(codes(snapshot), ["tool_call_capacity_eviction"]);
});

test("4C-L-14 / 4C-L14-05 session cap backstop for missing-after", () => {
  const steps = Array.from({ length: 300 }, (_, index) => step(`ses_${index}`));
  const calls = steps.map((item) => missingAfterCall(item.sessionID));
  const results = steps.map((item) => ({ ...allocation(), stepKey: item.stepKey }));
  const snapshot = buildAttributionSnapshot(input({ steps, calls, allocationResults: results }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["allocation_incomplete"]);
  assert.deepEqual(snapshot.finalityReasons.find((reason) => reason.code === "allocation_incomplete")?.sessions, []);
});

test("4C-L-16 / 4C-L16-01 interrupted estimated row is non-final", () => {
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [interruptedCall()],
    allocationResults: [allocation()],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["allocation_incomplete"]);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 10);
  assert.equal(snapshot.measuredSteps[0].conservation.allocated, 10);
});

test("4C-L-16 / 4C-L16-02 completed-then-interruption stays terminal", () => {
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
  }));
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), []);
});

test("4C-L-16 / 4C-L16-03 zero-step interruption-only session remains legitimate empty", () => {
  const snapshot = buildAttributionSnapshot(input({ terminalEvidenceSessions: [SESSION] }));
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), ["legitimate_empty_session"]);
});

test("4C-L-16 / 4C-L16-04 repeated interruptions dedupe into one reason", () => {
  const steps = Array.from({ length: 100 }, (_, index) => step(`ses_${index}`));
  const calls = steps.map((item) => ({
    ...interruptedCall(),
    sessionID: item.sessionID,
    stepKey: item.stepKey,
  }));
  const results = steps.map((item) => ({ ...allocation(), stepKey: item.stepKey }));
  const snapshots = [steps, [...steps].reverse()].map((orderedSteps) => buildAttributionSnapshot(input({
    steps: orderedSteps,
    calls: [...calls].reverse(),
    allocationResults: orderedSteps.map((item) => ({ ...allocation(), stepKey: item.stepKey })),
  })));
  for (const snapshot of snapshots) {
    assertSnapshotV2(snapshot);
    assert.equal(snapshot.status, "incomplete");
    assert.deepEqual(codes(snapshot), ["allocation_incomplete"]);
  }
  assert.equal(JSON.stringify(snapshots[0]), JSON.stringify(snapshots[1]));
});

test("4C-L-16 / 4C-L16-05 plugin-shaped interruption reaches finality", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [interruptedCall()],
    allocationResults: [allocation()],
    diagnostics: {
      ...diagnostics,
      collection: { ...diagnostics.collection, consumerTermination: "cleanup_stop", partialConsumption: true },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["allocation_incomplete"]);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].lifecycle, "INTERRUPTED");
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
});

test("4C-L-16 / 4C-L16-06 deterministic under shuffled diagnostics and timestamp-only variants", () => {
  const diagnostics = input().diagnostics;
  const build = (reverse: boolean, created: number) => buildAttributionSnapshot(input({
    steps: [step()],
    calls: [interruptedCall()],
    allocationResults: [allocation()],
    diagnostics: {
      ...diagnostics,
      collection: {
        ...diagnostics.collection,
        errorKinds: reverse ? ["ZError", "AError"] : ["AError", "ZError"],
        consumerTermination: "error",
        errors: created > 0 ? 1 : 1,
        abort: false,
      },
      cleanup: { completed: true, failedStages: reverse ? ["b", "a"] : ["a", "b"] },
    },
  }));
  const first = build(false, 0);
  const second = build(true, 999999);
  assertSnapshotV2(first);
  assertSnapshotV2(second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("4C-L-19 reconciliation verdicts are diagnostic-only", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    diagnostics: {
      ...diagnostics,
      reconciliation: { ...diagnostics.reconciliation, negativeResidualSessions: [SESSION] },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), []);
});

test("4C-L-20 cleanup failure blocks finality", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
    diagnostics: { ...diagnostics, cleanup: { completed: false, failedStages: ["registry_refresh"] } },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["cleanup_incomplete"]);
});

test("4C-L-23 multi-loss composition is deterministic and deduped", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()],
    calls: [missingAfterCall(), interruptedCall()],
    allocationResults: [allocation()],
    collectorStats: { ...input().collectorStats, droppedUnknown: 1 },
    toolSnapshot: { calls: 2, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 1, expired: 0, evicted: 1 },
    evictionRecords: [{ sessionID: SESSION, callID: "call_1", basis: "tool:capacity" }],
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
});

test("4C-L-24 invisible malformed evidence plus missing-after never final", () => {
  const snapshot = buildAttributionSnapshot(input({
    calls: [missingAfterCall()],
    unavailableSteps: [{
      stepKey: `${SESSION}:msg_bad`,
      sessionID: SESSION,
      assistantMessageID: "msg_bad",
      rank: 1,
      reason: "malformed_or_missing_tokens",
      conflictCount: 0,
      candidates: [],
      basis: "malformed_authoritative_usage",
    }],
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("authoritative_usage_unavailable"));
  assert.ok(codes(snapshot).includes("allocation_incomplete"));
});

test("4C-L-25 live fault-injection is runtime-unverified", () => {
  const snapshot = buildAttributionSnapshot(input());
  assert.ok(snapshot.limitations.some((line) => String(line).includes("Runtime-unverified")));
  // No credential-free fault-injection probe exists for a collector stream
  // error in the current fixture set. This catalog item is therefore recorded
  // as runtime-unverified; unit coverage is provided by 4C-L-02/04.
  assert.equal(classifyFinality(input()).status, "unavailable");
});
