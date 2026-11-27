/**
 * Phase 4C-3 — Agent D: replay validation for correlation, tools and plugin
 * cleanup (catalog rows 4C-D-01 … 4C-D-13 and 4C-D-19 … 4C-D-22).
 *
 * Frozen taxonomy used here:
 *   [I] byte identity only for canonical projections, deterministic reason
 *       order/status and sorted emitted arrays;
 *   [O] fixed-order deterministic only for prompt-binding order, terminal
 *       first-wins values, eviction victims and interruption corrections;
 *   [A] timestamps are never authority.
 *
 * The taxonomy carve-out is respected: for duplicate-callID records the
 * canonical projection (native key, startedOrdinal, terminal facts, weight,
 * confidence, counts, allocation row) is compared byte-for-byte, while raw
 * `reason`/`evidence` string order is compared only as a sorted multiset.
 *
 * All fixtures are deterministic and content-free. No network, credentials,
 * runtime scripts, global config or production edits.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { allocateStepOutput, type AllocationCall, type AllocationResult } from "../src/allocation/index.ts";
import type { NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import {
  correlationFinalityReasons,
  createCorrelator,
  type CorrelationInput,
  type CorrelationSummary,
  type Correlator,
} from "../src/correlation/index.ts";
import type { MeasuredStepView, UnavailableStepView } from "../src/ledger/types.ts";
import plugin from "../plugins/token-attribution-correlator/index.ts";
import {
  isFinalizeFlushedMissingAfter,
} from "../src/report/snapshot.ts";
import type {
  EvictionRecord,
  FinalityReasonCode,
  SnapshotInput,
  ToolAttributionRecord,
  ToolAttributionSnapshot,
} from "../src/report/index.ts";
import { buildAttributionSnapshot } from "../src/report/index.ts";
import {
  createEvictionRecordStore,
  createToolCorrelator,
  evictionFinalityReasons,
  type ToolCallRecord,
  type ToolHookPayload,
} from "../src/tools/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------

const SESSION = "ses_d";
const MSG = "msg_d";
const STEP = `${SESSION}:${MSG}`;
const SENTINEL = "SENTINEL_4CD22_content";

function cmp(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort(cmp);
}

function codes(snapshot: ToolAttributionSnapshot): FinalityReasonCode[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function tokens(output: number) {
  return { input: 0, output, reasoning: 0, cache: { read: 0, write: 0 } };
}

function nativeIdentity(toolName: string) {
  return {
    identityKey: `native:${toolName}`,
    sourceClass: "native" as const,
    serverKey: null,
    rawServerName: null,
    normalizedTool: toolName,
    resolution: "native" as const,
    confidence: "high" as const,
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function promptInput(
  sessionID: string,
  messageID: string,
  delivery: "steer" | "queue" = "steer",
  created = 1,
): CorrelationInput {
  return { source: "prompt", admission: { sessionID, messageID, delivery, created } };
}

function eventInput(
  eventType: string,
  data: Record<string, unknown> = {},
  created = 2,
  sessionID = SESSION,
): CorrelationInput {
  const event: NormalizedEvent = {
    eventType,
    eventID: null,
    created,
    sessionID,
    data: { sessionID, ...data } as unknown as SafeEventData,
  };
  return { source: "event", event };
}

function stepInput(assistantMessageID = MSG, created = 2, sessionID = SESSION): CorrelationInput {
  return eventInput("session.step.started", { assistantMessageID }, created, sessionID);
}

function summaryOf(correlator: Correlator): CorrelationSummary {
  const summary = correlator.snapshot().correlation;
  assert.ok(summary, "correlation summary must be present");
  return summary;
}

function sessionOf(summary: CorrelationSummary, sessionID: string) {
  const entry = summary.sessions.find((candidate) => candidate.sessionID === sessionID);
  assert.ok(entry, `missing summary entry for ${sessionID}`);
  return entry;
}

function baseInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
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
      sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0,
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
        verdicts: { indeterminate: 0, consistent_diagnostic: 0, negative_residual: 0, missing_snapshot: 0, invalid_inputs: 0 },
        negativeResidualSessions: [], indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    },
    ...overrides,
  };
}

interface MeasuredFixture {
  step: MeasuredStepView;
  call: ToolAttributionRecord;
  result: AllocationResult;
}

function measured(
  sessionID = SESSION,
  assistantMessageID = MSG,
  callID = "call_d",
  output = 10,
  weight = 10,
): MeasuredFixture {
  const stepKey = `${sessionID}:${assistantMessageID}`;
  const row = { callID, allocated: output, eligible: true, weight, allocationClass: "estimated" as const };
  const result: AllocationResult = {
    stepKey, output, rows: [row], allocated: output, unallocated: 0,
    status: "final", method: "output_weight_largest_remainder_v1", reasons: [],
  };
  const step: MeasuredStepView = {
    stepKey, sessionID, assistantMessageID, output,
    tokens: tokens(output), costUSD: 0, rank: 1,
  };
  const call: ToolAttributionRecord = {
    callID, sessionID, assistantMessageID, stepKey,
    promptKey: `${sessionID}:msg_prompt`,
    promptConfidence: "high",
    promptBasis: "singleton_active_in_turn",
    toolName: "shell",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: nativeIdentity("shell"),
    allocation: { classification: "estimated", row, reason: undefined },
    corrections: 0,
  };
  return { step, call, result };
}

function before(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    phase: "before",
    sessionID: SESSION,
    assistantMessageID: MSG,
    callID: "call_d",
    toolName: "shell",
    codemode: false,
    ordinal: 1,
    ...overrides,
  };
}

function after(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    ...before({ ordinal: 2 }),
    phase: "after",
    status: "completed",
    ...overrides,
  };
}

interface EventOptions {
  seq?: number;
  id?: string;
  created?: number;
  aggregateID?: string;
}

function toolEvent(eventType: string, data: Record<string, unknown> = {}, options: EventOptions = {}): NormalizedEvent {
  const sessionID = typeof data.sessionID === "string" ? data.sessionID : SESSION;
  return {
    eventType,
    eventID: options.id ?? `evt_${eventType}_${options.seq ?? "x"}`,
    created: options.created ?? 1,
    ...(options.seq === undefined ? {} : {
      durable: { aggregateID: options.aggregateID ?? "agg_d", seq: options.seq, version: 2 },
    }),
    sessionID,
    data: {
      sessionID,
      assistantMessageID: MSG,
      callID: "call_d",
      ...data,
    } as unknown as SafeEventData,
  };
}

function only(records: ToolCallRecord[]): ToolCallRecord {
  assert.equal(records.length, 1, "expected exactly one emitted record");
  return records[0]!;
}

/** Taxonomy carve-out: canonical projection excludes raw reason/evidence order. */
function canonicalProjection(record: ToolCallRecord) {
  const { reason: _reason, evidence: _evidence, ...canonical } = record;
  return canonical;
}

function reasonSegments(record: ToolCallRecord): string[] {
  return sorted((record.reason ?? "").split(";").filter((part) => part.length > 0));
}

// ---------------------------------------------------------------------------
// 4C-D-01 … 4C-D-13
// ---------------------------------------------------------------------------

test("4C-D-01 exact correlation replay: identical streams yield byte-identical records and snapshot [I]", () => {
  const sequence: CorrelationInput[] = [
    promptInput(SESSION, "p1", "steer", 1),
    stepInput("m1", 2),
    eventInput("session.execution.succeeded", {}, 3),
    eventInput("session.idle", {}, 4),
    promptInput(SESSION, "p2", "queue", 5),
    eventInput("session.execution.started", {}, 6),
    eventInput("session.inbox.cancelled", { inboxID: "p2" }, 7),
    eventInput("collector.gap", {}, 8),
  ];

  function replay(): string {
    const correlator = createCorrelator();
    const records = sequence.flatMap((input) => correlator.ingest(input));
    const stop = correlator.stop();
    return JSON.stringify({ records, stop, snapshot: correlator.snapshot() });
  }

  assert.equal(replay(), replay(), "two identical replays must be byte-identical");

  const correlator = createCorrelator();
  correlator.ingest(promptInput(SESSION, "p", "steer", 1));
  const bound = correlator.ingest(stepInput("m", 2));
  assert.equal(bound.length, 1, "one binding record only");
  assert.deepEqual(correlator.ingest(promptInput(SESSION, "p", "steer", 1)), [], "duplicate admission emits nothing");
  assert.deepEqual(correlator.ingest(stepInput("m", 3)), [], "duplicate step emits nothing");
  assert.equal(correlator.snapshot().bindings, 1, "no double emit into state");
});

test("4C-D-02 prompt-binding permutation: two steer prompts stay ambiguous with no forced pick [O]", () => {
  function replay(order: readonly string[]) {
    const correlator = createCorrelator();
    for (const [index, id] of order.entries()) correlator.ingest(promptInput(SESSION, id, "steer", index + 1));
    return onlyBinding(correlator.ingest(stepInput("m", 10)));
  }

  function onlyBinding(records: ReturnType<Correlator["ingest"]>) {
    const binding = records.find((record) => record.kind === "binding");
    assert.ok(binding, "missing binding record");
    return binding;
  }

  const forward = replay(["pA", "pB"]);
  const reverse = replay(["pB", "pA"]);
  for (const binding of [forward, reverse]) {
    assert.equal(binding.status, "ambiguous");
    assert.equal(binding.confidence, "low");
    assert.equal(binding.promptKey, null, "never force a single winner");
    assert.deepEqual(sorted(binding.candidates ?? []), [`${SESSION}:pA`, `${SESSION}:pB`]);
  }
  assert.deepEqual(forward.candidates, [`${SESSION}:pA`, `${SESSION}:pB`]);
  assert.deepEqual(reverse.candidates, [`${SESSION}:pB`, `${SESSION}:pA`]);

  const promptless = createCorrelator();
  const promptlessBinding = onlyBinding(promptless.ingest(stepInput("m", 1)));
  assert.equal(promptlessBinding.status, "promptless");
  assert.equal(promptlessBinding.promptKey, null);
  assert.deepEqual(promptless.ingest(stepInput("m", 2)), [], "duplicate step is a no-op");

  const single = createCorrelator();
  single.ingest(promptInput(SESSION, "pA", "steer", 1));
  const bound = onlyBinding(single.ingest(stepInput("m", 2)));
  assert.equal(bound.status, "bound");
  assert.equal(bound.confidence, "high");
});

test("4C-D-03 terminal authority: first terminal wins under every ordered pair; no second record [O]", () => {
  const terminals = [
    { type: "session.execution.succeeded", basis: "execution_succeeded_confirmed", status: "COMPLETED" },
    { type: "session.idle", basis: "idle_unconfirmed", status: "COMPLETED" },
    { type: "session.execution.failed", basis: "execution_failed", status: "FAILED" },
  ] as const;

  for (const [firstIndex, first] of terminals.entries()) {
    for (const [secondIndex, second] of terminals.entries()) {
      if (firstIndex === secondIndex) continue;
      for (const ordered of [[first, second], [second, first]]) {
        const correlator = createCorrelator();
        correlator.ingest(promptInput(SESSION, "p", "steer", 1));
        correlator.ingest(stepInput("m", 2));
        const emitted = [
          ...correlator.ingest(eventInput(ordered[0]!.type, {}, 3)),
          ...correlator.ingest(eventInput(ordered[1]!.type, {}, 4)),
        ];
        const finalRecords = emitted.filter(
          (record) => record.kind === "prompt"
            && ["COMPLETED", "FAILED", "INTERRUPTED"].includes(record.status),
        );
        assert.equal(finalRecords.length, 1, "exactly one terminal record");
        assert.equal(finalRecords[0]!.status, ordered[0]!.status);
        assert.equal(finalRecords[0]!.basis, ordered[0]!.basis);
        assert.equal(finalRecords[0]!.promptKey, `${SESSION}:p`, "no retroactive rekey");
      }
    }
  }
});

test("4C-D-04 cancellation degradation: only cancellation after binding is hard; no retro rekey [O]", () => {
  const beforeBinding = createCorrelator();
  beforeBinding.ingest(promptInput(SESSION, "q", "queue", 1));
  const early = beforeBinding.ingest(eventInput("session.inbox.cancelled", { inboxID: "q" }, 2));
  assert.equal(early.length, 1);
  assert.equal(early[0]!.status, "CANCELLED");
  const earlySummary = summaryOf(beforeBinding);
  const earlyEntry = earlySummary.sessions.find((session) => session.sessionID === SESSION);
  assert.equal(earlyEntry?.cancelledWithStep ?? 0, 0);
  assert.deepEqual(correlationFinalityReasons(earlySummary, [SESSION]), []);

  const afterBinding = createCorrelator();
  afterBinding.ingest(promptInput(SESSION, "p", "steer", 1));
  const binding = afterBinding.ingest(stepInput("m", 2)).find((record) => record.kind === "binding");
  assert.ok(binding);
  const late = afterBinding.ingest(eventInput("session.inbox.cancelled", { inboxID: "p" }, 3));
  assert.equal(late.length, 1);
  assert.equal(late[0]!.status, "CANCELLED");
  assert.ok(late.every((record) => record.kind !== "binding"), "no retroactive rekey");
  assert.equal(binding.promptKey, `${SESSION}:p`);
  const summary = summaryOf(afterBinding);
  assert.equal(sessionOf(summary, SESSION).cancelledWithStep, 1);
  assert.deepEqual(correlationFinalityReasons(summary, [SESSION]), [
    { code: "allocation_incomplete", sessions: [SESSION] },
  ]);
});

test("4C-D-05 degradation emits no records: gap is diagnostic-only, conflict/ooo are signals [O]/[I]", () => {
  const signals = ["collector.gap", "collector.conflict", "collector.out_of_order"] as const;
  const correlator = createCorrelator();
  correlator.ingest(promptInput(SESSION, "p", "steer", 1));
  correlator.ingest(stepInput("m", 2));
  for (const signal of signals) {
    assert.deepEqual(correlator.ingest(eventInput(signal, {}, 3)), [], `${signal} must emit no records`);
  }
  const summary = summaryOf(correlator);
  assert.equal(summary.gapSignals, 1);
  const entry = sessionOf(summary, SESSION);
  assert.equal(entry.conflictSignals, 1);
  assert.equal(entry.outOfOrderSignals, 1);
  assert.equal(entry.degraded, true);
  assert.deepEqual(correlationFinalityReasons(summary, [SESSION]), [
    { code: "correlation_degraded", sessions: [SESSION], detail: "collector_conflict" },
  ]);

  for (const signal of signals) {
    const isolated = createCorrelator();
    isolated.ingest(promptInput(SESSION, "p", "steer", 1));
    isolated.ingest(stepInput("m", 2));
    isolated.ingest(eventInput(signal, {}, 3));
    const reasons = correlationFinalityReasons(summaryOf(isolated), [SESSION]);
    if (signal === "collector.gap") assert.deepEqual(reasons, [], "gap never becomes a reason");
    else assert.deepEqual(reasons.map((reason) => reason.code), ["correlation_degraded"]);
  }
});

test("4C-D-06 F-02 red: sessionsTruncated and per-session saturated both force non-final [O]/[I]", () => {
  // 257 bound+degraded sessions exceed the default 256 summary-session cap.
  const truncated = createCorrelator();
  for (let index = 0; index < 257; index += 1) {
    const sessionID = `ses_${String(index).padStart(3, "0")}`;
    truncated.ingest(promptInput(sessionID, "p", "steer", index + 1));
    truncated.ingest(stepInput("m", index + 2, sessionID));
    truncated.ingest(eventInput("collector.conflict", {}, index + 3, sessionID));
  }
  const truncatedSummary = summaryOf(truncated);
  assert.equal(truncatedSummary.sessions.length, 256);
  assert.equal(truncatedSummary.sessionsTruncated, true);
  const droppedSession = "ses_256";
  assert.ok(!truncatedSummary.sessions.some((session) => session.sessionID === droppedSession));

  const droppedFixture = measured(droppedSession, "m", "call_dropped", 10, 10);
  const droppedSnapshot = buildAttributionSnapshot(baseInput({
    steps: [droppedFixture.step],
    calls: [droppedFixture.call],
    allocationResults: [droppedFixture.result],
    diagnostics: { ...baseInput().diagnostics, correlation: truncatedSummary },
    terminalEvidenceSessions: [droppedSession],
  }));
  assertSnapshotV2(droppedSnapshot);
  assert.notEqual(droppedSnapshot.status, "final", "sessionsTruncated must force non-final");
  assert.ok(codes(droppedSnapshot).includes("allocation_incomplete"));
  assert.equal(droppedSnapshot.measuredSteps[0]!.toolCalls[0]!.promptConfidence, "low");
  assert.equal(droppedSnapshot.measuredSteps[0]!.toolCalls[0]!.promptBasis, "correlation_degraded");
  assert.equal(droppedSnapshot.diagnostics.correlation?.sessionsTruncated, true, "cap counter must not be normalized away");

  // Saturation on a retained, attributed session has the same backstop.
  const saturated = createCorrelator();
  saturated.ingest(promptInput(SESSION, "p", "steer", 1));
  saturated.ingest(stepInput("m", 2));
  for (let index = 0; index < 1026; index += 1) {
    saturated.ingest(eventInput("collector.conflict", {}, index + 3));
  }
  const saturatedSummary = summaryOf(saturated);
  const saturatedEntry = sessionOf(saturatedSummary, SESSION);
  assert.equal(saturatedEntry.conflictSignals, 1024);
  assert.equal(saturatedEntry.saturated, true);
  assert.equal(saturatedSummary.sessionsTruncated, false);

  const saturatedFixture = measured(SESSION, "m", "call_saturated", 10, 10);
  const saturatedSnapshot = buildAttributionSnapshot(baseInput({
    steps: [saturatedFixture.step],
    calls: [saturatedFixture.call],
    allocationResults: [saturatedFixture.result],
    diagnostics: { ...baseInput().diagnostics, correlation: saturatedSummary },
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(saturatedSnapshot);
  assert.notEqual(saturatedSnapshot.status, "final", "per-session saturated must force non-final");
  assert.ok(codes(saturatedSnapshot).includes("allocation_incomplete"));
  assert.equal(saturatedSnapshot.diagnostics.correlation?.sessions[0]!.saturated, true);
  assert.equal(saturatedSnapshot.measuredSteps[0]!.toolCalls[0]!.promptConfidence, "low");
});

test("4C-D-07 F-05 red: duplicate callID keeps lowest-ordinal codemode and discards higher weight [I]", () => {
  function replay(lowHasWeight: boolean, lowFirst: boolean) {
    const correlator = createToolCorrelator();
    const low = before({
      ordinal: 1,
      codemode: true,
      ...(lowHasWeight ? { weight: { bytes: 10, ok: true } } : {}),
    });
    const high = before({ ordinal: 5, codemode: false, weight: { bytes: 99, ok: true } });
    for (const payload of lowFirst ? [low, high] : [high, low]) correlator.ingestHook(payload);
    return { record: only(correlator.listCalls()), counters: correlator.snapshot() };
  }

  for (const lowHasWeight of [true, false]) {
    const forward = replay(lowHasWeight, true);
    const reverse = replay(lowHasWeight, false);
    for (const { record, counters } of [forward, reverse]) {
      assert.equal(record.startedOrdinal, 1, "lowest ordinal is canonical");
      assert.equal(record.codemode, true, "lowest-ordinal codemode must survive both arrival orders");
      assert.equal(record.codemodeConfirmed, true, "codemode confirmation is sticky");
      assert.equal(counters.calls, 1);
      assert.equal(counters.conflicts, 1);
      if (lowHasWeight) assert.deepEqual(record.weight, { bytes: 10, ok: true });
      else assert.equal(record.weight, undefined, "discarded higher-ordinal weight must not be inherited");
    }
    // Canonical projection is [I]; raw reason/evidence order is [O].
    assert.equal(
      JSON.stringify(canonicalProjection(forward.record)),
      JSON.stringify(canonicalProjection(reverse.record)),
    );
    assert.deepEqual(sorted(forward.record.evidence), sorted(reverse.record.evidence));
    assert.deepEqual(reasonSegments(forward.record), reasonSegments(reverse.record));
  }
});

test("4C-D-08 F-05 regression: nested low ordinal stays nested; no nested estimated row [I]", () => {
  function replay(lowFirst: boolean) {
    const correlator = createToolCorrelator();
    const nested = before({ ordinal: 1, codemode: true });
    const nonNested = before({ ordinal: 5, codemode: false, weight: { bytes: 99, ok: true } });
    for (const payload of lowFirst ? [nested, nonNested] : [nonNested, nested]) correlator.ingestHook(payload);
    return only(correlator.listCalls());
  }

  const records = [replay(true), replay(false)];
  for (const record of records) {
    assert.equal(record.startedOrdinal, 1);
    assert.equal(record.codemode, true, "nested identity must not be overwritten by a higher ordinal");
    assert.equal(record.weight, undefined, "non-nested higher ordinal weight must not be inherited");
  }
  assert.equal(JSON.stringify(canonicalProjection(records[0]!)), JSON.stringify(canonicalProjection(records[1]!)));

  const record = records[0]!;
  const allocationCall: AllocationCall = {
    callID: record.callID,
    ordinal: record.startedOrdinal,
    eligible: record.codemodeConfirmed ? !record.codemode : false,
    weight: record.weight?.bytes,
    codemode: record.codemode,
  };
  const allocation = allocateStepOutput({
    stepKey: STEP, sessionID: SESSION, assistantMessageID: MSG, output: 100, calls: [allocationCall],
  });
  const row = allocation.rows.find((candidate) => candidate.callID === record.callID);
  assert.ok(row);
  assert.equal(row.allocationClass, "unavailable");
  assert.equal(row.reason, "nested_codemode_not_model_emitted");
  assert.equal(row.allocated, 0);
  assert.equal(allocation.unallocated, 100);

  const call: ToolAttributionRecord = {
    callID: record.callID,
    sessionID: SESSION,
    assistantMessageID: MSG,
    stepKey: STEP,
    promptKey: null,
    toolName: record.toolName,
    lifecycle: record.lifecycle,
    semanticOutcome: record.semanticOutcome,
    identity: nativeIdentity("shell"),
    allocation: { classification: "unavailable", row, reason: row.reason },
    corrections: record.corrections,
  };
  const snapshot = buildAttributionSnapshot(baseInput({
    steps: [{ stepKey: STEP, sessionID: SESSION, assistantMessageID: MSG, output: 100, tokens: tokens(100), costUSD: 0, rank: 1 }],
    calls: [call],
    allocationResults: [allocation],
    terminalEvidenceSessions: [SESSION],
    toolSnapshot: { ...baseInput().toolSnapshot, conflicts: 1 },
  }));
  assertSnapshotV2(snapshot);
  assert.deepEqual(snapshot.mcpRollups, [], "nested call must never create an MCP rollup");
  assert.equal(snapshot.measuredSteps[0]!.toolCalls[0]!.allocation.row?.allocationClass, "unavailable");
  assert.ok(snapshot.measuredSteps.every((s) => s.toolCalls.every((c) => c.allocation.classification === "unavailable")),
    "no nested estimated row");
});

test("4C-D-09 tool terminal rank: cross-channel max rank wins; same-channel first wins [I]/[O]", () => {
  type Terminal = "hookError" | "durableFailed" | "hookCompleted" | "durableSuccess";
  const rank: Record<Terminal, number> = {
    hookError: 4, durableFailed: 3, hookCompleted: 2, durableSuccess: 1,
  };
  const hookSuccess = (kind: Terminal) => kind === "hookCompleted" || kind === "durableSuccess";
  function expectedFor(applied: readonly Terminal[]): { lifecycle: string; outcome: string } {
    if (applied.includes("hookError")) return { lifecycle: "FAILED_LIFECYCLE", outcome: "hook_error" };
    if (applied.includes("durableFailed")) {
      return {
        lifecycle: applied.includes("hookCompleted") ? "FAILED_LIFECYCLE" : "UNKNOWN_TOOL_FAILED",
        outcome: "durable_failed",
      };
    }
    return { lifecycle: "COMPLETED_LIFECYCLE", outcome: "lifecycle_completed_unknown" };
  }

  function apply(correlator: ReturnType<typeof createToolCorrelator>, terminal: Terminal, ordinal: number): void {
    if (terminal === "hookError") correlator.ingestHook(after({ status: "error", ordinal }));
    else if (terminal === "hookCompleted") correlator.ingestHook(after({ status: "completed", ordinal }));
    else if (terminal === "durableFailed") {
      correlator.ingestEvent(toolEvent("session.tool.failed", { executed: false }, { seq: 1 }));
    } else {
      correlator.ingestEvent(toolEvent("session.tool.success", { executed: true }, { seq: 1 }));
    }
  }

  const terminals: Terminal[] = ["hookError", "durableFailed", "hookCompleted", "durableSuccess"];
  for (const [leftIndex, left] of terminals.entries()) {
    for (const [rightIndex, right] of terminals.entries()) {
      if (leftIndex >= rightIndex) continue;
      const hookChannel = (kind: Terminal) => kind === "hookError" || kind === "hookCompleted";
      if (hookChannel(left) === hookChannel(right)) continue; // same channel handled below
      const expected = expectedFor([left, right]);
      const projections: string[] = [];
      for (const ordered of [[left, right], [right, left]]) {
        const correlator = createToolCorrelator();
        correlator.ingestHook(before());
        apply(correlator, ordered[0]!, 2);
        apply(correlator, ordered[1]!, 3);
        const record = only(correlator.listCalls());
        assert.equal(record.lifecycle, expected.lifecycle);
        assert.equal(record.semanticOutcome, expected.outcome);
        assert.equal(correlator.snapshot().conflicts, hookSuccess(left) === hookSuccess(right) ? 0 : 1);
        projections.push(JSON.stringify(canonicalProjection(record)));
      }
      assert.equal(projections[0], projections[1], "cross-channel canonical projection is [I]");
    }
  }

  // Same hook channel: changed after status is one conflict; first value wins.
  for (const ordered of [["completed", "error"], ["error", "completed"]] as const) {
    const correlator = createToolCorrelator();
    correlator.ingestHook(before());
    correlator.ingestHook(after({ status: ordered[0], ordinal: 2 }));
    const record = only(correlator.ingestHook(after({ status: ordered[1], ordinal: 3 })));
    assert.equal(record.lifecycle, ordered[0] === "completed" ? "COMPLETED_LIFECYCLE" : "FAILED_LIFECYCLE");
    assert.ok(record.evidence.includes("conflict:hook_status_change"));
    assert.equal(correlator.snapshot().conflicts, 1);
  }

  // Same durable channel: higher seq is authoritative; supersede is a correction.
  const durable = createToolCorrelator();
  durable.ingestHook(before());
  durable.ingestEvent(toolEvent("session.tool.success", { executed: true }, { seq: 1 }));
  const superseded = only(durable.ingestEvent(toolEvent("session.tool.failed", { executed: false }, { seq: 2 })));
  assert.equal(superseded.lifecycle, "UNKNOWN_TOOL_FAILED", "before-only durable failure is unknown-tool failed");
  assert.ok(superseded.evidence.some((item) => item.startsWith("correction:durable_terminal_supersede")));
  assert.equal(durable.snapshot().conflicts, 0);
});

test("4C-D-10 terminal preservation: all 3! permutations keep canonical bytes; evidence order is [O]", () => {
  const observations: ToolHookPayload[] = [
    before({ ordinal: 5, codemode: false }),
    after({ ordinal: 6, status: "completed", codemode: false }),
    before({ ordinal: 2, codemode: false }),
  ];
  const permutations = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  const canonical: string[] = [];
  const evidence: string[][] = [];
  const reasons: string[][] = [];
  for (const permutation of permutations) {
    const correlator = createToolCorrelator();
    for (const index of permutation) correlator.ingestHook(observations[index]!);
    const record = only(correlator.listCalls());
    assert.equal(correlator.snapshot().calls, 1);
    assert.equal(correlator.snapshot().conflicts, 1);
    assert.equal(record.startedOrdinal, 2);
    assert.equal(record.endedOrdinal, 6);
    assert.equal(record.lifecycle, "COMPLETED_LIFECYCLE");
    canonical.push(JSON.stringify(canonicalProjection(record)));
    evidence.push(sorted(record.evidence));
    reasons.push(reasonSegments(record));
  }
  for (const projection of canonical) assert.equal(projection, canonical[0], "canonical projection is [I]");
  for (const multiset of evidence) assert.deepEqual(multiset, evidence[0], "evidence sorted multiset is stable");
  for (const segments of reasons) assert.deepEqual(segments, reasons[0], "reason sorted segments are stable");
});

test("4C-D-11 missing-after authority: only finalize flush is missing-after; no double label [I]", () => {
  const flushed = createToolCorrelator();
  flushed.ingestHook(before());
  const flushRecord = only(flushed.finalize());
  assert.equal(flushRecord.lifecycle, "MISSING_AFTER");
  assert.equal(flushRecord.reason, "finalize_flush_no_terminal");
  assert.equal(isFinalizeFlushedMissingAfter(flushRecord), true);

  const aged = createToolCorrelator({ maxAgeMs: 100 });
  aged.ingestHook(before({ created: 1 }));
  // The advancing event names a different call, so the original call retains
  // its own creation value and is aged out rather than touched forward.
  const ageRecords = aged.ingestEvent(
    toolEvent("session.tool.called", { callID: "call_other", executed: true }, { seq: 1, created: 1000 }),
  );
  const ageRecord = ageRecords.find((record) => record.reason === "EXPIRED:age_cap");
  assert.ok(ageRecord, "age cap must emit an explicit expiry");
  assert.equal(ageRecord.lifecycle, "MISSING_AFTER");
  assert.equal(ageRecord.reason, "EXPIRED:age_cap");
  assert.equal(isFinalizeFlushedMissingAfter(ageRecord), false);

  const capped = createToolCorrelator({ maxCalls: 1 });
  capped.ingestHook(before({ callID: "call_a", ordinal: 1 }));
  capped.ingestHook(after({ callID: "call_a", ordinal: 2, status: "completed" }));
  const evictionRecords = capped.ingestHook(before({ callID: "call_b", ordinal: 3 }));
  const evictionRecord = evictionRecords.find((record) => record.evicted === true);
  assert.ok(evictionRecord, "capacity eviction must be explicit");
  assert.equal(evictionRecord.callID, "call_a");
  assert.equal(evictionRecord.evicted, true);
  assert.equal(evictionRecord.lifecycle, "COMPLETED_LIFECYCLE", "terminal state survives eviction");
  assert.equal(isFinalizeFlushedMissingAfter(evictionRecord), false);

  function snapshotFor(record: ToolCallRecord, expired: number, evicted: number) {
    const fixture = measured(SESSION, MSG, record.callID, 10, 10);
    return buildAttributionSnapshot(baseInput({
      steps: [fixture.step],
      calls: [{
        ...fixture.call,
        lifecycle: record.lifecycle,
        semanticOutcome: record.semanticOutcome,
        reason: record.reason,
        evidence: record.evidence,
        ...(record.evicted ? { evicted: true } : {}),
      }],
      allocationResults: [fixture.result],
      toolSnapshot: { ...baseInput().toolSnapshot, expired, evicted },
      terminalEvidenceSessions: [SESSION],
      evictionRecords: record.evicted ? [{ sessionID: SESSION, callID: record.callID, basis: "tool:capacity" }] : [],
    }));
  }

  const flushSnapshot = snapshotFor(flushRecord, 0, 0);
  const ageSnapshot = snapshotFor(ageRecord, 1, 0);
  const evictionSnapshot = snapshotFor(evictionRecord, 0, 1);
  for (const snapshot of [flushSnapshot, ageSnapshot, evictionSnapshot]) assertSnapshotV2(snapshot);
  assert.deepEqual(codes(flushSnapshot), ["allocation_incomplete"]);
  assert.deepEqual(codes(ageSnapshot), ["tool_call_age_expiry"]);
  assert.deepEqual(codes(evictionSnapshot), ["tool_call_capacity_eviction"]);
  assert.equal(flushSnapshot.status, "incomplete");
  assert.ok(!codes(ageSnapshot).includes("allocation_incomplete"));
  assert.ok(!codes(evictionSnapshot).includes("allocation_incomplete"));
});

test("4C-D-12 interruption before/after finalize: non-final plus correction, no stream reason/counter [I]/[O]", () => {
  function snapshotFor(record: ToolCallRecord, corrections: number) {
    const fixture = measured(SESSION, MSG, record.callID, 10, 10);
    const snapshot = buildAttributionSnapshot(baseInput({
      steps: [fixture.step],
      calls: [{
        ...fixture.call,
        lifecycle: record.lifecycle,
        semanticOutcome: record.semanticOutcome,
        reason: record.reason,
        evidence: record.evidence,
      }],
      allocationResults: [fixture.result],
      toolSnapshot: { ...baseInput().toolSnapshot, corrections },
      terminalEvidenceSessions: [SESSION],
    }));
    assertSnapshotV2(snapshot);
    assert.notEqual(snapshot.status, "final");
    assert.ok(codes(snapshot).includes("allocation_incomplete"));
    assert.ok(!codes(snapshot).includes("stream_abort"));
    assert.ok(!codes(snapshot).includes("collection_error"));
    assert.ok(!codes(snapshot).includes("cleanup_incomplete"));
    return snapshot;
  }

  const beforeFinalize = createToolCorrelator();
  beforeFinalize.ingestHook(before({ weight: { bytes: 10, ok: true } }));
  const interrupted = only(beforeFinalize.ingestEvent(
    toolEvent("session.execution.interrupted", { reason: "user_stop" }, { id: "evt_interrupt_before" }),
  ));
  assert.equal(interrupted.lifecycle, "INTERRUPTED");
  assert.equal(interrupted.semanticOutcome, "interrupted");
  assert.equal(interrupted.reason, "session_execution_interrupted");
  assert.ok(interrupted.evidence.includes("execution.interrupted:user_stop"));
  assert.ok(!interrupted.evidence.includes("finalize"));
  const beforeSnapshot = snapshotFor(interrupted, beforeFinalize.snapshot().corrections);
  assert.equal(beforeSnapshot.correctionCount, 0);

  const afterFinalize = createToolCorrelator();
  afterFinalize.ingestHook(before({ weight: { bytes: 10, ok: true } }));
  const missing = only(afterFinalize.finalize());
  assert.equal(missing.reason, "finalize_flush_no_terminal");
  const corrected = only(afterFinalize.ingestEvent(
    toolEvent("session.execution.interrupted", { reason: "user_stop" }, { id: "evt_interrupt_after" }),
  ));
  assert.equal(corrected.lifecycle, "INTERRUPTED", "late interruption corrects the flush label");
  assert.equal(corrected.reason, "session_execution_interrupted");
  assert.ok(corrected.evidence.includes("finalize"));
  assert.ok(corrected.evidence.includes("execution.interrupted:user_stop"));
  assert.ok(JSON.stringify(corrected.reason).indexOf("finalize_flush_no_terminal") < 0);
  const afterSnapshot = snapshotFor(corrected, afterFinalize.snapshot().corrections);
  assert.equal(afterSnapshot.measuredSteps[0]!.toolCalls[0]!.allocation.row?.allocationClass, "estimated");
});

test("4C-D-13 age/capacity eviction: deterministic victim, terminal preserved, bounded backstop [I]/[O]", () => {
  function replay(order: "forward" | "reverse") {
    const correlator = createToolCorrelator({ maxCalls: 2 });
    const definitions = [
      { callID: "call_a", ordinal: 1, terminal: true },
      { callID: "call_b", ordinal: 2, terminal: false },
      { callID: "call_c", ordinal: 3, terminal: false },
    ] as const;
    const sequence = order === "forward" ? definitions : [...definitions].reverse();
    const emitted: ToolCallRecord[] = [];
    for (const definition of sequence) {
      emitted.push(...correlator.ingestHook(before({
        callID: definition.callID, ordinal: definition.ordinal,
      })));
      if (definition.terminal) {
        emitted.push(...correlator.ingestHook(after({
          callID: definition.callID, ordinal: definition.ordinal + 10, status: "completed",
        })));
      }
    }
    return {
      emitted: JSON.stringify(emitted),
      live: JSON.stringify(correlator.listCalls()),
      counters: JSON.stringify(correlator.snapshot()),
    };
  }
  assert.equal(replay("forward").emitted, replay("forward").emitted, "same order is byte-stable");
  assert.equal(replay("reverse").live, replay("reverse").live, "same order is byte-stable");

  function liveVictim(order: "forward" | "reverse") {
    const correlator = createToolCorrelator({ maxCalls: 2 });
    const sequence = order === "forward" ? [1, 2, 3] : [3, 2, 1];
    let evicted: ToolCallRecord | undefined;
    for (const ordinal of sequence) {
      const records = correlator.ingestHook(before({ callID: `call_${ordinal}`, ordinal }));
      if (ordinal === 1) correlator.ingestHook(after({ callID: "call_1", ordinal: 10, status: "completed" }));
      evicted = records.find((record) => record.evicted === true) ?? evicted;
    }
    assert.ok(evicted, "capacity eviction must be explicit");
    assert.equal(correlator.listCalls().length, 2);
    assert.equal(correlator.snapshot().evicted, 1);
    assert.ok(evicted.evidence.includes("call_cap_eviction"));
    return evicted;
  }
  assert.equal(liveVictim("forward").lifecycle, "COMPLETED_LIFECYCLE", "terminal survives eviction");
  assert.equal(liveVictim("reverse").lifecycle, "BEFORE_ONLY");
  assert.ok(!liveVictim("reverse").lifecycle.includes("MISSING_AFTER"), "no fabricated missing-after");

  function fillStore(count: number, perSession: boolean) {
    const store = createEvictionRecordStore();
    for (let index = 0; index < count; index += 1) {
      const record: EvictionRecord = {
        ...(perSession ? { sessionID: "ses_cap" } : { sessionID: `ses_${String(index).padStart(4, "0")}` }),
        callID: `call_${index}`,
        basis: "tool:capacity",
      };
      store.add(record);
    }
    return store;
  }
  const perSessionStore = fillStore(65, true);
  assert.equal(perSessionStore.records().length, 64);
  assert.equal(perSessionStore.truncated(), true);
  const globalStore = fillStore(4097, false);
  assert.equal(globalStore.records().length, 4096);
  assert.equal(globalStore.truncated(), true);
  assert.deepEqual(fillStore(4097, false).records(), globalStore.records());
  const backstop = evictionFinalityReasons(globalStore.records(), {
    evicted: 0, expired: 0, truncated: globalStore.truncated(),
  });
  assert.ok(backstop.reasons.some((reason) => reason.code === "tool_call_capacity_eviction"));
  assert.ok(backstop.reasons.some((reason) => reason.code === "ephemeral_eviction_overlap"));

  const fixture = measured(SESSION, MSG, "call_evicted", 10, 10);
  const pluginShapedInput = baseInput({
    steps: [fixture.step],
    calls: [{ ...fixture.call, evicted: true, reason: "hook_after_completed_semantic_unknown;EVICTED:call_cap_eviction" }],
    allocationResults: [fixture.result],
    terminalEvidenceSessions: [SESSION],
    toolSnapshot: { ...baseInput().toolSnapshot, evicted: 1 },
    evictionRecords: [{ sessionID: SESSION, callID: "call_evicted", basis: "tool:capacity" }],
  });
  const first = buildAttributionSnapshot(pluginShapedInput);
  const second = buildAttributionSnapshot(pluginShapedInput);
  assert.equal(JSON.stringify(first), JSON.stringify(second), "plugin-shape snapshot is [I]");
  assertSnapshotV2(first);
  assert.ok(codes(first).includes("tool_call_capacity_eviction"));
  assert.equal(first.evictionCount, 1, "toolSnapshot.evicted counter backstop is never normalized away");
});

// ---------------------------------------------------------------------------
// 4C-D-19 … 4C-D-22
// ---------------------------------------------------------------------------

test("4C-D-19 subagent accounting isolation: reused callID across parent and child never pools tokens [I]", () => {
  const correlator = createToolCorrelator();
  const tuples = [
    { sessionID: "ses_parent", assistantMessageID: "msg_parent", callID: "call_shared" },
    { sessionID: "ses_child", assistantMessageID: "msg_child", callID: "call_shared" },
  ] as const;
  let ordinal = 1;
  for (const tuple of tuples) {
    correlator.ingestHook(before({
      sessionID: tuple.sessionID,
      assistantMessageID: tuple.assistantMessageID,
      callID: tuple.callID,
      ordinal: ordinal++,
      weight: { bytes: 20, ok: true },
    }));
  }
  correlator.finalize();
  const records = correlator.listCalls();
  assert.equal(records.length, 2);
  assert.equal(new Set(records.map((record) => record.key)).size, 2, "two distinct native keys");
  for (const record of records) {
    assert.equal(record.key.split("\u0000").length, 3, "native key has session/message/call components");
  }

  const fixture = measured("ses_parent", "msg_parent", "call_shared", 20, 20);
  const childFixture = measured("ses_child", "msg_child", "call_shared", 40, 40);
  const snapshot = buildAttributionSnapshot(baseInput({
    steps: [fixture.step, childFixture.step],
    calls: [fixture.call, childFixture.call],
    allocationResults: [fixture.result, childFixture.result],
    terminalEvidenceSessions: ["ses_parent", "ses_child"],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.measuredSteps.length, 2);
  const parentStep = snapshot.measuredSteps.find((step) => step.sessionID === "ses_parent");
  const childStep = snapshot.measuredSteps.find((step) => step.sessionID === "ses_child");
  assert.ok(parentStep && childStep);
  assert.equal(parentStep.measuredOutput, 20);
  assert.equal(childStep.measuredOutput, 40);
  for (const step of snapshot.measuredSteps) {
    assert.equal(step.conservation.equalsOutput, true);
    assert.equal(step.conservation.allocated, step.measuredOutput);
    assert.equal(step.toolCalls.length, 1);
  }
  assert.equal(snapshot.unattributedOutput, 0);
  assert.equal(JSON.stringify(snapshot), JSON.stringify(buildAttributionSnapshot(baseInput({
    steps: [childFixture.step, fixture.step],
    calls: [childFixture.call, fixture.call],
    allocationResults: [childFixture.result, fixture.result],
    terminalEvidenceSessions: ["ses_child", "ses_parent"],
  }))), "parent/child isolation is byte-stable under shuffle");
});

test("4C-D-20 plugin cleanup: mock-ctx stage order, closed failure reason and idempotent stages [I]", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opencode-4cd20-"));
  const paths = {
    correlation: join(directory, "correlator.jsonl"),
    ledger: join(directory, "ledger.jsonl"),
    attribution: join(directory, "attribution.jsonl"),
  } as const;
  const envKeys = {
    correlation: "OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG",
    ledger: "OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG",
    attribution: "OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG",
  } as const;
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(envKeys) as Array<keyof typeof envKeys>) {
    saved.set(envKeys[key], process.env[envKeys[key]]);
    process.env[envKeys[key]] = paths[key];
  }

  try {
    const stages: string[] = [];
    let listCalls = 0;
    let contextCalls = 0;
    const registration = {
      dispose: async (): Promise<void> => { stages.push("hook_dispose"); },
    };
    const hooks = new Map<string, (payload: unknown) => Promise<unknown> | unknown>();
    const ctx = {
      session: {
        hook: async (name: string, callback: (payload: unknown) => unknown) => {
          hooks.set(`session:${name}`, callback);
          return registration;
        },
        context: async () => {
          contextCalls += 1;
          stages.push("session.context");
          throw new Error(SENTINEL); // stage failure never leaks the error body
        },
      },
      tool: {
        hook: async (name: string, callback: (payload: unknown) => unknown) => {
          hooks.set(`tool:${name}`, callback);
          return registration;
        },
        list: async () => {
          listCalls += 1;
          stages.push(`tool.list:${listCalls}`);
          return [{ name: "shell", id: "shell" }];
        },
      },
      mcp: {
        list: async () => {
          stages.push("mcp.list");
          return { data: [] };
        },
      },
      event: {
        subscribe: () => (async function* () {
          try {
            yield {
              type: "session.step.ended",
              created: 1000,
              data: {
                sessionID: SESSION,
                assistantMessageID: MSG,
                finish: "stop",
                tokens: tokens(10),
                cost: 0,
              },
            };
            yield { type: "session.idle", created: 1100, data: { sessionID: SESSION } };
          } finally {
            stages.push("collector_stop");
          }
        })(),
      },
    } as unknown as Parameters<typeof plugin.setup>[0];

    const cleanup = await plugin.setup(ctx);
    assert.ok(cleanup, "plugin must expose a cleanup callback");
    // Let the mock event stream be consumed before the flush boundary.
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
    const beforeCleanup = stages.slice();
    await cleanup();
    const firstStages = stages.slice();

    function readRows(path: string): Array<Record<string, unknown>> {
      const raw = readFileSync(path, "utf8").trim();
      if (raw.length === 0) return [];
      return raw.split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    }
    const snapshots = readRows(paths.attribution)
      .filter((row) => row.kind === "attribution_snapshot") as unknown as ToolAttributionSnapshot[];
    assert.ok(snapshots.length >= 1, "cleanup must emit an attribution snapshot");
    const snapshot = snapshots[0]!;
    assertSnapshotV2(snapshot);
    assert.notEqual(snapshot.status, "final");
    // A failing ctx.session.context is absorbed by the fallback stage and
    // reported as a closed loss reason, never as a leaked error body or a
    // fabricated cleanup-stage failure.
    assert.ok(codes(snapshot).includes("assistant_fallback_unavailable"));
    assert.ok(codes(snapshot).includes("allocation_incomplete"));
    assert.ok(!codes(snapshot).includes("cleanup_incomplete"));
    assert.deepEqual(snapshot.diagnostics.cleanup, { completed: true, failedStages: [] });
    assert.deepEqual(snapshot.diagnostics.assistantFallback.unavailableSessions, [SESSION]);

    // Observed stage order: setup registry refresh, consumer inspection,
    // collector stop, hook disposal, cleanup registry refresh, reconciliation.
    const setupRefresh = beforeCleanup.findIndex((label, index) =>
      label === "tool.list:1" && beforeCleanup[index + 1] === "mcp.list");
    const firstContext = firstStages.indexOf("session.context");
    const collectorStop = firstStages.indexOf("collector_stop");
    const hookDispose = firstStages.indexOf("hook_dispose");
    const cleanupRefresh = firstStages.findIndex((label, index) =>
      label === "tool.list:2" && firstStages[index + 1] === "mcp.list");
    const lastContext = firstStages.lastIndexOf("session.context");
    assert.ok(setupRefresh >= 0 && firstContext > setupRefresh, "consumer inspection follows setup");
    assert.ok(collectorStop > firstContext, "collector stops after the consumer ran");
    assert.ok(hookDispose > collectorStop, "hook disposal follows collector stop");
    assert.ok(cleanupRefresh > hookDispose, "registry refresh follows hook disposal");
    assert.ok(lastContext > cleanupRefresh, "fallback/reconciliation follow registry refresh");
    assert.equal(firstStages.filter((label) => label === "hook_dispose").length, 3, "each registration disposed once");
    assert.ok(contextCalls >= 2);

    // Stage failure recording is idempotent: a second cleanup must not duplicate codes.
    await cleanup();
    const last = readRows(paths.attribution)
      .filter((row) => row.kind === "attribution_snapshot") as unknown as ToolAttributionSnapshot[];
    const second = last[last.length - 1]!;
    assertSnapshotV2(second);
    assert.deepEqual(second.diagnostics.cleanup.failedStages, []);
    assert.equal(new Set(codes(second)).size, codes(second).length);
    assert.ok(!JSON.stringify(second).includes(SENTINEL), "error body must never enter the snapshot");
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test("4C-D-21 all-channel snapshot output: shuffled arrays and timestamp variants stay byte-identical [I]/[A]", () => {
  const fixture = measured(SESSION, MSG, "call_d", 10, 10);
  const unavailableStep: UnavailableStepView = {
    stepKey: "ses_d:msg_conflict",
    sessionID: SESSION,
    assistantMessageID: "msg_conflict",
    rank: 1,
    reason: "conflict",
    conflictCount: 1,
    candidates: [{ seq: 7, aggregateID: "agg_d", fingerprint: "fp_d", authority: "unknown_seq" }],
    basis: "conflict",
  };
  const malformedStep: UnavailableStepView = {
    stepKey: "ses_d:msg_malformed",
    sessionID: SESSION,
    assistantMessageID: "msg_malformed",
    rank: 1,
    reason: "malformed",
    conflictCount: 0,
    candidates: [],
    basis: "malformed_authoritative_usage",
  };
  const missingCall: ToolAttributionRecord = {
    ...fixture.call,
    callID: "call_missing",
    lifecycle: "MISSING_AFTER",
    semanticOutcome: "unavailable",
    reason: "finalize_flush_no_terminal",
    evidence: ["hook.before", "finalize"],
    allocation: { classification: "estimated", row: { ...fixture.result.rows[0]!, callID: "call_missing" } },
  };
  const correlationSummary = (created: number) => {
    const correlator = createCorrelator();
    correlator.ingest(promptInput(SESSION, "p", "steer", created));
    correlator.ingest(stepInput("m", created + 1));
    correlator.ingest(eventInput("collector.conflict", {}, created + 2));
    const summary = summaryOf(correlator);
    return summary;
  };
  const summaryEarly = correlationSummary(1);
  const summaryLate = correlationSummary(1000);
  assert.equal(JSON.stringify(summaryEarly), JSON.stringify(summaryLate), "timestamps are [A], never authority");

  function input(correlation: CorrelationSummary, reverse: boolean): SnapshotInput {
    const base = baseInput({
      collectorStats: { ...baseInput().collectorStats, droppedUnknown: 1 },
      steps: [fixture.step],
      calls: [fixture.call, missingCall],
      allocationResults: [fixture.result],
      unavailableSteps: [unavailableStep, malformedStep],
      terminalEvidenceSessions: [SESSION],
      evictionRecords: [
        { sessionID: SESSION, callID: "call_d", basis: "tool:capacity" },
        { sessionID: SESSION, callID: "call_ev", basis: "ledger:step_cap_eviction" },
        { sessionID: SESSION, callID: "call_eph", basis: "collector:ephemeral" },
      ],
      toolSnapshot: { ...baseInput().toolSnapshot, conflicts: 1 },
      ledgerSnapshot: { ...baseInput().ledgerSnapshot, conflicts: 1 },
      diagnostics: {
        ...baseInput().diagnostics,
        collection: { errors: 1, errorKinds: ["TypeA", "TypeB"], abort: true, consumerTermination: "natural" },
        dropped: { unknownEvents: 1, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
        cleanup: { completed: false, failedStages: ["registry_refresh"] },
        assistantFallback: { attempted: true, availableSessions: [], unavailableSessions: [SESSION] },
        correlation,
      },
    });
    if (!reverse) return base;
    return {
      ...base,
      calls: [...base.calls].reverse(),
      unavailableSteps: [...base.unavailableSteps].reverse(),
      evictionRecords: [...base.evictionRecords].reverse(),
      terminalEvidenceSessions: [...base.terminalEvidenceSessions].reverse(),
      diagnostics: {
        ...base.diagnostics,
        collection: { ...base.diagnostics.collection, errorKinds: [...base.diagnostics.collection.errorKinds].reverse() },
        cleanup: { ...base.diagnostics.cleanup, failedStages: [...base.diagnostics.cleanup.failedStages].reverse() },
      },
    };
  }

  const canonical = JSON.stringify(buildAttributionSnapshot(input(summaryEarly, false)));
  for (const candidate of [
    input(summaryEarly, true),
    input(summaryLate, false),
    input(summaryLate, true),
  ]) {
    const snapshot = buildAttributionSnapshot(candidate);
    assert.equal(JSON.stringify(snapshot), canonical, "all-channel output is [I]");
    assertSnapshotV2(snapshot);
    assert.deepEqual(codes(snapshot), sorted(codes(snapshot)));
    assert.equal(new Set(codes(snapshot)).size, codes(snapshot).length, "one code per cause");
    assert.equal(snapshot.measuredSteps[0]!.conservation.equalsOutput, true);
  }
  const expected: FinalityReasonCode[] = [
    "allocation_incomplete", "assistant_fallback_unavailable", "call_conflict", "cleanup_incomplete",
    "collection_error", "correlation_degraded", "dropped_event", "ephemeral_eviction_overlap",
    "higher_seq_supersede_unresolved", "ledger_step_eviction_overlap", "step_conflict", "stream_abort",
    "tool_call_capacity_eviction", "authoritative_usage_unavailable",
  ];
  assert.deepEqual(codes(buildAttributionSnapshot(input(summaryEarly, false))), sorted(expected));
});

test("4C-D-22 privacy replay: sentinel-bearing non-authoritative fields never reach a snapshot [I]", () => {
  const correlator = createCorrelator();
  correlator.ingest(promptInput(SESSION, "p", "steer", 1));
  correlator.ingest(stepInput("m", 2));
  correlator.ingest(eventInput("collector.conflict", {
    text: SENTINEL,
    prompt: SENTINEL,
    path: "/home/kd/private/secret.key",
    credential: "api_key=SENTINEL",
    payload: { raw: SENTINEL },
    error: { message: SENTINEL },
  }, 3));

  const tool = createToolCorrelator();
  tool.ingestHook(before({
    weight: { bytes: 10, ok: true },
    agent: "sub_a",
    namespaceRaw: "ns_a",
  }));
  tool.ingestEvent(toolEvent("session.execution.interrupted", {
    reason: "SENTINEL reason with spaces",
    text: SENTINEL,
    credential: "api_key=SENTINEL",
  }, { id: "evt_privacy" }));
  const toolRecord = only(tool.listCalls());

  const store = createEvictionRecordStore();
  store.add({ sessionID: SESSION, callID: "call_d", basis: "tool:capacity", stepKey: STEP });
  const fixture = measured(SESSION, MSG, "call_d", 10, 10);
  const snapshot = buildAttributionSnapshot(baseInput({
    steps: [fixture.step],
    calls: [{
      ...fixture.call,
      lifecycle: toolRecord.lifecycle,
      semanticOutcome: toolRecord.semanticOutcome,
      reason: toolRecord.reason,
      evidence: toolRecord.evidence,
    }],
    allocationResults: [fixture.result],
    evictionRecords: [...store.records()],
    terminalEvidenceSessions: [SESSION],
    diagnostics: {
      ...baseInput().diagnostics,
      correlation: summaryOf(correlator),
    },
  }));
  assertSnapshotV2(snapshot);
  const serialized = JSON.stringify(snapshot);
  for (const forbidden of [
    SENTINEL, "/home/kd/private/secret.key", "api_key", "payload", "SENTINEL reason with spaces",
  ]) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
  assert.equal(snapshot.measuredSteps[0]!.toolCalls[0]!.callID, "call_d", "safe IDs remain intact");
  assert.ok(codes(snapshot).includes("correlation_degraded"));
  assert.ok(codes(snapshot).includes("tool_call_capacity_eviction"));
});
