/**
 * Gate 4C-2 — frozen collection-loss catalog items (Agent B).
 *
 * IDs implemented here: 4C-L-01, 4C-L-02, 4C-L-03.
 * Content-free, deterministic, unit-level. No source file is edited by this
 * suite; it validates the accepted Phase 4C-1 collector/builder contract.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createCollector } from "../src/collect/index.ts";
import type { NormalizedEvent } from "../src/collect/index.ts";
import {
  buildAttributionSnapshot,
  classifyFinality,
  type SnapshotInput,
  type ToolAttributionRecord,
} from "../src/report/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_collect";
const STEP = "ses_collect:msg_1";
const CALL = "call_collect_1";

type Subscribe = (options: { types?: readonly string[]; signal?: AbortSignal }) => AsyncIterable<unknown>;

function source(values: unknown[], failure?: unknown): Subscribe {
  return async function* () {
    for (const value of values) yield value;
    if (failure !== undefined) throw failure;
  };
}

/** Ephemeral, allowlisted, non-duplicate projected event. */
function validEvent(created: number): Record<string, unknown> {
  return {
    id: `evt_valid_${created}`,
    created,
    type: "session.step.ended",
    data: { sessionID: SESSION, assistantMessageID: "msg_1", finish: "stop" },
  };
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

/** One retained measured step so a hard collection signal yields `incomplete`. */
function measuredInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  const row = {
    callID: CALL, allocated: 10, eligible: true, weight: 20,
    allocationClass: "estimated" as const,
  };
  const allocation = {
    stepKey: STEP, output: 10, rows: [row], allocated: 10, unallocated: 0,
    status: "final" as const, method: "output_weight_largest_remainder_v1" as const, reasons: [],
  };
  const call: ToolAttributionRecord = {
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
    allocation: { classification: "estimated", row, reason: undefined },
    corrections: 0,
  };
  return baseInput({
    steps: [{
      stepKey: STEP,
      sessionID: SESSION,
      assistantMessageID: "msg_1",
      output: 10,
      tokens: { input: 2, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      costUSD: 0.001,
      rank: 1,
    }],
    calls: [call],
    allocationResults: [allocation],
    ...overrides,
  });
}

function codes(snapshot: ReturnType<typeof buildAttributionSnapshot>): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

/**
 * Frozen plugin rule (contract §7.2), re-derived here because the plugin does
 * not export its mapping helper. `cleanupStarted` decides cleanup_stop vs an
 * unexpected abort; a natural collector end stays natural.
 */
function pluginCollectionDiagnostics(
  terminationState: "natural" | "abort" | "error" | "streaming",
  cleanupStarted: boolean,
  consumerError = false,
): SnapshotInput["diagnostics"]["collection"] {
  const consumerTermination = terminationState === "error" || consumerError
    ? "error"
    : terminationState === "natural"
      ? "natural"
      : (cleanupStarted ? "cleanup_stop" : "unexpected_abort");
  return {
    errors: 0,
    errorKinds: [],
    abort: terminationState === "abort" && !cleanupStarted,
    partialConsumption: terminationState !== "natural",
    consumerTermination,
  };
}

test("4C-L-01: unknown type, non-record and malformed step count exactly and force incomplete/dropped_event with no raw content", async () => {
  const sentinel = "RAW_PROMPT_SENTINEL_4CL01";
  const secretPath = "/home/kd/private/4cl01.key";
  const credential = "password=4cl01-secret";

  // 1 unknown type (string) -> droppedUnknown; 1 non-record + 1 supported-but-
  // malformed step -> droppedMalformed; 1 valid -> emitted.
  const unknownType = {
    id: "evt_unknown", created: 10, type: "unknown.kind",
    data: { sessionID: SESSION, text: sentinel, path: secretPath, credential },
  };
  const nonRecord = [sentinel, secretPath, credential];
  const malformedStep = {
    id: "evt_malformed", created: 20, type: "session.step.ended",
    data: { sessionID: SESSION, assistantMessageID: "msg_bad", tokens: { input: "not-a-number" } },
  };
  const valid = validEvent(30);

  const collector = createCollector(source([unknownType, nonRecord, malformedStep, valid]));
  const emitted: NormalizedEvent[] = [];
  for await (const event of collector.events()) emitted.push(event);

  const stats = collector.snapshot();
  assert.equal(stats.droppedUnknown, 1);
  assert.equal(stats.droppedMalformed, 2);
  assert.equal(stats.emitted, 1);
  assert.equal(stats.errors, 0);
  assert.equal(stats.gaps, 0);
  assert.deepEqual(emitted.map((event) => event.eventType), ["session.step.ended"]);
  assert.deepEqual(collector.termination(), { state: "natural", partialConsumption: false });

  const input = measuredInput({
    collectorStats: stats,
    diagnostics: {
      ...baseInput().diagnostics,
      dropped: {
        unknownEvents: stats.droppedUnknown,
        malformedEvents: stats.droppedMalformed,
        droppedCalls: 0,
        droppedSteps: 0,
      },
    },
  });
  const classified = classifyFinality(input);
  assert.equal(classified.status, "incomplete");
  assert.deepEqual(classified.reasons, [{ code: "dropped_event", sessions: [] }]);

  const snapshot = buildAttributionSnapshot(input);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(snapshot.finalityReasons, [{ code: "dropped_event", sessions: [] }]);
  assert.equal(snapshot.diagnostics.dropped.unknownEvents, 1);
  assert.equal(snapshot.diagnostics.dropped.malformedEvents, 2);
  assert.deepEqual(codes(snapshot), ["dropped_event"]);

  const serialized = JSON.stringify([stats, snapshot]);
  for (const forbidden of [sentinel, secretPath, credential]) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
});

test("4C-L-02: stream throw with a throwing onError records one error, never escapes and emits no further events", async () => {
  const sentinel = "RAW_ERROR_SENTINEL_4CL02";
  let onErrorCalls = 0;
  let onErrorThrew = false;
  const collector = createCollector(source([validEvent(1)], new Error(sentinel)), {
    onError: () => {
      onErrorCalls += 1;
      throw new Error("ON_ERROR_THROW_4CL02");
    },
  });

  const emitted: NormalizedEvent[] = [];
  await assert.doesNotReject(async () => {
    for await (const event of collector.events()) emitted.push(event);
    onErrorThrew = true;
  });
  assert.equal(onErrorThrew, true);

  assert.equal(emitted.length, 1, "no events are emitted after the stream throws");
  assert.equal(onErrorCalls, 1);
  const stats = collector.snapshot();
  assert.equal(stats.errors, 1);
  assert.equal(stats.emitted, 1);
  assert.deepEqual(collector.termination(), { state: "error", partialConsumption: true });
  assert.ok(!JSON.stringify(stats).includes(sentinel), "error text must not leak into stats");

  const snapshot = buildAttributionSnapshot(baseInput({
    collectorStats: stats,
    diagnostics: {
      ...baseInput().diagnostics,
      collection: { errors: stats.errors, errorKinds: [], abort: false, consumerTermination: "error", partialConsumption: true },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(snapshot.finalityReasons, [{ code: "consumer_error", sessions: [] }]);
});

test("4C-L-03: natural end vs cleanup stop map to natural/cleanup_stop; natural early end is not falsely final", async () => {
  // Collector facts: observed `done` is natural; an abort is partial.
  const natural = createCollector(source([validEvent(1)]));
  for await (const _ of natural.events()) { /* consume */ }
  assert.deepEqual(natural.termination(), { state: "natural", partialConsumption: false });

  const cleanup = createCollector(async function* () {
    yield validEvent(1);
    await new Promise<void>(() => undefined); // settles only on abort
  });
  const consumer = (async () => {
    for await (const _ of cleanup.events()) { /* consume */ }
  })();
  await Promise.resolve();
  cleanup.stop();
  await consumer;
  assert.deepEqual(cleanup.termination(), { state: "abort", partialConsumption: true });

  // Plugin-shaped mapping: cleanup_started turns an abort into cleanup_stop;
  // a natural end stays natural. Neither is a hard stream reason.
  const naturalDiag = pluginCollectionDiagnostics("natural", false);
  assert.equal(naturalDiag.consumerTermination, "natural");
  assert.equal(naturalDiag.partialConsumption, false);
  const cleanupDiag = pluginCollectionDiagnostics("abort", true);
  assert.equal(cleanupDiag.consumerTermination, "cleanup_stop");
  assert.equal(cleanupDiag.partialConsumption, true);

  for (const diag of [naturalDiag, cleanupDiag]) {
    const classified = classifyFinality(baseInput({
      diagnostics: { ...baseInput().diagnostics, collection: diag },
    }));
    assert.ok(!classified.reasons.some((reason) =>
      ["consumer_error", "collection_error", "stream_abort"].includes(reason.code)));
  }

  // Natural *early* end (no steps, no terminal evidence) must not be final.
  const early = buildAttributionSnapshot(baseInput({
    diagnostics: { ...baseInput().diagnostics, collection: naturalDiag },
    terminalEvidenceSessions: [],
  }));
  assertSnapshotV2(early);
  assert.equal(early.status, "unavailable");
  assert.deepEqual(early.finalityReasons, [{ code: "zero_steps_no_terminal_evidence", sessions: [] }]);

  const terminal = buildAttributionSnapshot(baseInput({
    diagnostics: { ...baseInput().diagnostics, collection: naturalDiag },
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(terminal);
  assert.equal(terminal.status, "final");
  assert.deepEqual(terminal.finalityReasons, [{ code: "legitimate_empty_session", sessions: [SESSION] }]);
});
