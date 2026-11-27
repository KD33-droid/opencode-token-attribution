/**
 * Phase 4B Gate 4B-1 (F4A-P0-05) — snapshot finality regressions.
 *
 * Local, deterministic fixtures only. Every input is content-free: IDs,
 * enum tokens and finite integers. No wall-clock, network, config or commit.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildAttributionSnapshot, classifyFinality } from "../src/report/snapshot.ts";
import type {
  SnapshotDiagnostics,
  SnapshotInput,
  ToolAttributionRecord,
  UnavailableStepView,
} from "../src/report/types.ts";
import type { AllocationResult, AllocationRow } from "../src/allocation/types.ts";
import type { MeasuredStepView } from "../src/ledger/types.ts";
import type { McpIdentity } from "../src/mcp/types.ts";

const SESSION = "ses_a";
const OTHER_SESSION = "ses_b";
const MESSAGE = "msg_a";
const STEP = "step_a";
const CALL = "call_a";

function identity(
  sourceClass: McpIdentity["sourceClass"] = "mcp_resolved",
  serverKey: string | null = "srv_github",
): McpIdentity {
  return {
    identityKey: `${serverKey ?? "null"}|tool`,
    sourceClass,
    serverKey,
    rawServerName: serverKey,
    normalizedTool: "tool",
    resolution: serverKey === null ? "unresolved" : "resolved",
    confidence: "high",
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function row(overrides: Partial<AllocationRow> = {}): AllocationRow {
  return {
    callID: CALL,
    allocated: 60,
    eligible: true,
    weight: 10,
    allocationClass: "estimated",
    ...overrides,
  };
}

function allocation(overrides: Partial<AllocationResult> = {}): AllocationResult {
  return {
    stepKey: STEP,
    output: 100,
    rows: [row()],
    allocated: 60,
    unallocated: 40,
    status: "final",
    method: "output_weight_largest_remainder_v1",
    reasons: [],
    ...overrides,
  };
}

function call(overrides: Partial<ToolAttributionRecord> = {}): ToolAttributionRecord {
  return {
    callID: CALL,
    sessionID: SESSION,
    assistantMessageID: MESSAGE,
    stepKey: STEP,
    promptKey: "prompt_a",
    promptConfidence: "high",
    promptBasis: "bound",
    toolName: "read",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: identity(),
    allocation: { classification: "estimated", row: row() },
    corrections: 0,
    ...overrides,
  };
}

function step(overrides: Partial<MeasuredStepView> = {}): MeasuredStepView {
  return {
    stepKey: STEP,
    sessionID: SESSION,
    assistantMessageID: MESSAGE,
    output: 100,
    tokens: { input: 0, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: null,
    binding: {
      stepKey: STEP,
      promptKey: "prompt_a",
      status: "bound",
      confidence: "high",
      basis: "bound",
      candidates: [],
      bindingVersion: 1,
    },
    rank: 1,
    ...overrides,
  };
}

function diagnostics(overrides: Partial<SnapshotDiagnostics> = {}): SnapshotDiagnostics {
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
    ...overrides,
  };
}

function unavailableStep(overrides: Partial<UnavailableStepView> = {}): UnavailableStepView {
  return {
    stepKey: "step_conflicted",
    sessionID: SESSION,
    assistantMessageID: MESSAGE,
    rank: 1,
    reason: "equal_seq_conflict",
    conflictCount: 1,
    candidates: [{ seq: 3, aggregateID: "agg_a", fingerprint: "fp_a", authority: "equal_seq" }],
    ...overrides,
  };
}

function input(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [step()],
    calls: [call()],
    allocationResults: [allocation()],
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
    toolSnapshot: {
      calls: 1,
      completed: 1,
      failed: 0,
      beforeOnly: 0,
      corrections: 0,
      conflicts: 0,
      expired: 0,
      evicted: 0,
    },
    ledgerSnapshot: {
      sessions: 1,
      stepRecords: 1,
      auxRecords: 0,
      snapshots: 0,
      expired: 0,
      corrections: 0,
      conflicts: 0,
    },
    reconciliation: [],
    unavailableSteps: [],
    diagnostics: diagnostics(),
    terminalEvidenceSessions: [],
    evictionRecords: [],
    ...overrides,
  };
}

function codes(result: {
  reasons?: Array<{ code: string }>;
  finalityReasons?: Array<{ code: string }>;
}): string[] {
  return (result.reasons ?? result.finalityReasons ?? []).map((reason) => reason.code);
}

test("F4A-P0-05-01 clean one-final-step snapshot is final with no reasons", () => {
  const result = classifyFinality(input());
  assert.deepEqual(result, { status: "final", reasons: [] });

  const snapshot = buildAttributionSnapshot(input());
  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.targetVersion, "2.4.1");
  assert.equal(snapshot.status, "final");
  assert.deepEqual(snapshot.finalityReasons, []);
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].stepKey, STEP);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 100);
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
  assert.equal(snapshot.measuredSteps[0].conservation.status, "final");
  assert.equal(snapshot.measuredSteps[0].toolCalls.length, 1);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptKey, "prompt_a");
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].identity.sourceClass, "mcp_resolved");
  assert.equal(snapshot.unattributedOutput, 40);
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, false);
  assert.deepEqual(snapshot.mcpRollups, [
    {
      serverKey: "srv_github",
      sourceClass: "mcp_resolved",
      allocated: 60,
      calls: 1,
      minConfidence: "high",
      unresolved: false,
    },
  ]);
  assert.ok(snapshot.limitations.some((line) => line.includes("never redistributed or clamped")));
});

test("F4A-P0-05-02 collection errors make finality incomplete", () => {
  const result = classifyFinality(
    input({
      collectorStats: {
        ...input().collectorStats,
        errors: 1,
      },
      diagnostics: diagnostics({ collection: { errors: 1, errorKinds: [], abort: false, consumerTermination: "natural" } }),
    }),
  );
  assert.equal(result.status, "incomplete");
  assert.deepEqual(codes(result), ["collection_error"]);
});

test("F4A-P0-05-03 unexpected consumer termination emits stream_abort", () => {
  const result = classifyFinality(
    input({
      diagnostics: diagnostics({
        collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "unexpected_abort" },
      }),
    }),
  );
  assert.notEqual(result.status, "final");
  assert.deepEqual(codes(result), ["stream_abort"]);

  const errored = classifyFinality(
    input({
      diagnostics: diagnostics({
        collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "error" },
      }),
    }),
  );
  assert.deepEqual(codes(errored), ["consumer_error"]);
  const aborted = classifyFinality(
    input({ diagnostics: diagnostics({ collection: { errors: 0, errorKinds: [], abort: true, consumerTermination: "natural" } }) }),
  );
  assert.deepEqual(codes(aborted), ["stream_abort"]);
});

test("F4A-P0-05-04 overlapping eviction records block finality and flag diagnostics", () => {
  const cases: Array<{ basis: string; code: string }> = [
    { basis: "tool:capacity", code: "tool_call_capacity_eviction" },
    { basis: "tool:age", code: "tool_call_age_expiry" },
    { basis: "ledger:age_expiry", code: "ledger_step_eviction_overlap" },
    { basis: "collector:ephemeral", code: "ephemeral_eviction_overlap" },
  ];
  for (const testCase of cases) {
    const snapshot = buildAttributionSnapshot(
      input({ evictionRecords: [{ sessionID: SESSION, callID: CALL, stepKey: STEP, basis: testCase.basis }] }),
    );
    assert.equal(snapshot.status, "incomplete");
    assert.deepEqual(codes(snapshot), [testCase.code]);
    assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, true);
  }

  const evictedCall = buildAttributionSnapshot(input({ calls: [call({ evicted: true })] }));
  assert.deepEqual(codes(evictedCall), ["tool_call_capacity_eviction"]);
  assert.equal(evictedCall.diagnostics.evictions.overlappingAttribution, true);
});

test("F4A-P0-05-05 dropped unknown/malformed events emit dropped_event", () => {
  const result = classifyFinality(
    input({
      collectorStats: { ...input().collectorStats, droppedUnknown: 2, droppedMalformed: 1 },
    }),
  );
  assert.equal(result.status, "incomplete");
  assert.deepEqual(codes(result), ["dropped_event"]);
});

test("F4A-P0-05-06 step conflicts are incomplete and conflictCount includes ledger conflicts", () => {
  const conflicted = input({
    ledgerSnapshot: { ...input().ledgerSnapshot, conflicts: 3 },
    toolSnapshot: { ...input().toolSnapshot, conflicts: 1 },
    unavailableSteps: [unavailableStep()],
  });
  const result = classifyFinality(conflicted);
  assert.equal(result.status, "incomplete");
  assert.ok(codes(result).includes("step_conflict"));
  assert.ok(codes(result).includes("call_conflict"));

  const snapshot = buildAttributionSnapshot(conflicted);
  assert.equal(snapshot.conflictCount, 4);
  assert.equal(snapshot.unavailableSteps.length, 1);
  assert.equal(snapshot.unavailableSteps[0].stepKey, "step_conflicted");
  assert.ok(codes(snapshot).includes("step_conflict"));

  const unresolved = classifyFinality(
    input({
      unavailableSteps: [
        unavailableStep({
          candidates: [{ fingerprint: "fp_b", authority: "unknown_seq" }],
        }),
      ],
    }),
  );
  assert.ok(codes(unresolved).includes("higher_seq_supersede_unresolved"));
});

test("F4A-P0-05-07 allocation incomplete vs all-unavailable", () => {
  const incomplete = classifyFinality(
    input({ allocationResults: [allocation({ status: "incomplete" })] }),
  );
  assert.equal(incomplete.status, "incomplete");
  assert.deepEqual(codes(incomplete), ["allocation_incomplete"]);

  const unavailable = classifyFinality(
    input({ allocationResults: [allocation({ status: "unavailable" })] }),
  );
  assert.equal(unavailable.status, "unavailable");
  assert.deepEqual(codes(unavailable), ["allocation_unavailable"]);
});

test("F4A-P0-05-08 zero steps with terminal evidence and no signals is final", () => {
  const result = classifyFinality(
    input({
      steps: [],
      allocationResults: [],
      terminalEvidenceSessions: [SESSION],
    }),
  );
  assert.equal(result.status, "final");
  assert.deepEqual(codes(result), ["legitimate_empty_session"]);
  assert.deepEqual(result.reasons[0].sessions, [SESSION]);
});

test("F4A-P0-05-09 zero steps without terminal evidence is unavailable", () => {
  const result = classifyFinality(input({ steps: [], allocationResults: [] }));
  assert.equal(result.status, "unavailable");
  assert.deepEqual(codes(result), ["zero_steps_no_terminal_evidence"]);

  const partial = classifyFinality(
    input({ steps: [], allocationResults: [], terminalEvidenceSessions: [OTHER_SESSION] }),
  );
  assert.equal(partial.status, "unavailable");
  assert.deepEqual(codes(partial), ["zero_steps_no_terminal_evidence"]);
});

test("F4A-P0-05-10 zero steps with an error is unavailable", () => {
  const result = classifyFinality(
    input({
      steps: [],
      allocationResults: [],
      terminalEvidenceSessions: [SESSION],
      diagnostics: diagnostics({
        collection: { errors: 1, errorKinds: ["TypeError"], abort: false, consumerTermination: "natural" },
      }),
    }),
  );
  assert.equal(result.status, "unavailable");
  assert.deepEqual(codes(result), ["collection_error"]);
});

test("F4A-P0-05-11 assistant fallback unavailable for a step session is incomplete", () => {
  const result = classifyFinality(
    input({
      diagnostics: diagnostics({
        assistantFallback: {
          attempted: true,
          availableSessions: [],
          unavailableSessions: [OTHER_SESSION, SESSION],
        },
      }),
    }),
  );
  assert.equal(result.status, "incomplete");
  assert.deepEqual(codes(result), ["assistant_fallback_unavailable"]);
  assert.deepEqual(result.reasons[0].sessions, [SESSION]);
});

test("F4A-P0-05-12 cleanup stage failures are incomplete", () => {
  const failed = classifyFinality(
    input({
      diagnostics: diagnostics({
        cleanup: { completed: false, failedStages: ["consumer"] },
      }),
    }),
  );
  assert.equal(failed.status, "incomplete");
  assert.deepEqual(codes(failed), ["cleanup_incomplete"]);

  const notCompleted = classifyFinality(
    input({ diagnostics: diagnostics({ cleanup: { completed: false, failedStages: [] } }) }),
  );
  assert.equal(notCompleted.status, "incomplete");
  assert.deepEqual(codes(notCompleted), ["cleanup_incomplete"]);
});

test("F4A-P0-05-14 reordered inputs are byte-identical and source has no wall-clock", () => {
  const stepA = step({ stepKey: "step_a", output: 100 });
  const stepB = step({
    stepKey: "step_b",
    sessionID: OTHER_SESSION,
    assistantMessageID: "msg_b",
    output: 50,
  });
  const allocA = allocation({ stepKey: "step_a", output: 100, allocated: 60, unallocated: 40 });
  const allocB = allocation({
    stepKey: "step_b",
    output: 50,
    rows: [row({ callID: "call_b", allocated: 30 })],
    allocated: 30,
    unallocated: 20,
  });
  const callA = call({ callID: "call_a" });
  const callB = call({
    callID: "call_b",
    sessionID: OTHER_SESSION,
    assistantMessageID: "msg_b",
    stepKey: "step_b",
    identity: identity("mcp_probable", "srv_other"),
    allocation: { classification: "estimated", row: row({ callID: "call_b", allocated: 30 }) },
  });
  const native = call({
    callID: "call_native",
    sessionID: OTHER_SESSION,
    assistantMessageID: "msg_b",
    stepKey: "step_b",
    identity: identity("native", null),
    allocation: { classification: "unavailable", row: null },
  });
  const recordA = { sessionID: SESSION, basis: "collector:ephemeral" };
  const recordB = { sessionID: OTHER_SESSION, basis: "collector:ephemeral" };

  const ordered = buildAttributionSnapshot(
    input({
      steps: [stepA, stepB],
      allocationResults: [allocA, allocB],
      calls: [callA, callB, native],
      evictionRecords: [recordA, recordB],
      diagnostics: diagnostics({
        collection: { errors: 0, errorKinds: ["X", "A"], abort: false, consumerTermination: "natural" },
        cleanup: { completed: true, failedStages: ["beta", "alpha"] },
        assistantFallback: {
          attempted: true,
          availableSessions: [OTHER_SESSION, SESSION],
          unavailableSessions: [],
        },
        reconciliation: {
          verdicts: {
            indeterminate: 1,
            consistent_diagnostic: 2,
            negative_residual: 0,
            missing_snapshot: 0,
            invalid_inputs: 0,
          },
          negativeResidualSessions: [OTHER_SESSION, SESSION],
          indeterminateSessions: [SESSION],
        },
      }),
      terminalEvidenceSessions: [SESSION, OTHER_SESSION],
      unavailableSteps: [unavailableStep(), unavailableStep({ stepKey: "step_z", sessionID: OTHER_SESSION })],
    }),
  );
  const shuffled = buildAttributionSnapshot(
    input({
      steps: [stepB, stepA],
      allocationResults: [allocB, allocA],
      calls: [native, callB, callA],
      evictionRecords: [recordB, recordA],
      diagnostics: diagnostics({
        collection: { errors: 0, errorKinds: ["A", "X"], abort: false, consumerTermination: "natural" },
        cleanup: { completed: true, failedStages: ["alpha", "beta"] },
        assistantFallback: {
          attempted: true,
          availableSessions: [SESSION, OTHER_SESSION],
          unavailableSessions: [],
        },
        reconciliation: {
          verdicts: {
            negative_residual: 0,
            missing_snapshot: 0,
            indeterminate: 1,
            invalid_inputs: 0,
            consistent_diagnostic: 2,
          },
          negativeResidualSessions: [SESSION, OTHER_SESSION],
          indeterminateSessions: [SESSION],
        },
      }),
      terminalEvidenceSessions: [OTHER_SESSION, SESSION],
      unavailableSteps: [unavailableStep({ stepKey: "step_z", sessionID: OTHER_SESSION }), unavailableStep()],
    }),
  );

  assert.equal(JSON.stringify(shuffled), JSON.stringify(ordered));
  assert.deepEqual(shuffled.measuredSteps.map((entry) => entry.stepKey), ["step_a", "step_b"]);
  assert.equal(shuffled.measuredSteps[0].toolCalls.length, 1);
  assert.equal(shuffled.mcpRollups.length, 2);

  const source = readFileSync(new URL("../src/report/snapshot.ts", import.meta.url), "utf8");
  assert.equal(/Date\s*\.\s*now\s*\(/.test(source), false);
  assert.equal(/new\s+Date\s*\(/.test(source), false);
  assert.equal(/\.at\s*\b/.test(source), false);
});

test("F4A-P0-05-16 correctionCount is the single cumulative tool-correlator count", () => {
  const snapshot = buildAttributionSnapshot(
    input({
      calls: [call({ corrections: 99 })],
      toolSnapshot: {
        ...input().toolSnapshot,
        corrections: 7,
        conflicts: 2,
        expired: 3,
        evicted: 4,
      },
      ledgerSnapshot: { ...input().ledgerSnapshot, conflicts: 5, expired: 6 },
      diagnostics: diagnostics({
        evictions: { collectorEphemeral: 1, toolCalls: 4, ledgerSteps: 2, overlappingAttribution: false },
      }),
    }),
  );
  assert.equal(snapshot.correctionCount, 7);
  assert.equal(snapshot.conflictCount, 7);
  assert.equal(snapshot.expiryCount, 9);
  assert.equal(snapshot.evictionCount, 7);
});
