/**
 * Gate 4C-2 / Agent C — frozen ledger-loss catalog items.
 *
 * 4C-L-09, 4C-L-10 and 4C-L-11 plus the ledger-authority (C1-C6) and
 * reconciliation-diagnostic checks that those items depend on. Everything is
 * content-free, deterministic and built from the real ledger plus the pure
 * snapshot builder; no runtime script, network, credential or global config is
 * involved. No production file is edited by this test file.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { DurableRef, NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import {
  createLedger,
  type Ledger,
  type LedgerRecord,
  type MeasuredStepView,
  type Tokens,
  type UnavailableStepView,
} from "../src/ledger/index.ts";
import {
  buildAttributionSnapshot,
  type EvictionRecord,
  type SnapshotInput,
  type ToolAttributionRecord,
  type ToolAttributionSnapshot,
} from "../src/report/index.ts";
import { evictionFinalityReasons } from "../src/tools/eviction-records.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_ledger";
const STEP_KEY = `${SESSION}:msg_1`;
const CALL = "call_1";

function tokens(output = 20): Tokens {
  return { input: 100, output, reasoning: 0, cache: { read: 5, write: 2 } };
}

function durable(seq: number, aggregateID = SESSION): DurableRef {
  return { aggregateID, seq, version: 1 };
}

function event(
  eventType: string,
  data: Record<string, unknown>,
  created: number,
  seq?: number,
  aggregateID = SESSION,
  sessionID = SESSION,
): NormalizedEvent {
  const payload = { sessionID, ...data } as unknown as SafeEventData;
  return {
    eventType,
    eventID: null,
    created,
    ...(seq === undefined ? {} : { durable: durable(seq, aggregateID) }),
    sessionID,
    data: payload,
  };
}

function stepEnded(assistantMessageID: string, usage: {
  tokens?: unknown;
  costUSD?: unknown;
} | undefined, seq: number, created: number, aggregateID = SESSION): NormalizedEvent {
  const data: Record<string, unknown> = { assistantMessageID, finish: "stop" };
  if (usage !== undefined) {
    if (usage.tokens !== undefined) data.tokens = usage.tokens;
    if (usage.costUSD !== undefined) data.costUSD = usage.costUSD;
  }
  return event("session.step.ended", data, created, seq, aggregateID);
}

function stepStarted(assistantMessageID: string, seq: number, created: number): NormalizedEvent {
  return event("session.step.started", { assistantMessageID, agent: "build" }, created, seq);
}

function codes(snapshot: ToolAttributionSnapshot): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function fixtureInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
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
      calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0,
    },
    ledgerSnapshot: {
      sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0,
    },
    reconciliation: [],
    unavailableSteps: [],
    unavailableStepTotal: 0,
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
    ...overrides,
  };
}

type AllocationResult = SnapshotInput["allocationResults"][number];

/** One eligible, fully allocated call per retained measured step. */
function measuredFixtures(step: MeasuredStepView): {
  call: ToolAttributionRecord;
  allocation: AllocationResult;
} {
  const callID = `call_${step.assistantMessageID}`;
  const row = {
    callID,
    allocated: step.output,
    eligible: true,
    weight: 20,
    allocationClass: "estimated" as const,
  };
  return {
    call: {
      callID,
      sessionID: step.sessionID,
      assistantMessageID: step.assistantMessageID,
      stepKey: step.stepKey,
      promptKey: null,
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
      allocation: { classification: "estimated", row },
      corrections: 0,
    },
    allocation: {
      stepKey: step.stepKey,
      output: step.output,
      rows: [row],
      allocated: step.output,
      unallocated: 0,
      status: "final",
      method: "output_weight_largest_remainder_v1",
      reasons: [],
    },
  };
}

/** The plugin's `writeLedger` shape: expiry records become ledger:* loss records. */
function ledgerEvictionRecords(records: readonly LedgerRecord[]): EvictionRecord[] {
  return records
    .filter((record) => record.kind === "expiry")
    .map((record) => ({
      ...(record.sessionID === undefined ? {} : { sessionID: record.sessionID }),
      ...(record.stepKey === undefined ? {} : { stepKey: record.stepKey }),
      ...(record.assistantMessageID === undefined ? {} : { assistantMessageID: record.assistantMessageID }),
      basis: `ledger:${record.reason ?? "expiry"}`,
    }));
}

test("4C-L-09: malformed authoritative step + terminal evidence is unavailable, never fabricated", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(stepEnded("msg_malformed", undefined, 2, 2000));
  const step = records.find((record) => record.kind === "step");
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);
  assert.equal(step?.reason, "malformed_or_missing_tokens");
  assert.deepEqual(ledger.listMeasuredSteps(), []);
  assert.deepEqual(ledger.listConflictedSteps(), []);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "malformed_authoritative_usage");
  assert.equal(views[0].reason, "malformed_or_missing_tokens");
  assert.equal(views[0].rank, 1);
  assert.deepEqual(views[0].candidates, []);
  assert.deepEqual(views[0].source, { kind: "event", eventType: "session.step.ended" });
  assert.equal(Object.hasOwn(views[0], "tokens"), false);
  assert.equal(Object.hasOwn(views[0], "costUSD"), false);
  assert.equal(ledger.unavailableStepTotal(), 1);

  const snapshot = buildAttributionSnapshot(fixtureInput({
    unavailableSteps: views,
    unavailableStepTotal: ledger.unavailableStepTotal(),
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["authoritative_usage_unavailable"]);
  assert.equal(snapshot.measuredSteps.length, 0);
  assert.equal(snapshot.unattributedOutput, 0);
  assert.equal(snapshot.conflictCount, 0);
  assert.equal(snapshot.diagnostics.unavailableSteps?.total, 1);
  assert.equal(snapshot.diagnostics.unavailableSteps?.emitted, 1);
  assert.deepEqual(snapshot.unavailableSteps, views);
  const serializedSteps = JSON.stringify(snapshot.unavailableSteps);
  assert.equal(/"(tokens|costUSD|input|output)"\s*:/.test(serializedSteps), false);
});

test("4C-L-09-R: reconciliation stays diagnostic-only for malformed authoritative usage", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_malformed", { tokens: tokens() }, 2, 2000));
  const views = ledger.listUnavailableSteps();
  assert.equal(views[0].reason, "malformed_or_missing_cost");
  const reconciliation = ledger.reconcile(SESSION);
  assert.equal(reconciliation.verdict, "missing_snapshot");
  assert.equal(reconciliation.P.value, null);
  assert.equal(reconciliation.P.label, "unavailable");
  assert.deepEqual(reconciliation.disjointness, { additiveSet: "enforced", subsetOfC: "unproven" });

  const snapshot = buildAttributionSnapshot(fixtureInput({
    unavailableSteps: views,
    unavailableStepTotal: views.length,
    reconciliation: [reconciliation],
    terminalEvidenceSessions: [SESSION],
    diagnostics: {
      ...fixtureInput().diagnostics,
      reconciliation: {
        verdicts: { ...fixtureInput().diagnostics.reconciliation.verdicts, missing_snapshot: 1 },
        negativeResidualSessions: [],
        indeterminateSessions: [],
      },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["authoritative_usage_unavailable"]);
  assert.equal(snapshot.unattributedOutput, 0);
});

test("4C-L-09-C: ledger authority C1-C6 stays exact through the unavailable-step view", () => {
  function classify(ledger: Ledger, records: LedgerRecord[]): {
    correction?: string;
    reason?: string;
    measuredOutputs: number[];
    views: UnavailableStepView[];
    snapshot: ToolAttributionSnapshot;
  } {
    const correction = records.find((record) => record.kind === "correction");
    const step = records.find((record) => record.kind === "step");
    const measured = ledger.listMeasuredSteps();
    const views = ledger.listUnavailableSteps();
    const fixtures = measured.map((item) => measuredFixtures(item));
    return {
      ...(correction === undefined ? {} : { correction: correction.status }),
      ...(step?.reason === undefined ? {} : { reason: step.reason }),
      measuredOutputs: measured.map((item) => item.output),
      views,
      snapshot: buildAttributionSnapshot(fixtureInput({
        steps: measured,
        calls: fixtures.map((fixture) => fixture.call),
        allocationResults: fixtures.map((fixture) => fixture.allocation),
        unavailableSteps: views,
        unavailableStepTotal: views.length,
        terminalEvidenceSessions: measured.length === 0 ? [SESSION] : [],
      })),
    };
  }

  function base(seq = 2, output = 20): Ledger {
    const ledger = createLedger();
    ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(output), costUSD: 0.001 }, seq, 2000));
    return ledger;
  }

  // C1 — identical replay is a no-op, not a conflict.
  let ledger = base();
  let records = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 2100));
  let result = classify(ledger, records);
  assert.deepEqual(records, []);
  assert.equal(result.correction, undefined);
  assert.deepEqual(result.measuredOutputs, [20]);
  assert.deepEqual(result.views, []);
  assertSnapshotV2(result.snapshot);
  assert.equal(result.snapshot.status, "final");
  assert.deepEqual(codes(result.snapshot), []);

  // C2 — higher-seq well-formed usage re-admits the step and clears the view.
  ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2000));
  records = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(21), costUSD: 0.002 }, 3, 2100));
  result = classify(ledger, records);
  assert.equal(result.correction, "higher_seq_supersede");
  assert.deepEqual(result.measuredOutputs, [21]);
  assert.deepEqual(result.views, []);
  assertSnapshotV2(result.snapshot);
  assert.equal(result.snapshot.status, "final");
  assert.deepEqual(codes(result.snapshot), []);

  // C3 — lower-seq usage is stale-ignored; the higher-seq value remains final.
  ledger = base(3, 30);
  records = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(10), costUSD: 0.0005 }, 2, 2100));
  result = classify(ledger, records);
  assert.equal(result.correction, "lower_seq_stale_ignored");
  assert.deepEqual(result.measuredOutputs, [30]);
  assert.deepEqual(result.views, []);
  assertSnapshotV2(result.snapshot);
  assert.equal(result.snapshot.status, "final");

  // C4 — equal-seq different fingerprints conflict; conflict basis, no fabrications.
  ledger = base(3, 30);
  records = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(31), costUSD: 0.002 }, 3, 2100));
  result = classify(ledger, records);
  assert.equal(result.correction, "conflict");
  assert.equal(result.views.length, 1);
  assert.equal(result.views[0].basis, "conflict");
  assert.equal(result.views[0].reason, "conflicted_usage_unresolved");
  assert.deepEqual(result.views[0].candidates.map((candidate) => candidate.authority), ["equal_seq", "equal_seq"]);
  assertSnapshotV2(result.snapshot);
  assert.equal(result.snapshot.status, "unavailable");
  assert.deepEqual(codes(result.snapshot), ["step_conflict"]);

  // C5 — cross-aggregate seq is incomparable; the unresolved candidate is disclosed.
  ledger = base(3, 30);
  records = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(31), costUSD: 0.002 }, 4, 2100, "ses_other"));
  result = classify(ledger, records);
  assert.equal(result.correction, "conflict");
  assert.equal(result.views[0].basis, "conflict");
  assert.deepEqual(result.views[0].candidates.map((candidate) => candidate.authority), ["cross_aggregate", "cross_aggregate"]);
  assertSnapshotV2(result.snapshot);
  assert.equal(result.snapshot.status, "unavailable");
  assert.deepEqual(codes(result.snapshot), ["higher_seq_supersede_unresolved", "step_conflict"]);

  // C6 — higher-seq malformed usage supersedes to one unavailable view.
  ledger = base(3, 30);
  records = ledger.ingestEvent(stepEnded("msg_1", undefined, 4, 2100));
  result = classify(ledger, records);
  assert.equal(result.correction, "higher_seq_supersede");
  assert.equal(result.reason, "higher_seq_usage_absent");
  assert.deepEqual(result.measuredOutputs, []);
  assert.equal(result.views.length, 1);
  assert.equal(result.views[0].basis, "malformed_authoritative_usage");
  assert.equal(result.views[0].reason, "higher_seq_usage_absent");
  assert.deepEqual(result.views[0].candidates, []);
  assertSnapshotV2(result.snapshot);
  assert.equal(result.snapshot.status, "unavailable");
  assert.deepEqual(codes(result.snapshot), ["authoritative_usage_unavailable"]);
});

test("4C-L-10: ledger step/attempt/aux cap evictions propagate with exact counts", () => {
  const ledger = createLedger({ maxStepRecordsPerSession: 1, maxAuxPerSession: 1 });
  const records: LedgerRecord[] = [];

  // Step cap: the rank-1 step msg_1 is evicted when msg_2 is inserted.
  records.push(...ledger.ingestEvent(stepStarted("msg_1", 1, 1000)));
  records.push(...ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 1100)));
  records.push(...ledger.ingestEvent(stepStarted("msg_2", 3, 1200)));
  records.push(...ledger.ingestEvent(stepEnded("msg_2", { tokens: tokens(21), costUSD: 0.002 }, 4, 1300)));

  // Attempt cap: two failed attempts exceed the shared per-session cap of one.
  records.push(...ledger.ingestEvent(event("session.step.failed", {
    assistantMessageID: "msg_fail_1", finish: "error", errorType: "provider_error",
    tokens: tokens(3), costUSD: 0.0001,
  }, 1400, 5)));
  records.push(...ledger.ingestEvent(event("session.step.failed", {
    assistantMessageID: "msg_fail_2", finish: "error", errorType: "provider_error",
    tokens: tokens(4), costUSD: 0.0002,
  }, 1500, 6)));

  // Aux cap: two compaction events exceed the auxiliary cap of one.
  records.push(...ledger.ingestEvent(event("session.compaction.ended", {
    tokens: tokens(1), costUSD: 0.00001,
  }, 1600, 7)));
  records.push(...ledger.ingestEvent(event("session.compaction.ended", {
    tokens: tokens(2), costUSD: 0.00002,
  }, 1700, 8)));

  const expiries = records.filter((record) => record.kind === "expiry");
  assert.deepEqual(expiries.map((record) => record.reason), [
    "step_cap_eviction",
    "attempt_cap_eviction",
    "aux_cap_eviction",
  ]);
  assert.equal(expiries.every((record) => record.label === "unavailable"), true);
  assert.equal(expiries.some((record) => record.tokens !== undefined || record.costUSD !== undefined), false);
  assert.equal(ledger.snapshot().expired, 3);

  const retained = ledger.listMeasuredSteps();
  assert.equal(retained.length, 1);
  assert.equal(retained[0].assistantMessageID, "msg_2");
  assert.equal(retained[0].output, 21);

  const evictionRecords = ledgerEvictionRecords(expiries);
  const classified = evictionFinalityReasons(
    evictionRecords,
    { evicted: 0, expired: 0 },
    {
      sessionIDs: new Set([SESSION]),
      callIDs: new Set([CALL]),
      stepKeys: new Set(retained.map((step) => step.stepKey)),
    },
    [SESSION],
  );
  assert.deepEqual(classified, {
    reasons: [{ code: "ledger_step_eviction_overlap", sessions: [SESSION] }],
    overlapping: true,
  });

  const fixtures = retained.map((step) => measuredFixtures(step));
  const snapshot = buildAttributionSnapshot(fixtureInput({
    steps: retained,
    calls: fixtures.map((fixture) => fixture.call),
    allocationResults: fixtures.map((fixture) => fixture.allocation),
    ledgerSnapshot: ledger.snapshot(),
    evictionRecords,
    diagnostics: {
      ...fixtureInput().diagnostics,
      evictions: { ...fixtureInput().diagnostics.evictions, ledgerSteps: ledger.snapshot().expired },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete");
  assert.deepEqual(codes(snapshot), ["ledger_step_eviction_overlap"]);
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, true);
  assert.equal(snapshot.expiryCount, 3);
  assert.equal(snapshot.evictionCount, 3);
  assert.equal(snapshot.diagnostics.dropped.droppedSteps, 0);
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 21);
  assert.equal(
    snapshot.measuredSteps[0].conservation.allocated + snapshot.measuredSteps[0].conservation.unallocated,
    21,
  );
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
});

test("4C-L-11: stop_flush of a rank-0-only step is benign and never finalizes falsely", () => {
  const ledger = createLedger();
  assert.deepEqual(ledger.ingestEvent(stepStarted("msg_open", 1, 1000)), []);
  assert.deepEqual(ledger.listMeasuredSteps(), []);

  const stopped = ledger.stop();
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].kind, "expiry");
  assert.equal(stopped[0].status, "unavailable");
  assert.equal(stopped[0].label, "unavailable");
  assert.equal(stopped[0].reason, "stop_flush");
  assert.equal(stopped[0].stepKey, `${SESSION}:msg_open`);
  assert.equal(stopped[0].tokens, undefined);
  assert.equal(stopped[0].costUSD, undefined);
  assert.equal(ledger.snapshot().expired, 1);
  assert.deepEqual(ledger.listMeasuredSteps(), []);
  assert.deepEqual(ledger.listConflictedSteps(), []);
  assert.deepEqual(ledger.listUnavailableSteps(), []);
  assert.equal(ledger.unavailableStepTotal(), 0);
  assert.deepEqual(ledger.stop(), [], "stop() is idempotent");
  assert.equal(ledger.snapshot().expired, 1);

  const evictionRecords = ledgerEvictionRecords(stopped);
  assert.deepEqual(evictionRecords, [{
    sessionID: SESSION,
    stepKey: `${SESSION}:msg_open`,
    assistantMessageID: "msg_open",
    basis: "ledger:stop_flush",
  }]);
  const classified = evictionFinalityReasons(
    evictionRecords,
    { evicted: 0, expired: 0 },
    { sessionIDs: new Set([SESSION]), callIDs: new Set(), stepKeys: new Set([`${SESSION}:msg_open`]) },
    [SESSION],
  );
  assert.deepEqual(classified, { reasons: [], overlapping: false });

  const snapshot = buildAttributionSnapshot(fixtureInput({
    ledgerSnapshot: ledger.snapshot(),
    evictionRecords,
    terminalEvidenceSessions: [SESSION],
    diagnostics: {
      ...fixtureInput().diagnostics,
      evictions: { ...fixtureInput().diagnostics.evictions, ledgerSteps: 1 },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), ["legitimate_empty_session"]);
  assert.deepEqual(snapshot.finalityReasons[0].sessions, [SESSION]);
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, false);
  assert.equal(snapshot.expiryCount, 1);
  assert.equal(snapshot.measuredSteps.length, 0);
  assert.equal(snapshot.unavailableSteps.length, 0);
  assert.equal(snapshot.unattributedOutput, 0);
});
