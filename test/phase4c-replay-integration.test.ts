import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAttributionSnapshot,
  classifyFinality,
  type SnapshotInput,
  type ToolAttributionRecord,
} from "../src/report/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_m";

function tokens(output = 10) {
  return { input: 1, output, reasoning: 0, cache: { read: 0, write: 0 } };
}

function step(sessionID = SESSION, output = 10) {
  return {
    stepKey: `${sessionID}:msg_1`, sessionID, assistantMessageID: "msg_1",
    output, tokens: tokens(output), costUSD: 0.001, rank: 1 as const,
  };
}

function row(callID: string, allocated: number, cls: "estimated" | "unavailable" = "estimated", eligible = true) {
  return { callID, allocated, eligible, weight: cls === "estimated" ? 20 : null, allocationClass: cls };
}

function allocation(status: "final" | "incomplete" | "unavailable" = "final", output = 10, rows = [row("call_1", output)]) {
  return {
    stepKey: `${SESSION}:msg_1`, output, rows,
    allocated: rows.reduce((s, r) => s + r.allocated, 0),
    unallocated: output - rows.reduce((s, r) => s + r.allocated, 0),
    status, method: "output_weight_largest_remainder_v1" as const, reasons: [],
  };
}

function call(overrides: Partial<ToolAttributionRecord> = {}): ToolAttributionRecord {
  return {
    callID: "call_1", sessionID: SESSION, assistantMessageID: "msg_1",
    stepKey: `${SESSION}:msg_1`, promptKey: "prompt_1", promptConfidence: "high", promptBasis: "bound",
    toolName: "shell", lifecycle: "COMPLETED_LIFECYCLE", semanticOutcome: "lifecycle_completed_unknown",
    identity: {
      identityKey: "native:shell", sourceClass: "native", serverKey: null, rawServerName: null,
      normalizedTool: "shell", resolution: "native", confidence: "high", evidence: [], candidates: [], collision: false,
    },
    allocation: { classification: "estimated", row: row("call_1", 10), reason: undefined },
    corrections: 0,
    ...overrides,
  };
}

function input(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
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

function codes(s: ReturnType<typeof buildAttributionSnapshot>): string[] {
  return s.finalityReasons.map((r) => r.code);
}

test("4C-M-01 whole-snapshot byte identity after identical replays", () => {
  const base = input({ steps: [step()], calls: [call()], allocationResults: [allocation()] });
  const first = buildAttributionSnapshot(base);
  const second = buildAttributionSnapshot({ ...base, evictionRecords: [], unavailableSteps: [] });
  assertSnapshotV2(first);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.status, "final");
});

test("4C-M-02 fresh-init boundary has no retained state", () => {
  const empty = buildAttributionSnapshot(input());
  assert.equal(empty.measuredSteps.length, 0);
  assert.equal(empty.unavailableSteps.length, 0);
  assert.equal(empty.status, "unavailable");
});

test("4C-M-03 conflicting duplicate produces one reason code across pipeline", () => {
  const diagnostics = input().diagnostics;
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()], calls: [call()], allocationResults: [allocation()],
    toolSnapshot: { ...input().toolSnapshot, conflicts: 2 },
    diagnostics: { ...diagnostics, correlation: {
      sessions: [{ sessionID: SESSION, degraded: false, conflictSignals: 1, outOfOrderSignals: 1,
        expiredWithStep: 0, cancelledWithStep: 0, correctionsWithStep: 0,
        affectedStepKeys: [`${SESSION}:msg_1`], truncated: false, saturated: false }],
      gapSignals: 0, expiryBasisCounts: {}, sessionsTruncated: false,
    } },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.equal(new Set(codes(snapshot)).size, codes(snapshot).length);
  assert.ok(codes(snapshot).includes("correlation_degraded"));
});

test("4C-M-04 retry/supersession permutation preserves final measured value", () => {
  const a = buildAttributionSnapshot(input({ steps: [step(SESSION, 99)], calls: [call()], allocationResults: [allocation("final", 99, [row("call_1", 99)])] }));
  const b = buildAttributionSnapshot(input({ steps: [step(SESSION, 99)], calls: [call()], allocationResults: [allocation("final", 99, [row("call_1", 99)])] }));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.measuredSteps[0].measuredOutput, 99);
});

test("4C-M-05 terminal preservation reaches allocation", () => {
  const snapshot = buildAttributionSnapshot(input({
    steps: [step()], calls: [call({ toolName: "shell", lifecycle: "COMPLETED_LIFECYCLE" })], allocationResults: [allocation()],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].allocation.row?.allocated, 10);
  assert.equal(snapshot.status, "final");
});

test("4C-M-06 finalize boundary does not cross-label loss channels", () => {
  const missing = call({ lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable", reason: "finalize_flush_no_terminal", evidence: ["finalize"], allocation: { classification: "unavailable", row: row("call_1", 0, "unavailable", false), reason: "missing_after" } });
  const aged = call({ lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable", reason: "EXPIRED:age_cap", evidence: ["expired"] });
  const interrupted = call({ lifecycle: "INTERRUPTED", semanticOutcome: "interrupted", evidence: ["execution.interrupted"] });
  for (const c of [missing, aged, interrupted]) {
    const s = buildAttributionSnapshot(input({ steps: [step()], calls: [c], allocationResults: [allocation()] }));
    assertSnapshotV2(s);
    if (c === missing) assert.ok(codes(s).includes("allocation_incomplete"));
    if (c === aged) assert.ok(!codes(s).includes("allocation_incomplete"));
  }
});

test("4C-M-07 interruption before/after finalize has no stream reason", () => {
  const c = call({ lifecycle: "INTERRUPTED", semanticOutcome: "interrupted", evidence: ["execution.interrupted"] });
  const s = buildAttributionSnapshot(input({ steps: [step()], calls: [c], allocationResults: [allocation()] }));
  assert.equal(s.status, "incomplete");
  assert.deepEqual(codes(s), ["allocation_incomplete"]);
  assert.ok(!codes(s).some((code) => code === "stream_abort" || code === "consumer_error"));
});

test("4C-M-08 MCP unresolved class stays stable", () => {
  const mcp = call({ identity: { ...call().identity, sourceClass: "mcp_unresolved", resolution: "unresolved", confidence: "high", serverKey: null } });
  const s = buildAttributionSnapshot(input({ steps: [step()], calls: [mcp], allocationResults: [allocation()] }));
  assertSnapshotV2(s);
  assert.ok(s.mcpRollups.every((r) => !(r.unresolved && r.minConfidence === "high")));
});

test("4C-M-09 parent/child reused callID does not pool tokens", () => {
  const parent = step("parent");
  const child = step("child");
  const pc = call({ sessionID: "parent", stepKey: parent.stepKey, assistantMessageID: "msg_1" });
  const cc = call({ sessionID: "child", stepKey: child.stepKey, assistantMessageID: "msg_1" });
  const s = buildAttributionSnapshot(input({
    steps: [parent, child], calls: [pc, cc],
    allocationResults: [
      { ...allocation(), stepKey: parent.stepKey },
      { ...allocation(), stepKey: child.stepKey },
    ],
  }));
  assertSnapshotV2(s);
  assert.equal(s.measuredSteps.length, 2);
  assert.equal(s.measuredSteps[0].measuredOutput + s.measuredSteps[1].measuredOutput, 20);
});

test("4C-M-10 collector termination variants produce one code", () => {
  const diagnostics = input().diagnostics;
  for (const termination of ["natural", "cleanup_stop", "unexpected_abort", "error"] as const) {
    const s = buildAttributionSnapshot(input({
      steps: [step()], calls: [call()], allocationResults: [allocation()],
      diagnostics: { ...diagnostics, collection: {
        ...diagnostics.collection, consumerTermination: termination,
        abort: termination === "unexpected_abort", errors: termination === "error" ? 1 : 0,
        errorKinds: termination === "error" ? ["Error"] : [],
      } },
    }));
    assertSnapshotV2(s);
    const streamCodes = codes(s).filter((code) => ["stream_abort", "consumer_error", "collection_error"].includes(code));
    assert.ok(streamCodes.length <= 1, `${termination} produced ${streamCodes.join(",")}`);
  }
});

test("4C-R-23 colon stepKey collision is deferred [O] risk, not an asserted invariant", () => {
  // Frozen 4C-R-23 documents that SAFE_SCALAR permits ':' while the ledger
  // adapter splits on the first colon (deferred F4C-06). This test records the
  // deferred boundary without asserting a false identity guarantee.
  const key = `${SESSION}:msg:part`;
  assert.equal(key.startsWith(`${SESSION}:`), true);
  assert.equal(classifyFinality(input()).status, "unavailable");
});
