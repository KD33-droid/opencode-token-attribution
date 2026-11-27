/**
 * Gate 4C-2 / `4C-L-15` — duplicate-callID terminal-state preservation.
 *
 * All fixtures are content-free and deterministic. The correlator fixtures
 * exercise the frozen §22 merge semantics; the builder fixtures are explicitly
 * integration-shaped (no runtime claim). No existing assertion is weakened.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import { buildAttributionSnapshot, type SnapshotInput, type ToolAttributionRecord } from "../src/report/index.ts";
import { createToolCorrelator, type ToolCallRecord, type ToolHookPayload } from "../src/tools/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_1";
const MSG = "msg_1";
const STEP = "ses_1:msg_1";
const CALL = "call_dup";

function before(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    phase: "before",
    sessionID: SESSION,
    assistantMessageID: MSG,
    callID: CALL,
    toolName: "shell",
    codemode: false,
    ordinal: 1,
    ...overrides,
  };
}

function after(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return { ...before({ ordinal: 3 }), phase: "after", status: "completed", ...overrides };
}

interface EventOptions {
  seq?: number;
  id?: string;
  created?: number;
  aggregateID?: string;
}

function ev(eventType: string, data: Record<string, unknown> = {}, options: EventOptions = {}): NormalizedEvent {
  const sessionID = typeof data.sessionID === "string" ? data.sessionID : SESSION;
  return {
    eventType,
    eventID: options.id ?? `evt_${eventType}_${options.seq ?? "x"}`,
    created: options.created ?? 1,
    ...(options.seq === undefined ? {} : {
      durable: { aggregateID: options.aggregateID ?? "agg_1", seq: options.seq, version: 2 },
    }),
    sessionID,
    data: { sessionID, assistantMessageID: MSG, callID: CALL, ...data } as unknown as SafeEventData,
  };
}

function only(records: ToolCallRecord[]): ToolCallRecord {
  assert.equal(records.length, 1, "expected exactly one canonical call record");
  return records[0]!;
}

function byCall(records: ToolCallRecord[], callID: string): ToolCallRecord {
  const record = records.find((item) => item.callID === callID);
  assert.ok(record, `missing record for ${callID}`);
  return record;
}

function duplicateConflicts(record: ToolCallRecord): string[] {
  return record.evidence.filter((item) => item === "conflict:duplicate_call_id_conflict");
}

function replayCompletedWithLowerStart(): { c: ReturnType<typeof createToolCorrelator>; merged: ToolCallRecord } {
  const c = createToolCorrelator();
  c.ingestHook(before({ ordinal: 5, toolName: "shell", weight: { bytes: 20, ok: true } }));
  c.ingestHook(after({ status: "completed", ordinal: 6 }));
  const merged = only(c.ingestHook(before({ ordinal: 2, toolName: "shell" })));
  return { c, merged };
}

// ---- builder fixtures (integration-shaped; no runtime claim) ----

function measuredStep(output = 10) {
  return {
    stepKey: STEP,
    sessionID: SESSION,
    assistantMessageID: MSG,
    output,
    tokens: { input: 2, output, reasoning: 1, cache: { read: 0, write: 0 } },
    costUSD: 0.001,
    rank: 1 as const,
  };
}

function allocationResult(output = 10) {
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

function attributionCall(overrides: Partial<ToolAttributionRecord> = {}): ToolAttributionRecord {
  return {
    callID: CALL,
    sessionID: SESSION,
    assistantMessageID: MSG,
    stepKey: STEP,
    promptKey: "prompt_1",
    promptConfidence: "low",
    promptBasis: "duplicate_call_id_conflict",
    toolName: "glob",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: {
      identityKey: "native:glob",
      sourceClass: "native",
      serverKey: null,
      rawServerName: null,
      normalizedTool: "glob",
      resolution: "native",
      confidence: "high",
      evidence: [],
      candidates: [],
      collision: false,
    },
    allocation: { classification: "estimated", row: null },
    corrections: 1,
    reason: "hook_after_completed_semantic_unknown;conflict:duplicate_call_id_conflict",
    evidence: ["hook.after.completed", "conflict:duplicate_call_id_conflict"],
    ...overrides,
  };
}

function baseInput(): SnapshotInput {
  return {
    steps: [],
    calls: [],
    allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: {
      calls: 0, completed: 0, failed: 0, beforeOnly: 0,
      corrections: 0, conflicts: 0, expired: 0, evicted: 0,
    },
    ledgerSnapshot: {
      sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0,
      expired: 0, corrections: 0, conflicts: 0,
    },
    reconciliation: [],
    unavailableSteps: [],
    terminalEvidenceSessions: [],
    evictionRecords: [],
    diagnostics: {
      collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural", partialConsumption: false },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: {
          indeterminate: 0, consistent_diagnostic: 0, negative_residual: 0,
          missing_snapshot: 0, invalid_inputs: 0,
        },
        negativeResidualSessions: [],
        indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    },
  };
}

function codes(snapshot: ReturnType<typeof buildAttributionSnapshot>): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

test("4C-L15-01: lower-ordinal start after a completed terminal preserves terminal, weight and evidence", () => {
  const { c, merged } = replayCompletedWithLowerStart();
  assert.equal(merged.startedOrdinal, 2);
  assert.equal(merged.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(merged.semanticOutcome, "lifecycle_completed_unknown");
  assert.equal(merged.endedOrdinal, 6);
  assert.deepEqual(merged.weight, { bytes: 20, ok: true });
  assert.ok(merged.evidence.includes("hook.after.completed"));
  assert.equal(duplicateConflicts(merged).length, 1);
  assert.equal(c.snapshot().conflicts, 1);
  assert.ok(merged.reason?.includes("duplicate_call_id_conflict"));
  assert.equal(c.listCalls().length, 1);
});

test("4C-L15-02: finalize after a merged terminal is a no-op with no downgrade", () => {
  const { c } = replayCompletedWithLowerStart();
  assert.deepEqual(c.finalize(), []);
  const retained = only(c.listCalls());
  assert.equal(retained.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(retained.semanticOutcome, "lifecycle_completed_unknown");
  assert.equal(retained.startedOrdinal, 2);
  assert.equal(retained.endedOrdinal, 6);
  assert.deepEqual(retained.weight, { bytes: 20, ok: true });
});

test("4C-L15-03: stale-seq guard survives a lower-ordinal duplicate merge", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ ordinal: 10 }));
  c.ingestEvent(ev("session.tool.called", { executed: true }, { seq: 1 }));
  c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 5 }));
  const merged = only(c.ingestHook(before({ ordinal: 2 })));
  assert.equal(merged.durable?.seq, 5); // merge preserved maxSeq

  const late = only(c.ingestEvent(ev("session.tool.failed", { executed: false }, { seq: 3 })));
  assert.equal(late.durable?.seq, 5); // no downgrade of authoritative seq
  assert.ok(late.evidence.some((item) => item.startsWith("correction:out_of_order:session.tool.failed:3")));
  assert.equal(late.lifecycle, "FAILED_LIFECYCLE"); // rank upgrade, never a lifecycle downgrade
  assert.equal(c.listCalls().length, 1);
});

test("4C-L15-04: a higher-rank terminal still upgrades after a duplicate merge", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ ordinal: 20 }));
  c.ingestEvent(ev("session.tool.called", { executed: true }, { seq: 1 }));
  c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 10 }));
  only(c.ingestHook(before({ ordinal: 2 })));

  const late = only(c.ingestEvent(ev("session.tool.failed", { executed: false }, { seq: 7 })));
  assert.equal(late.lifecycle, "FAILED_LIFECYCLE");
  assert.equal(late.semanticOutcome, "durable_failed");
  assert.equal(late.durable?.seq, 10);
  assert.ok(late.evidence.some((item) => item.startsWith("correction:out_of_order:session.tool.failed:7")));
});

test("4C-L15-05: canonical projection is byte-identical under start reordering [I]", () => {
  const projection = (order: Array<[number, string]>): string => {
    const c = createToolCorrelator();
    for (const [ordinal, toolName] of order) c.ingestHook(before({ ordinal, toolName }));
    const record = only(c.listCalls());
    return JSON.stringify({
      key: record.key,
      callID: record.callID,
      startedOrdinal: record.startedOrdinal,
      toolName: record.toolName,
      lifecycle: record.lifecycle,
      semanticOutcome: record.semanticOutcome,
      codemode: record.codemode,
      codemodeConfirmed: record.codemodeConfirmed,
      weight: record.weight ?? null,
      namespaceRaw: record.namespaceRaw ?? null,
    });
  };

  for (const [a, b] of [
    [[10, "shell"], [5, "glob"]],
    [[7, "shell"], [3, "glob"]],
  ] as Array<[[number, string], [number, string]]>) {
    assert.equal(projection([a, b]), projection([b, a]));
  }

  const c = createToolCorrelator();
  c.ingestHook(before({ ordinal: 10, toolName: "shell" }));
  c.ingestHook(before({ ordinal: 5, toolName: "glob" }));
  const canonical = only(c.listCalls());
  assert.equal(canonical.startedOrdinal, 5);
  assert.equal(canonical.toolName, "glob"); // MT-05: lowest ordinal wins
  assert.equal(duplicateConflicts(canonical).length, 1); // exactly one duplicate note
});

test("4C-L15-06: lower-ordinal conflicting identity wins; discarded identity is only a closed conflict basis", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({
    ordinal: 10, toolName: "shell", namespaceRaw: "ns_a", weight: { bytes: 20, ok: true },
  }));
  c.ingestHook(after({ status: "completed", ordinal: 11 }));
  const merged = only(c.ingestHook(before({ ordinal: 2, toolName: "glob", namespaceRaw: "ns_b" })));

  assert.equal(merged.startedOrdinal, 2);
  assert.equal(merged.toolName, "glob");
  assert.equal(merged.namespaceRaw, "ns_b");
  assert.equal(merged.lifecycle, "COMPLETED_LIFECYCLE"); // terminal preserved
  assert.deepEqual(merged.weight, { bytes: 20, ok: true }); // inherited when incoming omits it
  assert.equal(duplicateConflicts(merged).length, 1);
  assert.ok(merged.reason?.includes("duplicate_call_id_conflict"));

  const serialized = JSON.stringify(merged);
  for (const discarded of ["shell", "ns_a"]) {
    assert.ok(!serialized.includes(discarded), `discarded higher-ordinal identity leaked: ${discarded}`);
  }
  for (const item of merged.evidence) {
    assert.ok(!item.includes("shell") && !item.includes("ns_a"), "raw identity must not enter evidence");
  }
});

test("4C-L15-07: repeated duplicates keep one conflict and bounded evidence with truncation disclosure", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ ordinal: 50 }));
  for (let i = 0; i < 31; i += 1) {
    c.ingestEvent(ev("session.execution.interrupted", { reason: `r${i}` }, { seq: i + 1 }));
  }
  assert.equal(only(c.listCalls()).evidence.length, 32);

  c.ingestHook(before({ ordinal: 2 }));
  const merged = only(c.ingestHook(before({ ordinal: 3 })));
  assert.ok(merged.evidence.length <= 32);
  assert.ok(merged.evidence.includes("evidence_truncated"));
  assert.equal(duplicateConflicts(merged).length, 1);
  assert.ok(merged.evidence[0]?.startsWith("conflict:") || merged.evidence[0]?.startsWith("correction:"));
  assert.equal(c.snapshot().conflicts, 1);
  assert.equal(c.snapshot().corrections, 1);
  assert.equal(c.listCalls().length, 1);
});

test("4C-L15-08: merged conflict with a measured step is incomplete with an estimated weight-20 row", () => {
  const canonical = attributionCall();
  const snapshot = buildAttributionSnapshot({
    ...baseInput(),
    steps: [measuredStep(10)],
    calls: [canonical],
    allocationResults: [allocationResult(10)],
    toolSnapshot: {
      ...baseInput().toolSnapshot, calls: 1, completed: 1, conflicts: 1, corrections: 1,
    },
  });
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.ok(codes(snapshot).includes("call_conflict"));

  const step = snapshot.measuredSteps[0]!;
  const row = step.toolCalls[0]!.allocation.row;
  assert.equal(row?.allocationClass, "estimated");
  assert.equal(row?.weight, 20);
  assert.equal(row?.allocated, 10);
  assert.equal(step.conservation.allocated + step.conservation.unallocated, step.measuredOutput);
  assert.equal(step.conservation.equalsOutput, true);
  assert.equal(snapshot.conflictCount, 1);
});

test("4C-L15-09: zero-step terminal evidence plus a conflict is unavailable, never legitimate_empty", () => {
  const snapshot = buildAttributionSnapshot({
    ...baseInput(),
    calls: [attributionCall({ allocation: { classification: "unavailable", row: null } })],
    terminalEvidenceSessions: [SESSION],
    toolSnapshot: { ...baseInput().toolSnapshot, calls: 1, conflicts: 1 },
  });
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("call_conflict"));
  assert.ok(!codes(snapshot).includes("legitimate_empty_session"));
});

test("4C-L15-10: a capacity eviction stays a hard loss; duplicate merge at capacity does not evict", () => {
  // At the capacity boundary a duplicate start must merge in place, never call
  // makeCall()/evictForCapacity() and never fabricate an eviction record.
  const c = createToolCorrelator({ maxCalls: 2 });
  c.ingestHook(before({ callID: "call_a", ordinal: 10, weight: { bytes: 20, ok: true } }));
  c.ingestHook(after({ callID: "call_a", ordinal: 11, status: "completed" }));
  c.ingestHook(before({ callID: "call_b", ordinal: 2 }));
  const changed = c.ingestHook(before({ callID: "call_a", ordinal: 1 }));
  assert.ok(changed.every((record) => record.evicted !== true));
  assert.equal(c.snapshot().evicted, 0);
  assert.equal(c.snapshot().calls, 2);
  const canonical = byCall(c.listCalls(), "call_a");
  assert.equal(canonical.startedOrdinal, 1);
  assert.equal(canonical.lifecycle, "COMPLETED_LIFECYCLE"); // preserved, not fabricated
  assert.deepEqual(canonical.weight, { bytes: 20, ok: true });
  assert.ok(canonical.evidence.includes("hook.after.completed"));
  assert.equal(canonical.evicted, undefined);

  // A genuine capacity eviction remains hard and never fabricates MISSING_AFTER.
  const evictedCall = attributionCall({
    lifecycle: "COMPLETED_LIFECYCLE",
    evicted: true,
    reason: "hook_after_completed_semantic_unknown;EVICTED:call_cap_eviction",
    evidence: ["hook.before", "hook.after.completed", "conflict:duplicate_call_id_conflict", "evicted", "call_cap_eviction"],
  });
  const snapshot = buildAttributionSnapshot({
    ...baseInput(),
    calls: [evictedCall],
    terminalEvidenceSessions: [SESSION],
    evictionRecords: [{ sessionID: SESSION, callID: CALL, basis: "tool:capacity" }],
    toolSnapshot: { ...baseInput().toolSnapshot, calls: 1, completed: 1, conflicts: 1, evicted: 1 },
  });
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.ok(codes(snapshot).includes("tool_call_capacity_eviction"));
  assert.ok(codes(snapshot).includes("call_conflict"));
  assert.ok(!codes(snapshot).includes("legitimate_empty_session"));
  assert.equal(evictedCall.lifecycle, "COMPLETED_LIFECYCLE");
});
