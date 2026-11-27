/**
 * Gate 4C-2 — frozen correlation-loss catalog items (Agent B).
 *
 * IDs implemented here: 4C-L-05, 4C-L-06, 4C-L-07, 4C-L-08.
 * Content-free, deterministic, unit-level. No source file is edited by this
 * suite; it validates the accepted Phase 4C-1 correlation/builder contract.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEvent } from "../src/collect/index.ts";
import {
  applyCorrelationConfidenceFloor,
  correlationFinalityReasons,
  createCorrelator,
  type CorrelationInput,
  type CorrelationSummary,
  type Correlator,
} from "../src/correlation/index.ts";
import {
  buildAttributionSnapshot,
  classifyFinality,
  type SnapshotInput,
  type ToolAttributionRecord,
} from "../src/report/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_corr";
const MSG = "msg_1";
const STEP = `${SESSION}:${MSG}`;
const CALL = "call_corr_1";

function prompt(
  sessionID: string,
  messageID: string,
  delivery: "steer" | "queue" = "steer",
  created?: number,
): CorrelationInput {
  return {
    source: "prompt",
    admission: { sessionID, messageID, delivery, ...(created === undefined ? {} : { created }) },
  };
}

function ev(
  eventType: string,
  data: Record<string, unknown> = {},
  created = 1,
  sessionID = SESSION,
): CorrelationInput {
  const event: NormalizedEvent = {
    eventType,
    eventID: null,
    created,
    sessionID,
    data: { sessionID, ...data } as unknown as NormalizedEvent["data"],
  };
  return { source: "event", event };
}

function step(assistantMessageID = MSG, created = 2, sessionID = SESSION): CorrelationInput {
  return ev("session.step.started", { assistantMessageID }, created, sessionID);
}

/** One ACTIVE prompt bound to one measured step at high confidence. */
function bindHigh(sessionID = SESSION): Correlator {
  const c = createCorrelator();
  const admitted = c.ingest(prompt(sessionID, "msg_p", "steer", 1));
  assert.equal(admitted[0].status, "ACTIVE");
  assert.equal(admitted[0].confidence, "high");
  const bound = c.ingest(step(MSG, 2, sessionID));
  assert.equal(bound[0].status, "bound");
  assert.equal(bound[0].confidence, "high");
  assert.equal(bound[0].stepKey, `${sessionID}:${MSG}`);
  return c;
}

function summaryOf(correlator: Correlator): CorrelationSummary {
  const summary = correlator.snapshot().correlation;
  assert.ok(summary, "correlation summary must be present");
  return summary;
}

function sessionOf(summary: CorrelationSummary, sessionID: string) {
  const entry = summary.sessions.find((session) => session.sessionID === sessionID);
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

/** Retained measured step with a stale high-confidence binding. */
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
    assistantMessageID: MSG,
    stepKey: STEP,
    promptKey: `${SESSION}:msg_p`,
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
      assistantMessageID: MSG,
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

function withCorrelation(summary: CorrelationSummary): SnapshotInput {
  return measuredInput({ diagnostics: { ...baseInput().diagnostics, correlation: summary } });
}

test("4C-L-05: derived gap after binding emits no records, no ledger binding mutation, gapSignals only and no reason", () => {
  const sentinel = "RAW_GAP_SENTINEL_4CL05";
  const secretPath = "/home/kd/private/4cl05.key";
  const credential = "password=4cl05-secret";
  const c = bindHigh();
  const bindingsBefore = c.snapshot().bindings;

  const records = c.ingest(ev("collector.gap", {
    text: sentinel, path: secretPath, credential, payload: { raw: sentinel },
  }, 3));
  assert.deepEqual(records, [], "a derived gap emits no correlation records");
  assert.equal(c.snapshot().bindings, bindingsBefore, "no ledger binding is added or removed");

  const summary = summaryOf(c);
  assert.equal(summary.gapSignals, 1);
  // A gap degrades in-memory overlays but creates no forwarded per-session
  // degradation entry: diagnostics only, never a finality reason.
  const gapSession = summary.sessions.find((session) => session.sessionID === SESSION);
  assert.ok(gapSession === undefined || (
    gapSession.degraded === false
    && gapSession.conflictSignals === 0
    && gapSession.outOfOrderSignals === 0
    && gapSession.expiredWithStep === 0
    && gapSession.cancelledWithStep === 0
    && gapSession.correctionsWithStep === 0
    && gapSession.affectedStepKeys.length === 0
  ));
  assert.deepEqual(correlationFinalityReasons(summary, [SESSION]), []);

  // The builder sees no degradation: high confidence survives and status stays final.
  const input = withCorrelation(summary);
  const classified = classifyFinality(input);
  assert.equal(classified.status, "final");
  assert.deepEqual(classified.reasons, []);
  const snapshot = buildAttributionSnapshot(input);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(snapshot.finalityReasons, []);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptConfidence, "high");
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].promptBasis, "singleton_active_in_turn");

  const serialized = JSON.stringify([summary, snapshot]);
  for (const forbidden of [sentinel, secretPath, credential]) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
});

test("4C-L-06: post-bind conflict/out_of_order yields correlation_degraded, low floor and non-final with measured values unchanged", () => {
  for (const kind of ["collector.conflict", "collector.out_of_order"] as const) {
    const c = bindHigh();
    assert.deepEqual(c.ingest(ev(kind, {}, 3)), []);
    const summary = summaryOf(c);
    const entry = sessionOf(summary, SESSION);
    assert.equal(entry.degraded, true);
    assert.equal(entry.conflictSignals, kind === "collector.conflict" ? 1 : 0);
    assert.equal(entry.outOfOrderSignals, kind === "collector.out_of_order" ? 1 : 0);
    assert.deepEqual(entry.affectedStepKeys, [STEP]);

    const detail = kind === "collector.conflict" ? "collector_conflict" : "collector_out_of_order";
    assert.deepEqual(correlationFinalityReasons(summary, [SESSION]), [
      { code: "correlation_degraded", sessions: [SESSION], detail },
    ]);

    const input = withCorrelation(summary);
    const classified = classifyFinality(input);
    assert.equal(classified.status, "incomplete");
    assert.deepEqual(classified.reasons, [{ code: "correlation_degraded", sessions: [SESSION], detail }]);

    const snapshot = buildAttributionSnapshot(input);
    assertSnapshotV2(snapshot);
    assert.equal(snapshot.status, "incomplete");
    assert.deepEqual(snapshot.finalityReasons, [{ code: "correlation_degraded", sessions: [SESSION], detail }]);
    const call = snapshot.measuredSteps[0].toolCalls[0];
    assert.equal(call.promptConfidence, "low");
    assert.equal(call.promptBasis, "correlation_degraded");

    // Measured values, allocation and conservation are untouched.
    assert.equal(snapshot.measuredSteps[0].measuredOutput, 10);
    assert.equal(snapshot.measuredSteps[0].conservation.allocated, 10);
    assert.equal(snapshot.measuredSteps[0].conservation.unallocated, 0);
    assert.equal(snapshot.unattributedOutput, 0);
    assert.equal(call.allocation.row?.allocated, 10);
    assert.equal(call.allocation.row?.weight, 20);
  }
});

test("4C-L-07: cap expiry with bound step gives allocation_incomplete; stop_flush without step gives no reason", () => {
  // Expiry with a bound step is a hard signal for the attributed session.
  const aged = createCorrelator({ maxAgeMs: 100 });
  aged.ingest(prompt(SESSION, "msg_p", "steer", 10));
  assert.equal(aged.ingest(step(MSG, 20))[0].status, "bound");
  const expired = aged.ingest(ev("session.step.ended", {}, 200));
  assert.ok(expired.some((record) => record.kind === "expiry" && record.basis === "age_cap"));

  const hard = summaryOf(aged);
  const entry = sessionOf(hard, SESSION);
  assert.equal(entry.expiredWithStep, 1);
  assert.equal(hard.expiryBasisCounts.age_cap, 1);
  assert.deepEqual(entry.affectedStepKeys, [STEP]);
  assert.deepEqual(correlationFinalityReasons(hard, [SESSION]), [
    { code: "allocation_incomplete", sessions: [SESSION] },
  ]);

  const snapshot = buildAttributionSnapshot(withCorrelation(hard));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(snapshot.finalityReasons, [{ code: "allocation_incomplete", sessions: [SESSION] }]);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 10);
  assert.equal(snapshot.measuredSteps[0].conservation.allocated, 10);
  assert.equal(snapshot.measuredSteps[0].conservation.unallocated, 0);
  assert.equal(snapshot.unattributedOutput, 0);

  // stop_flush without any bound step is benign, even for an attributed session.
  const flushed = createCorrelator();
  flushed.ingest(prompt(SESSION, "msg_p", "steer", 10));
  const flushRecords = flushed.stop();
  assert.ok(flushRecords.some((record) => record.kind === "expiry" && record.basis === "stop_flush"));
  const soft = summaryOf(flushed);
  assert.equal(soft.expiryBasisCounts.stop_flush, 1);
  assert.ok(soft.sessions.every((session) => session.expiredWithStep === 0
    && session.cancelledWithStep === 0 && session.correctionsWithStep === 0));
  assert.deepEqual(correlationFinalityReasons(soft, [SESSION]), []);

  const softClassified = classifyFinality(withCorrelation(soft));
  assert.equal(softClassified.status, "final");
  assert.deepEqual(softClassified.reasons, []);
  const softSnapshot = buildAttributionSnapshot(withCorrelation(soft));
  assertSnapshotV2(softSnapshot);
  assert.equal(softSnapshot.status, "final");
  assert.deepEqual(softSnapshot.finalityReasons, []);
});

test("4C-L-08: cancellation after binding gives allocation_incomplete and floors stale high confidence", () => {
  const c = bindHigh();
  const records = c.ingest(ev("session.inbox.cancelled", { inboxID: "msg_p" }, 3));
  assert.ok(records.some((record) => record.kind === "prompt" && record.status === "CANCELLED"));

  const summary = summaryOf(c);
  const entry = sessionOf(summary, SESSION);
  assert.equal(entry.cancelledWithStep, 1);
  assert.deepEqual(entry.affectedStepKeys, [STEP]);
  assert.deepEqual(correlationFinalityReasons(summary, [SESSION]), [
    { code: "allocation_incomplete", sessions: [SESSION] },
  ]);

  const input = withCorrelation(summary);
  const classified = classifyFinality(input);
  assert.equal(classified.status, "incomplete");
  assert.deepEqual(classified.reasons, [{ code: "allocation_incomplete", sessions: [SESSION] }]);

  const snapshot = buildAttributionSnapshot(input);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(snapshot.finalityReasons, [{ code: "allocation_incomplete", sessions: [SESSION] }]);
  const call = snapshot.measuredSteps[0].toolCalls[0];
  assert.equal(call.promptConfidence, "low");
  assert.equal(call.promptBasis, "correlation_degraded");
  assert.ok(snapshot.measuredSteps.every((step) => step.toolCalls.every((toolCall) => toolCall.promptConfidence !== "high")),
    "no stale high confidence survives cancellation after binding");
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 10);

  // The floor is field-limited: it never changes promptKey or measured values.
  const before = input.steps[0];
  buildAttributionSnapshot(input);
  assert.equal(before.output, 10);
  assert.equal(before.stepKey, STEP);
  const floorCalls: Array<{ sessionID: string; stepKey: string; promptConfidence?: "high" | "medium" | "low"; promptBasis?: string }> = [
    { sessionID: SESSION, stepKey: STEP, promptConfidence: "high", promptBasis: "singleton_active_in_turn" },
  ];
  applyCorrelationConfidenceFloor(floorCalls, summary);
  assert.equal(floorCalls[0].promptConfidence, "low");
  assert.equal(floorCalls[0].promptBasis, "correlation_degraded");
});
