/**
 * Phase 4C-3 / Agent C — deterministic replay of the usage ledger, eviction
 * channel and snapshot finality (frozen catalog rows 4C-C-01…4C-C-26).
 *
 * Scope: pure fixtures only. No production file is edited here, no runtime
 * script, network, credential or global config is used. Every observable is an
 * ID, enum, derived ordinal, finite number or closed reason code.
 *
 * Red expectations are deliberate and are NOT weakened:
 *   - 4C-C-02 / 4C-C-25 (F-03): a resolved conflict must stop emitting
 *     `step_conflict`; cumulative ledger conflicts must not force non-finality.
 *   - 4C-C-07 (F-04): replay of the same C6-superseded malformed event must be
 *     a C1 no-op, never a new C4 conflict.
 *   - 4C-C-16 (F-06): FIFO-trimmed eviction records plus the ledger expiry
 *     counter must force non-final, with `evictionStore.truncated()` plumbed
 *     into the builder input.
 *
 * [I] = byte-identical invariant; [O] = fixed-order deterministic invariant;
 * [A] = timestamp metadata never used as authority.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { DurableRef, NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import type { AllocationResult, AllocationRow } from "../src/allocation/index.ts";
import type { IdentityClass, McpIdentity } from "../src/mcp/index.ts";
import {
  createLedger,
  type AssistantMessageProjection,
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
import {
  createEvictionRecordStore,
  evictionFinalityReasons,
  type EvictionAttribution,
} from "../src/tools/eviction-records.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_ledger";
const SESSION_B = "ses_other";
const STEP_KEY = `${SESSION}:msg_1`;
const CALL = "call_1";
const ZERO_LEDGER: SnapshotInput["ledgerSnapshot"] = {
  sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0,
};
const ZERO_TOOL: SnapshotInput["toolSnapshot"] = {
  calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0,
};

function tokens(output = 20): Tokens {
  return { input: 100, output, reasoning: 0, cache: { read: 5, write: 2 } };
}

function durable(seq: number, aggregateID = SESSION): DurableRef {
  return { aggregateID, seq, version: 1 };
}

interface StepEventOptions {
  aggregateID?: string;
  sessionID?: string;
  /** Incomparable authority: emit no durable reference at all. */
  noDurable?: boolean;
}

function event(
  eventType: string,
  data: Record<string, unknown>,
  created: number,
  seq?: number,
  options: StepEventOptions = {},
): NormalizedEvent {
  const sessionID = options.sessionID ?? SESSION;
  const payload = { sessionID, ...data } as unknown as SafeEventData;
  return {
    eventType,
    eventID: null,
    created,
    ...(seq === undefined || options.noDurable
      ? {}
      : { durable: durable(seq, options.aggregateID ?? sessionID) }),
    sessionID,
    data: payload,
  };
}

function stepEnded(
  assistantMessageID: string,
  usage: { tokens?: unknown; costUSD?: unknown } | undefined,
  seq: number,
  created: number,
  options: StepEventOptions = {},
): NormalizedEvent {
  const data: Record<string, unknown> = { assistantMessageID, finish: "stop" };
  if (usage?.tokens !== undefined) data.tokens = usage.tokens;
  if (usage?.costUSD !== undefined) data.costUSD = usage.costUSD;
  return event("session.step.ended", data, created, seq, options);
}

function stepStarted(assistantMessageID: string, seq: number, created: number): NormalizedEvent {
  return event("session.step.started", { assistantMessageID, agent: "build" }, seq, created);
}

function rank2Message(
  sessionID: string,
  assistantMessageID: string,
  output: number,
  costUSD: number,
  timeCompleted = 1000,
): AssistantMessageProjection {
  return { sessionID, assistantMessageID, tokens: tokens(output), costUSD, finish: "stop", timeCompleted };
}

function correctionOf(records: readonly LedgerRecord[]): LedgerRecord | undefined {
  return records.find((record) => record.kind === "correction");
}

function codes(snapshot: ToolAttributionSnapshot): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function shuffles<T>(values: readonly T[]): T[][] {
  const base = [...values];
  if (base.length < 2) return [base];
  return [
    base,
    [...base].reverse(),
    [...base.slice(1), base[0]],
    [...base.slice(2), base[0], base[1]],
  ];
}

/** Fixed-property-order builder input; no caller key-order leakage. */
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
    toolSnapshot: { ...ZERO_TOOL },
    ledgerSnapshot: { ...ZERO_LEDGER },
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

function identity(sourceClass: IdentityClass = "native", serverKey: string | null = null): McpIdentity {
  return {
    identityKey: serverKey === null ? `${sourceClass}:shell` : `${serverKey}|shell`,
    sourceClass,
    serverKey,
    rawServerName: serverKey,
    normalizedTool: "shell",
    resolution: sourceClass.startsWith("mcp_") ? "resolved" : "native",
    confidence: "high",
    evidence: [],
    candidates: [],
    collision: false,
  };
}

interface FixtureOptions {
  callID?: string;
  identity?: McpIdentity;
  eligible?: boolean;
  weight?: number | null;
  rowClass?: "estimated" | "unavailable";
  rowReason?: string;
  allocated?: number;
  unallocated?: number;
  status?: AllocationResult["status"];
  reasons?: string[];
  lifecycle?: ToolAttributionRecord["lifecycle"];
  semanticOutcome?: ToolAttributionRecord["semanticOutcome"];
  reason?: string;
  evidence?: string[];
  evicted?: boolean;
}

/** One eligible, fully allocated call per retained measured step by default. */
function measuredFixtures(step: MeasuredStepView, options: FixtureOptions = {}): {
  call: ToolAttributionRecord;
  allocation: AllocationResult;
} {
  const callID = options.callID ?? `call_${step.sessionID}_${step.assistantMessageID}`;
  const allocated = options.allocated ?? step.output;
  const unallocated = options.unallocated ?? 0;
  const rowClass = options.rowClass ?? "estimated";
  const row: AllocationRow = {
    callID,
    allocated,
    eligible: options.eligible ?? true,
    weight: options.weight === undefined ? 20 : options.weight,
    allocationClass: rowClass,
    ...(options.rowReason === undefined ? {} : { reason: options.rowReason }),
  };
  const call: ToolAttributionRecord = {
    callID,
    sessionID: step.sessionID,
    assistantMessageID: step.assistantMessageID,
    stepKey: step.stepKey,
    promptKey: null,
    toolName: "shell",
    lifecycle: options.lifecycle ?? "COMPLETED_LIFECYCLE",
    semanticOutcome: options.semanticOutcome ?? "lifecycle_completed_unknown",
    identity: options.identity ?? identity(),
    allocation: {
      classification: rowClass === "estimated" ? "estimated" : "unavailable",
      row,
      ...(options.rowReason === undefined ? {} : { reason: options.rowReason }),
    },
    corrections: 0,
    ...(options.reason === undefined ? {} : { reason: options.reason }),
    ...(options.evidence === undefined ? {} : { evidence: options.evidence }),
    ...(options.evicted === undefined ? {} : { evicted: options.evicted }),
  };
  return {
    call,
    allocation: {
      stepKey: step.stepKey,
      output: step.output,
      rows: [row],
      allocated,
      unallocated,
      status: options.status ?? "final",
      method: "output_weight_largest_remainder_v1",
      reasons: options.reasons ?? [],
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

/** Assembly used by the ledger→builder replay tests (fixed insertion order). */
function snapshotForLedger(
  ledger: Ledger,
  records: readonly LedgerRecord[] = [],
  overrides: Partial<SnapshotInput> = {},
): ToolAttributionSnapshot {
  const steps = ledger.listMeasuredSteps();
  const fixtures = steps.map((step) => measuredFixtures(step));
  const views = ledger.listUnavailableSteps();
  const ledgerSnapshot = ledger.snapshot();
  const base = fixtureInput({
    steps,
    calls: fixtures.map((fixture) => fixture.call),
    allocationResults: fixtures.map((fixture) => fixture.allocation),
    ledgerSnapshot,
    unavailableSteps: views,
    unavailableStepTotal: ledger.unavailableStepTotal(),
    evictionRecords: ledgerEvictionRecords(records),
    terminalEvidenceSessions: steps.length === 0 && views.length === 0 ? [SESSION] : [],
    diagnostics: {
      ...fixtureInput().diagnostics,
      evictions: { ...fixtureInput().diagnostics.evictions, ledgerSteps: ledgerSnapshot.expired },
      dropped: { ...fixtureInput().diagnostics.dropped, droppedSteps: ledger.unavailableStepTotal() },
    },
  });
  return buildAttributionSnapshot({ ...base, ...overrides });
}

/** Additive F-06 truncation plumbing expected on `SnapshotInput`. */
type InputWithEvictionTruncation = SnapshotInput & { evictionTruncated?: boolean };

function withEvictionTruncation(input: SnapshotInput, truncated: boolean): SnapshotInput {
  const extended = input as InputWithEvictionTruncation;
  extended.evictionTruncated = truncated;
  // Mirror into the diagnostics channel too: both additive paths describe the
  // same producer-side sticky trim flag and neither is normalized away.
  const evictions = extended.diagnostics.evictions as typeof extended.diagnostics.evictions & {
    truncated?: boolean;
    recordsTruncated?: boolean;
  };
  evictions.truncated = truncated;
  // `recordsTruncated` is the additive producer-side field consumed by the
  // builder's eviction helper; the other names are harmless compatibility mirrors.
  evictions.recordsTruncated = truncated;
  return input;
}

const EVICTION_LOSS_CODES = new Set<string>([
  "ephemeral_eviction_overlap",
  "tool_call_capacity_eviction",
  "tool_call_age_expiry",
  "ledger_step_eviction_overlap",
]);

// ---------------------------------------------------------------------------
// 4C-C-01…08 — ledger authority sequence (C1…C6) and rank rules
// ---------------------------------------------------------------------------

test("4C-C-01: C1 identical replay and stale seq yield one measured row, zero conflicts [I]", () => {
  const ledger = createLedger();
  const first = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 2000));
  assert.equal(first.filter((record) => record.kind === "step").length, 1);

  const replay = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 2100));
  assert.deepEqual(replay, [], "identical durable replay is a no-op");
  const stale = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(99), costUSD: 0.9 }, 1, 2200));
  assert.equal(correctionOf(stale)?.status, "lower_seq_stale_ignored");

  const measured = ledger.listMeasuredSteps();
  assert.deepEqual(measured.map((step) => step.output), [20]);
  assert.equal(measured[0].stepKey, STEP_KEY);
  assert.equal(ledger.snapshot().conflicts, 0);
  assert.deepEqual(ledger.listConflictedSteps(), []);
  assert.deepEqual(ledger.listUnavailableSteps(), []);

  const snapshot = snapshotForLedger(ledger, [...first, ...stale]);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), []);
  assert.equal(snapshot.conflictCount, 0);
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);

  // A fresh ledger fed the same stream produces byte-identical durable output.
  const fresh = createLedger();
  fresh.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 2000));
  fresh.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 9000));
  fresh.ingestEvent(stepEnded("msg_1", { tokens: tokens(99), costUSD: 0.9 }, 1, 9500));
  assert.equal(JSON.stringify(snapshotForLedger(fresh)), JSON.stringify(snapshotForLedger(ledger)));
});

test("4C-C-02: F-03 resolved conflict must be final with zero residual conflicts [I] [RED]", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 2000));
  const conflict = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(21), costUSD: 0.002 }, 2, 2100));
  assert.equal(correctionOf(conflict)?.status, "conflict");
  assert.equal(ledger.listUnavailableSteps().length, 1);

  const resolved = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(22), costUSD: 0.003 }, 3, 2200));
  assert.equal(correctionOf(resolved)?.status, "higher_seq_supersede");
  assert.equal(correctionOf(resolved)?.reason, "conflict_resolved_by_higher_seq");
  assert.deepEqual(ledger.listUnavailableSteps(), []);
  assert.deepEqual(ledger.listConflictedSteps(), []);
  assert.deepEqual(ledger.listMeasuredSteps().map((step) => step.output), [22]);

  const snapshot = snapshotForLedger(ledger, [...conflict, ...resolved]);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final", "F-03: a resolved conflict must not keep the snapshot non-final");
  assert.deepEqual(codes(snapshot), [], "F-03: no step_conflict after C2 resolution");
  assert.equal(snapshot.conflictCount, 0);
  assert.equal(ledger.snapshot().activeConflicts, 0, "F-03: no currently unresolved conflicts");
  assert.equal(ledger.snapshot().conflicts, 1, "cumulative conflict events remain auditable");
});

test("4C-C-03: C3 stale seq is ignored in both arrival orders [I]", () => {
  function run(order: "high-first" | "low-first"): { correction: string; ledger: Ledger; snapshot: ToolAttributionSnapshot } {
    const ledger = createLedger();
    const high = stepEnded("msg_1", { tokens: tokens(30), costUSD: 0.001 }, 3, 2000);
    const low = stepEnded("msg_1", { tokens: tokens(10), costUSD: 0.0005 }, 2, 2100);
    const records = (order === "high-first" ? [high, low] : [low, high])
      .flatMap((candidate) => ledger.ingestEvent(candidate));
    return {
      correction: correctionOf(records)?.status ?? "",
      ledger,
      snapshot: snapshotForLedger(ledger, records),
    };
  }

  const highFirst = run("high-first");
  const lowFirst = run("low-first");
  assert.equal(highFirst.correction, "lower_seq_stale_ignored");
  assert.equal(lowFirst.correction, "higher_seq_supersede");
  assert.deepEqual(highFirst.ledger.listMeasuredSteps().map((step) => step.output), [30]);
  assert.deepEqual(lowFirst.ledger.listMeasuredSteps().map((step) => step.output), [30]);
  assert.equal(highFirst.ledger.snapshot().conflicts, 0);
  assert.equal(lowFirst.ledger.snapshot().conflicts, 0);
  assert.equal(JSON.stringify(highFirst.snapshot), JSON.stringify(lowFirst.snapshot));
  assert.equal(highFirst.snapshot.status, "final");
  assert.deepEqual(codes(highFirst.snapshot), []);
});

test("4C-C-04: C4 equal-seq quarantine keeps 16 content-free artifacts and no measured value [I]/[O]", () => {
  const ledger = createLedger();
  const records: LedgerRecord[] = [];
  records.push(...ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(30), costUSD: 0.001 }, 3, 1000)));
  for (let index = 0; index < 100; index += 1) {
    // Descending created values: arrival order, never a timestamp, picks FIFO survivors.
    records.push(...ledger.ingestEvent(stepEnded(
      "msg_1",
      { tokens: tokens(31 + index), costUSD: 0.002 + index / 1000 },
      3,
      5000 - index,
    )));
  }

  assert.deepEqual(ledger.listMeasuredSteps(), []);
  const conflicted = ledger.listConflictedSteps();
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].conflictCount, 16);
  assert.equal(conflicted[0].candidates.length, 16);
  assert.equal(conflicted[0].candidates.every((candidate) => candidate.authority === "equal_seq"), true);
  assert.equal(conflicted[0].candidates[0].aggregateID, SESSION);
  assert.ok(conflicted[0].candidates[0].fingerprint.includes("|116|0|5|2|"), "FIFO arrival, not max created");
  assert.equal(conflicted[0].candidates[0].fingerprint.includes("|30|0|5|2|"), false);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "conflict");
  assert.equal(views[0].reason, "conflicted_usage_unresolved");
  assert.equal(Object.hasOwn(views[0], "at"), false);
  assert.equal(Object.hasOwn(views[0], "created"), false);
  assert.equal(ledger.snapshot().conflicts, 100);

  const snapshot = snapshotForLedger(ledger, records);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["step_conflict"]);
  assert.equal(snapshot.conflictCount, 1, "conflictCount is current unresolved steps, not a cumulative total");
  assert.equal(snapshot.measuredSteps.length, 0);
  assert.equal(snapshot.unattributedOutput, 0);
});

test("4C-C-05: C5 incomparable authority is disclosed; equal-seq is the negative control [I]", () => {
  function run(options: StepEventOptions, seq = 4): { ledger: Ledger; snapshot: ToolAttributionSnapshot; authority: string } {
    const ledger = createLedger();
    ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(30), costUSD: 0.001 }, 3, 2000));
    const records = ledger.ingestEvent(stepEnded(
      "msg_1", { tokens: tokens(31), costUSD: 0.002 }, seq, 2100, options,
    ));
    assert.equal(correctionOf(records)?.status, "conflict");
    const views = ledger.listUnavailableSteps();
    return { ledger, snapshot: snapshotForLedger(ledger, records), authority: views[0].candidates[0].authority };
  }

  const cross = run({ aggregateID: SESSION_B });
  assert.equal(cross.authority, "cross_aggregate");
  assert.equal(cross.ledger.listUnavailableSteps()[0].basis, "conflict");
  assertSnapshotV2(cross.snapshot);
  assert.equal(cross.snapshot.status, "unavailable");
  assert.deepEqual(codes(cross.snapshot), ["higher_seq_supersede_unresolved", "step_conflict"]);

  const unknown = run({ noDurable: true });
  assert.equal(unknown.authority, "unknown_seq");
  assert.deepEqual(codes(unknown.snapshot), ["higher_seq_supersede_unresolved", "step_conflict"]);

  const equal = run({}, 3);
  assert.equal(equal.authority, "equal_seq");
  assert.deepEqual(codes(equal.snapshot), ["step_conflict"]);
  assert.equal(equal.snapshot.finalityReasons.some((reason) => reason.code === "higher_seq_supersede_unresolved"), false);
});

test("4C-C-06: C6 higher-seq malformed usage supersedes to one unavailable view [I]", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(30), costUSD: 0.001 }, 2, 2000));
  const records = ledger.ingestEvent(stepEnded("msg_1", undefined, 3, 2100));

  assert.equal(correctionOf(records)?.status, "higher_seq_supersede");
  assert.equal(correctionOf(records)?.reason, "higher_seq_usage_absent");
  const step = records.find((record) => record.kind === "step");
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);
  assert.equal(step?.reason, "higher_seq_usage_absent");
  assert.deepEqual(ledger.listMeasuredSteps(), []);
  assert.deepEqual(ledger.listConflictedSteps(), []);
  assert.equal(ledger.snapshot().conflicts, 0);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "malformed_authoritative_usage");
  assert.equal(views[0].reason, "higher_seq_usage_absent");
  assert.deepEqual(views[0].candidates, []);
  assert.equal(ledger.unavailableStepTotal(), 1);

  const snapshot = snapshotForLedger(ledger, records);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["authoritative_usage_unavailable"]);
  assert.equal(snapshot.measuredSteps.length, 0);
  assert.equal(snapshot.unattributedOutput, 0);
});

test("4C-C-07: F-04 replay after C6 is a C1 no-op, not a false C4 [I] [RED]", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(30), costUSD: 0.001 }, 2, 2000));
  const c6 = ledger.ingestEvent(stepEnded("msg_1", undefined, 3, 2100));
  assert.equal(correctionOf(c6)?.reason, "higher_seq_usage_absent");
  const viewsBefore = JSON.stringify(ledger.listUnavailableSteps());
  const snapshotBefore = JSON.stringify(snapshotForLedger(ledger, c6));

  const replay = ledger.ingestEvent(stepEnded("msg_1", undefined, 3, 2200));
  assert.deepEqual(replay, [], "F-04: replay of the same C6-superseded malformed event must be a no-op");
  assert.equal(correctionOf(replay)?.status, undefined);
  assert.equal(ledger.snapshot().conflicts, 0);
  assert.deepEqual(ledger.listConflictedSteps(), []);
  assert.equal(JSON.stringify(ledger.listUnavailableSteps()), viewsBefore);
  assert.equal(JSON.stringify(snapshotForLedger(ledger, c6)), snapshotBefore);
});

test("4C-C-08: rank-1 authoritative usage wins over rank-2 fallback, well-formed or malformed [I]", () => {
  function run(malformed: boolean): { ledger: Ledger; correction: string; snapshot: ToolAttributionSnapshot } {
    const ledger = createLedger();
    ledger.ingestAssistantMessage(rank2Message(SESSION, "msg_1", 10, 0.001));
    assert.deepEqual(ledger.listMeasuredSteps().map((step) => step.rank), [2]);
    const records = malformed
      ? ledger.ingestEvent(stepEnded("msg_1", undefined, 3, 2000))
      : ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.002 }, 3, 2000));
    return {
      ledger,
      correction: correctionOf(records)?.status ?? "",
      snapshot: snapshotForLedger(ledger, records),
    };
  }

  const wellFormed = run(false);
  assert.equal(wellFormed.correction, "late_authoritative_supersedes_fallback");
  assert.deepEqual(wellFormed.ledger.listMeasuredSteps().map((step) => [step.rank, step.output]), [[1, 20]]);
  assert.equal(wellFormed.ledger.listUnavailableSteps().length, 0);
  assert.equal(wellFormed.snapshot.status, "final");

  const malformed = run(true);
  assert.equal(malformed.correction, "late_authoritative_supersedes_fallback");
  assert.deepEqual(malformed.ledger.listMeasuredSteps(), []);
  const views = malformed.ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].rank, 1);
  assert.equal(views[0].basis, "malformed_authoritative_usage");
  assert.equal(malformed.snapshot.status, "unavailable");
  assert.deepEqual(codes(malformed.snapshot), ["authoritative_usage_unavailable"]);
});

// ---------------------------------------------------------------------------
// 4C-C-09…12 — [O] tie, bounded views and builder signal ordering
// ---------------------------------------------------------------------------

test("4C-C-09: two rank-2 fallbacks tie [O] — first wins without conflict", () => {
  // Same step identity, two different fallback values: a genuine rank-2 tie.
  const messages = [rank2Message(SESSION, "msg_a", 10, 0.001, 1000), rank2Message(SESSION, "msg_a", 11, 0.002, 1001)];
  for (const order of [messages, [...messages].reverse()]) {
    const ledger = createLedger();
    for (const message of order) ledger.ingestAssistantMessage(message);
    assert.equal(ledger.listMeasuredSteps().length, 1, "mutually exclusive: one rank-2 row");
    assert.equal(ledger.listConflictedSteps().length, 0);
    assert.equal(ledger.listUnavailableSteps().length, 0);
    assert.equal(ledger.snapshot().conflicts, 0);
    const snapshot = snapshotForLedger(ledger);
    assertSnapshotV2(snapshot);
    assert.equal(snapshot.status, "final", "no conflict from a rank-2 tie");
    // [O]: first arrival wins; the retained value is disclosed, not asserted equal.
    assert.ok([10, 11].includes(snapshot.measuredSteps[0].measuredOutput));
  }
});

test("4C-C-10: conflict artifacts dedupe and cap at 16; created is not authority [I]/[O]", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(50), costUSD: 0.001 }, 3, 1000));
  for (let index = 0; index < 10; index += 1) {
    // Identical conflicting value with different timestamps must not consume cap slots.
    ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(51), costUSD: 0.002 }, 3, 1000 + index));
  }
  for (let index = 0; index < 20; index += 1) {
    ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(60 + index), costUSD: 0.003 + index / 1000 }, 3, 900 + index));
  }

  const conflicted = ledger.listConflictedSteps();
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].conflictCount, 16);
  const fingerprints = conflicted[0].candidates.map((candidate) => candidate.fingerprint);
  assert.equal(new Set(fingerprints).size, 16, "deduplicated by (fingerprint, durable, authority)");
  assert.ok(fingerprints[0].includes("|65|0|5|2|"), "FIFO arrival, not smallest created");
  assert.equal(fingerprints.some((value) => value.includes("|51|0|5|2|")), false, "replayed duplicate was deduped");
  assert.equal(ledger.snapshot().conflicts, 30);

  const snapshot = snapshotForLedger(ledger);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.conflictCount, 1, "conflictCount is current unresolved steps, not a cumulative total");
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["step_conflict"]);
  assert.equal(Object.hasOwn(snapshot.unavailableSteps[0], "at"), false);
});

test("4C-C-11: unavailable-step view caps are 16/session and 64 total with true total [I]", () => {
  const ledger = createLedger();
  const counts: Array<[string, number]> = [
    [SESSION, 20], [SESSION_B, 10], ["ses_c", 40], ["ses_d", 30], ["ses_e", 30],
  ];
  for (const [sessionID, count] of counts) {
    for (let index = 0; index < count; index += 1) {
      ledger.ingestEvent(stepEnded(`msg_${String(index).padStart(2, "0")}`, undefined, index + 1, 1000 + index, { sessionID }));
    }
  }

  assert.equal(ledger.unavailableStepTotal(), 130, "true total is uncapped");
  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 64);
  const perSession = new Map<string, number>();
  for (const view of views) perSession.set(view.sessionID, (perSession.get(view.sessionID) ?? 0) + 1);
  // Identity sort is by sessionID then stepKey: c < d < e < ses_ledger < ses_other.
  assert.equal(perSession.get("ses_c"), 16);
  assert.equal(perSession.get("ses_d"), 16);
  assert.equal(perSession.get("ses_e"), 16);
  assert.equal(perSession.get(SESSION), 16);
  assert.equal(perSession.get(SESSION_B), undefined, "ses_other is outside the 64-record window");
  assert.equal(views[0].sessionID, "ses_c");
  assert.equal(views[0].stepKey, "ses_c:msg_00");
  assert.equal(views[15].stepKey, "ses_c:msg_15");
  assert.equal(views[16].sessionID, "ses_d");
  assert.equal(views[63].sessionID, SESSION);
  assert.deepEqual(ledger.listUnavailableSteps(), views, "view is deterministic");

  const snapshot = buildAttributionSnapshot(fixtureInput({
    unavailableSteps: views,
    unavailableStepTotal: ledger.unavailableStepTotal(),
    diagnostics: {
      ...fixtureInput().diagnostics,
      // The unavailable-step view cap is a visibility bound, not a trimmed
      // eviction-record store: F-06's backstop must not be inferred from it.
      evictions: { ...fixtureInput().diagnostics.evictions, recordsTruncated: false },
    },
  }));
  assertSnapshotV2(snapshot);
  assert.deepEqual(snapshot.diagnostics.unavailableSteps, { total: 130, emitted: 64, truncated: true });
  assert.equal(snapshot.status, "unavailable");
  assert.deepEqual(codes(snapshot), ["authoritative_usage_unavailable"]);
  assert.deepEqual(snapshot.unavailableSteps, views);
  assert.equal(/"(tokens|costUSD|input|output)"\s*:/.test(JSON.stringify(snapshot.unavailableSteps)), false);
});

test("4C-C-12: shuffled conflict + malformed views emit exactly one code each [I]", () => {
  const conflictView: UnavailableStepView = {
    stepKey: `${SESSION}:msg_conflict`,
    sessionID: SESSION,
    assistantMessageID: "msg_conflict",
    rank: 1,
    reason: "conflicted_usage_unresolved",
    conflictCount: 2,
    candidates: [
      { seq: 3, aggregateID: SESSION, fingerprint: "100|20|0|5|2|0.001", authority: "equal_seq" },
      { seq: 3, aggregateID: SESSION, fingerprint: "100|21|0|5|2|0.002", authority: "equal_seq" },
    ],
    basis: "conflict",
    source: { kind: "derived" },
  };
  const malformedView: UnavailableStepView = {
    stepKey: `${SESSION_B}:msg_bad`,
    sessionID: SESSION_B,
    assistantMessageID: "msg_bad",
    rank: 1,
    reason: "higher_seq_usage_absent",
    conflictCount: 0,
    candidates: [],
    basis: "malformed_authoritative_usage",
    source: { kind: "event", eventType: "session.step.ended" },
  };

  const canonical = JSON.stringify(buildAttributionSnapshot(fixtureInput({
    unavailableSteps: [conflictView, malformedView],
    unavailableStepTotal: 2,
    terminalEvidenceSessions: [SESSION, SESSION_B],
  })));
  for (const order of shuffles([conflictView, malformedView])) {
    const snapshot = buildAttributionSnapshot(fixtureInput({
      unavailableSteps: order,
      unavailableStepTotal: order.length,
      terminalEvidenceSessions: [SESSION, SESSION_B],
    }));
    assertSnapshotV2(snapshot);
    assert.equal(JSON.stringify(snapshot), canonical, "view order never changes builder bytes");
    assert.deepEqual(codes(snapshot), ["authoritative_usage_unavailable", "step_conflict"]);
    assert.equal(snapshot.finalityReasons.filter((reason) => reason.code === "step_conflict").length, 1);
    assert.equal(snapshot.finalityReasons.filter((reason) => reason.code === "authoritative_usage_unavailable").length, 1);
    assert.equal(snapshot.status, "unavailable");
  }
});

// ---------------------------------------------------------------------------
// 4C-C-13…17 — eviction channel, backstops and benign flush
// ---------------------------------------------------------------------------

test("4C-C-13: tool capacity + age records stay hard after removal via counter backstop [I]", () => {
  const store = createEvictionRecordStore();
  store.add({ sessionID: SESSION, callID: CALL, basis: "tool:capacity" });
  store.add({ sessionID: SESSION, assistantMessageID: "msg_1", basis: "tool:age" });
  const records = [...store.records()];
  const counters = { evicted: 1, expired: 1 };
  const NO_COUNTERS = { evicted: 0, expired: 0 };

  const direct = evictionFinalityReasons(records, NO_COUNTERS);
  assert.equal(direct.overlapping, true);
  assert.deepEqual(direct.reasons, [
    { code: "tool_call_age_expiry", sessions: [SESSION] },
    { code: "tool_call_capacity_eviction", sessions: [SESSION] },
  ]);
  const backstop = evictionFinalityReasons([], counters);
  assert.equal(backstop.overlapping, true);
  assert.deepEqual(backstop.reasons.map((reason) => reason.code), [
    "tool_call_age_expiry", "tool_call_capacity_eviction",
  ]);
  assert.deepEqual(backstop.reasons.map((reason) => reason.sessions), [[], []]);

  const canonical = JSON.stringify(buildAttributionSnapshot(fixtureInput({
    toolSnapshot: { ...ZERO_TOOL, evicted: 1, expired: 1 },
    evictionRecords: records,
    terminalEvidenceSessions: [SESSION],
    diagnostics: {
      ...fixtureInput().diagnostics,
      evictions: { ...fixtureInput().diagnostics.evictions, toolCalls: 2 },
      dropped: { ...fixtureInput().diagnostics.dropped, droppedCalls: 2 },
    },
  })));
  for (const order of shuffles(records)) {
    const snapshot = buildAttributionSnapshot(fixtureInput({
      toolSnapshot: { ...ZERO_TOOL, evicted: 1, expired: 1 },
      evictionRecords: order,
      terminalEvidenceSessions: [SESSION],
      diagnostics: {
        ...fixtureInput().diagnostics,
        evictions: { ...fixtureInput().diagnostics.evictions, toolCalls: 2 },
        dropped: { ...fixtureInput().diagnostics.dropped, droppedCalls: 2 },
      },
    }));
    assertSnapshotV2(snapshot);
    assert.equal(JSON.stringify(snapshot), canonical);
    assert.equal(snapshot.status, "unavailable", "zero steps plus hard loss is never final");
    assert.deepEqual(codes(snapshot), ["tool_call_age_expiry", "tool_call_capacity_eviction"]);
    assert.equal(codes(snapshot).includes("legitimate_empty_session"), false);
    assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, true);
  }

  const trimmed = buildAttributionSnapshot(fixtureInput({
    toolSnapshot: { ...ZERO_TOOL, evicted: 1, expired: 1 },
    evictionRecords: [],
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(trimmed);
  assert.deepEqual(codes(trimmed), ["tool_call_age_expiry", "tool_call_capacity_eviction"]);
  assert.equal(trimmed.status, "unavailable");
});

test("4C-C-14: ledger eviction overlap gate is closed for retained, seen and unseen IDs [I]", () => {
  const attribution: EvictionAttribution = {
    sessionIDs: new Set([SESSION]),
    callIDs: new Set([CALL]),
    stepKeys: new Set([STEP_KEY]),
  };
  const seen = [SESSION, SESSION_B];
  const records: EvictionRecord[] = [
    { sessionID: SESSION, stepKey: STEP_KEY, basis: "ledger:step_cap_eviction" },
    { sessionID: SESSION_B, basis: "ledger:session_cap_eviction" },
    { sessionID: SESSION, stepKey: STEP_KEY, callID: CALL, basis: "ledger:stop_flush" },
    { sessionID: SESSION, assistantMessageID: "msg_1", basis: "ledger:aux_cap_eviction" },
  ];
  const result = evictionFinalityReasons(records, { evicted: 0, expired: 0 }, attribution, seen);
  assert.equal(result.overlapping, true);
  assert.deepEqual(result.reasons, [
    { code: "ledger_step_eviction_overlap", sessions: [SESSION] },
    { code: "ledger_step_eviction_overlap", sessions: [SESSION_B] },
  ]);

  assert.deepEqual(
    evictionFinalityReasons(
      [{ sessionID: SESSION, stepKey: STEP_KEY, callID: CALL, basis: "ledger:stop_flush" }],
      { evicted: 0, expired: 0 }, attribution, seen,
    ),
    { reasons: [], overlapping: false },
    "benign stop_flush",
  );
  assert.deepEqual(
    evictionFinalityReasons(
      [{ sessionID: "ses_unseen", callID: "call_unseen", basis: "ledger:age_cap" }],
      { evicted: 0, expired: 0 }, attribution, seen,
    ),
    { reasons: [], overlapping: false },
    "unseen session stays benign",
  );
});

test("4C-C-15: eviction store fails closed, dedupes and trims at 64/session and 4096/global [I]", () => {
  const privacy = createEvictionRecordStore();
  privacy.add({
    sessionID: "ses_1 /etc/passwd SECRET",
    assistantMessageID: "msg with arguments",
    callID: "call_1\nSENTINEL",
    stepKey: "step /tmp/token",
    basis: "tool:capacity arg=SECRET /etc/passwd",
  });
  privacy.add({ sessionID: SESSION, callID: CALL, basis: "custom:unknown_basis" });
  const serialized = JSON.stringify(privacy.records());
  for (const forbidden of ["SECRET", "/etc/passwd", "/tmp/", "arguments", "SENTINEL", "arg=", "\\n"]) {
    assert.equal(serialized.includes(forbidden), false, `leaked ${forbidden}`);
  }
  assert.deepEqual(privacy.records()[0], { basis: "unknown:basis" });
  assert.equal(privacy.records()[1].basis, "custom:unknown_basis");
  const failedClosed = evictionFinalityReasons(privacy.records(), { evicted: 0, expired: 0 });
  assert.equal(failedClosed.overlapping, true);
  assert.equal(failedClosed.reasons.some((reason) => reason.code === "ephemeral_eviction_overlap"), true);

  const duplicates = createEvictionRecordStore();
  const duplicate: EvictionRecord = { sessionID: SESSION, callID: CALL, basis: "tool:capacity" };
  for (let index = 0; index < 10; index += 1) duplicates.add({ ...duplicate });
  assert.equal(duplicates.records().length, 1);
  assert.equal(duplicates.truncated(), false);

  const perSession = createEvictionRecordStore();
  for (let index = 0; index < 65; index += 1) {
    perSession.add({ sessionID: SESSION, callID: `call_${index}`, basis: "tool:capacity" });
  }
  assert.equal(perSession.records().length, 64);
  assert.equal(perSession.truncated(), true);
  assert.equal(perSession.records().some((record) => record.callID === "call_0"), false);
  assert.equal(perSession.records().some((record) => record.callID === "call_64"), true);

  const global = createEvictionRecordStore();
  for (let session = 0; session < 64; session += 1) {
    for (let index = 0; index < 64; index += 1) {
      global.add({ sessionID: `ses_${session}`, callID: `call_${session}_${index}`, basis: "tool:capacity" });
    }
  }
  assert.equal(global.records().length, 4096);
  assert.equal(global.truncated(), false);
  global.add({ sessionID: "ses_extra", callID: "call_extra", basis: "tool:capacity" });
  assert.equal(global.records().length, 4096);
  assert.equal(global.truncated(), true);
  assert.equal(global.records().some((record) => record.callID === "call_0_0"), false);
  assert.equal(global.records().some((record) => record.callID === "call_extra"), true);
});

test("4C-C-16: F-06 trimmed records + ledger expiry backstop must force non-final [I] [RED]", () => {
  const store = createEvictionRecordStore();
  for (let index = 0; index < 65; index += 1) {
    store.add({ sessionID: SESSION, callID: `call_${index}`, basis: "tool:capacity" });
  }
  assert.equal(store.records().length, 64, "per-session FIFO trim");
  assert.equal(store.truncated(), true);
  assert.equal(store.records().some((record) => record.callID === "call_0"), false);
  assert.equal(store.records().some((record) => record.callID === "call_64"), true);

  // Five real ledger expiries, but the detail records themselves are trimmed away.
  const ledger = createLedger({ maxStepRecordsPerSession: 1 });
  const records: LedgerRecord[] = [];
  for (let index = 0; index < 6; index += 1) {
    records.push(...ledger.ingestEvent(stepEnded(`msg_${index}`, undefined, index + 1, 1000 + index)));
  }
  assert.equal(ledger.snapshot().expired, 5);
  assert.equal(records.filter((record) => record.kind === "expiry").length, 5);

  function inputFor(truncated: boolean, expired: number): SnapshotInput {
    return withEvictionTruncation(fixtureInput({
      ledgerSnapshot: { ...ZERO_LEDGER, expired, capacityExpired: expired },
      evictionRecords: [], // all trimmed detail is gone from the producer view
      terminalEvidenceSessions: [SESSION],
      diagnostics: {
        ...fixtureInput().diagnostics,
        evictions: { ...fixtureInput().diagnostics.evictions, ledgerSteps: expired },
      },
    }), truncated);
  }

  const control = buildAttributionSnapshot(inputFor(false, 0));
  assertSnapshotV2(control);
  assert.equal(control.status, "final", "control: no trim and no expiry is a legitimate empty session");
  assert.deepEqual(codes(control), ["legitimate_empty_session"]);

  const backstopped = buildAttributionSnapshot(inputFor(store.truncated(), ledger.snapshot().expired));
  assertSnapshotV2(backstopped);
  assert.notEqual(backstopped.status, "final", "F-06: trim + ledger expiry must defeat false final");
  assert.equal(codes(backstopped).includes("legitimate_empty_session"), false);
  assert.ok(
    codes(backstopped).some((code) => EVICTION_LOSS_CODES.has(code)),
    "F-06: eviction loss must remain visible when detail is trimmed",
  );
  assert.equal(backstopped.evictionCount, 5, "cap counters are never normalized away");
  assert.equal(backstopped.expiryCount, 5);
});

test("4C-C-17: benign rank-0 stop_flush stays final with pinned eviction counter [I]", () => {
  const ledger = createLedger();
  assert.deepEqual(ledger.ingestEvent(stepStarted("msg_open", 1, 1000)), []);
  const stopped = ledger.stop();
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].kind, "expiry");
  assert.equal(stopped[0].reason, "stop_flush");
  assert.equal(stopped[0].label, "unavailable");
  assert.equal(stopped[0].tokens, undefined);
  assert.equal(ledger.snapshot().expired, 1);
  assert.deepEqual(ledger.stop(), [], "stop() is idempotent");
  assert.equal(ledger.snapshot().expired, 1);

  const evictionRecords = ledgerEvictionRecords(stopped);
  assert.deepEqual(evictionRecords, [{
    sessionID: SESSION,
    stepKey: `${SESSION}:msg_open`,
    assistantMessageID: "msg_open",
    basis: "ledger:stop_flush",
  }]);
  assert.deepEqual(
    evictionFinalityReasons(evictionRecords, { evicted: 0, expired: 0 }, {
      sessionIDs: new Set([SESSION]), callIDs: new Set(), stepKeys: new Set([`${SESSION}:msg_open`]),
    }, [SESSION]),
    { reasons: [], overlapping: false },
  );

  const snapshot = snapshotForLedger(ledger, stopped);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), ["legitimate_empty_session"]);
  assert.deepEqual(snapshot.finalityReasons[0].sessions, [SESSION]);
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, false);
  assert.equal(snapshot.expiryCount, 1);
  assert.equal(snapshot.evictionCount, 1, "benign flush is not an eviction, but ledgerSteps is pinned");
  assert.equal(snapshot.measuredSteps.length, 0);
  assert.equal(snapshot.unattributedOutput, 0);
});

// ---------------------------------------------------------------------------
// 4C-C-18…22 — builder determinism, finality mapping, conservation, reconciliation
// ---------------------------------------------------------------------------

test("4C-C-18: fractional unallocated output is byte-identical under permutation [I]", () => {
  const specs: Array<[string, string, number, number]> = [
    [SESSION, "msg_a", 10.5, 2.25],
    [SESSION, "msg_b", 20.25, 0.125],
    [SESSION, "msg_c", 30.75, 0.5],
  ];
  const steps: MeasuredStepView[] = [];
  const calls: ToolAttributionRecord[] = [];
  const allocationResults: AllocationResult[] = [];
  for (const [sessionID, id, output, unallocated] of specs) {
    const step: MeasuredStepView = {
      stepKey: `${sessionID}:${id}`, sessionID, assistantMessageID: id,
      output, tokens: tokens(output), costUSD: 0.001, rank: 1,
    };
    const fixture = measuredFixtures(step, { unallocated, allocated: output - unallocated });
    steps.push(step);
    calls.push(fixture.call);
    allocationResults.push(fixture.allocation);
  }
  const canonical = JSON.stringify(buildAttributionSnapshot(fixtureInput({ steps, calls, allocationResults })));
  const stepOrders = shuffles(steps);
  const callOrders = shuffles(calls);
  const resultOrders = shuffles(allocationResults);
  for (let index = 0; index < stepOrders.length; index += 1) {
    const snapshot = buildAttributionSnapshot(fixtureInput({
      steps: stepOrders[index],
      calls: callOrders[index],
      allocationResults: resultOrders[index],
    }));
    assertSnapshotV2(snapshot);
    assert.equal(JSON.stringify(snapshot), canonical, "float order never changes bytes");
    assert.equal(snapshot.unattributedOutput, 2.875);
    for (const measured of snapshot.measuredSteps) {
      assert.equal(measured.conservation.equalsOutput, true);
    }
  }
});

test("4C-C-19: multiple causes per reason code merge into one sorted detail-bearing entry [I]", () => {
  const step: MeasuredStepView = {
    stepKey: STEP_KEY, sessionID: SESSION, assistantMessageID: "msg_1",
    output: 100, tokens: tokens(100), costUSD: 0.001, rank: 1,
  };
  const measured = measuredFixtures(step);
  const missingAfter = measuredFixtures(
    { ...step, stepKey: `${SESSION}:msg_missing`, assistantMessageID: "msg_missing", output: 5 },
    {
      callID: "call_missing",
      lifecycle: "MISSING_AFTER",
      semanticOutcome: "unavailable",
      reason: "finalize_flush_no_terminal",
      evidence: ["finalize"],
      allocated: 5,
    },
  );
  const interrupted = measuredFixtures(
    { ...step, stepKey: `${SESSION}:msg_interrupted`, assistantMessageID: "msg_interrupted", output: 6 },
    { callID: "call_interrupted", lifecycle: "INTERRUPTED", semanticOutcome: "interrupted", allocated: 6 },
  );
  const conflictView: UnavailableStepView = {
    stepKey: `${SESSION}:msg_conflict`, sessionID: SESSION, assistantMessageID: "msg_conflict",
    rank: 1, reason: "conflicted_usage_unresolved", conflictCount: 1,
    candidates: [{ seq: 3, aggregateID: SESSION, fingerprint: "100|20|0|5|2|0.001", authority: "equal_seq" }],
    basis: "conflict", source: { kind: "derived" },
  };
  const malformedView: UnavailableStepView = {
    stepKey: `${SESSION}:msg_bad`, sessionID: SESSION, assistantMessageID: "msg_bad",
    rank: 1, reason: "malformed_or_missing_tokens", conflictCount: 0, candidates: [],
    basis: "malformed_authoritative_usage", source: { kind: "event", eventType: "session.step.ended" },
  };
  const evictionRecords: EvictionRecord[] = [
    { sessionID: SESSION, callID: CALL, basis: "tool:capacity" },
    { sessionID: SESSION, basis: "tool:age" },
  ];
  const summary = {
    sessions: [{
      sessionID: SESSION, degraded: false, conflictSignals: 0, outOfOrderSignals: 1,
      expiredWithStep: 0, cancelledWithStep: 0, correctionsWithStep: 0,
      affectedStepKeys: [STEP_KEY], truncated: false, saturated: false,
    }],
    gapSignals: 0,
    expiryBasisCounts: {},
    sessionsTruncated: false,
  };

  function build(order: number): ToolAttributionSnapshot {
    const calls = shuffles([measured.call, missingAfter.call, interrupted.call])[order % 4];
    const results = shuffles([measured.allocation, missingAfter.allocation, interrupted.allocation])[order % 4];
    const views = shuffles([conflictView, malformedView])[order % 4];
    const evictions = shuffles(evictionRecords)[order % 4];
    return buildAttributionSnapshot(fixtureInput({
      steps: [step],
      calls,
      allocationResults: results,
      unavailableSteps: views,
      unavailableStepTotal: views.length,
      evictionRecords: evictions,
      ledgerSnapshot: { ...ZERO_LEDGER, conflicts: 1 },
      toolSnapshot: { ...ZERO_TOOL, conflicts: 1 },
      collectorStats: { ...fixtureInput().collectorStats, droppedMalformed: 1 },
      diagnostics: {
        ...fixtureInput().diagnostics,
        collection: { ...fixtureInput().diagnostics.collection, errors: 1, errorKinds: ["malformed_event"] },
        cleanup: { ...fixtureInput().diagnostics.cleanup, failedStages: ["ledger_flush"] },
        assistantFallback: { ...fixtureInput().diagnostics.assistantFallback, unavailableSessions: [SESSION] },
        correlation: summary,
      },
    }));
  }

  const canonical = JSON.stringify(build(0));
  for (let order = 1; order < 4; order += 1) {
    assert.equal(JSON.stringify(build(order)), canonical, "shuffled causes are byte-identical");
  }
  const snapshot = build(0);
  assertSnapshotV2(snapshot);
  const emitted = codes(snapshot);
  assert.deepEqual(emitted, [...emitted].sort());
  assert.equal(new Set(emitted).size, emitted.length, "one reason per code");
  assert.deepEqual(emitted, [
    "allocation_incomplete", "assistant_fallback_unavailable", "authoritative_usage_unavailable",
    "call_conflict", "cleanup_incomplete", "collection_error", "correlation_degraded",
    "dropped_event", "step_conflict", "tool_call_age_expiry", "tool_call_capacity_eviction",
  ]);
  assert.equal(snapshot.status, "incomplete");
  const degraded = snapshot.finalityReasons.find((reason) => reason.code === "correlation_degraded");
  assert.equal(degraded?.detail, "collector_out_of_order");
  for (const reason of snapshot.finalityReasons) {
    assert.ok(reason.detail === undefined || typeof reason.detail === "string");
    assert.deepEqual(reason.sessions, [...new Set(reason.sessions)].sort());
  }
});

test("4C-C-20: zero-step finality mapping keeps legitimate-empty disjoint from loss [I]", () => {
  const legitimate = buildAttributionSnapshot(fixtureInput({ terminalEvidenceSessions: [SESSION] }));
  assertSnapshotV2(legitimate);
  assert.equal(legitimate.status, "final");
  assert.deepEqual(codes(legitimate), ["legitimate_empty_session"]);
  assert.equal(legitimate.measuredSteps.length, 0);

  const withHardReason = buildAttributionSnapshot(fixtureInput({
    terminalEvidenceSessions: [SESSION],
    collectorStats: { ...fixtureInput().collectorStats, droppedUnknown: 1 },
  }));
  assertSnapshotV2(withHardReason);
  assert.equal(withHardReason.status, "unavailable");
  assert.deepEqual(codes(withHardReason), ["dropped_event"]);
  assert.equal(codes(withHardReason).includes("legitimate_empty_session"), false);

  const noTerminal = buildAttributionSnapshot(fixtureInput());
  assertSnapshotV2(noTerminal);
  assert.equal(noTerminal.status, "unavailable");
  assert.deepEqual(codes(noTerminal), ["zero_steps_no_terminal_evidence"]);

  const step: MeasuredStepView = {
    stepKey: STEP_KEY, sessionID: SESSION, assistantMessageID: "msg_1",
    output: 12, tokens: tokens(12), costUSD: 0.001, rank: 1,
  };
  const unavailable = measuredFixtures(step, { status: "unavailable", allocated: 0, unallocated: 12 });
  const allUnavailable = buildAttributionSnapshot(fixtureInput({ steps: [step], allocationResults: [unavailable.allocation] }));
  assertSnapshotV2(allUnavailable);
  assert.equal(allUnavailable.status, "unavailable");
  assert.ok(codes(allUnavailable).includes("allocation_unavailable"));
  assert.equal(codes(allUnavailable).includes("legitimate_empty_session"), false);
});

test("4C-C-21: unavailable allocation rows are zero, excluded from rollups, and conserved [I]", () => {
  const step: MeasuredStepView = {
    stepKey: STEP_KEY, sessionID: SESSION, assistantMessageID: "msg_1",
    output: 100, tokens: tokens(100), costUSD: 0.001, rank: 1,
  };
  const estimated = measuredFixtures(step, { callID: "call_mcp", identity: identity("mcp_resolved", "srv_1") });
  const unavailable = measuredFixtures(step, {
    callID: "call_no_weight", rowClass: "unavailable", weight: null, rowReason: "weight_unavailable", allocated: 0,
  });
  const allocation: AllocationResult = {
    ...estimated.allocation,
    rows: [estimated.allocation.rows[0], unavailable.allocation.rows[0]],
  };

  function build(rowOrder: number, callOrder: number): ToolAttributionSnapshot {
    return buildAttributionSnapshot(fixtureInput({
      steps: [step],
      calls: shuffles([estimated.call, unavailable.call])[callOrder % 2],
      allocationResults: [{ ...allocation, rows: shuffles(allocation.rows)[rowOrder % 2] }],
    }));
  }
  // Calls are sorted by callID by the builder, so their order is [I] bytes.
  const canonical = JSON.stringify(build(0, 0));
  assert.equal(JSON.stringify(build(0, 1)), canonical, "call order never changes bytes");
  // Raw allocation-row order is caller-shaped input (P2 F-08), so the [I]
  // assertions below are on the canonical values, not on raw row array order.
  for (let rowOrder = 1; rowOrder < 2; rowOrder += 1) {
    const permuted = build(rowOrder, 0);
    assert.equal(permuted.status, "final");
    assert.equal(permuted.measuredSteps[0].conservation.equalsOutput, true);
    assert.equal(permuted.mcpRollups.length, 1);
    assert.equal(permuted.mcpRollups[0].calls, 1);
    const rows = permuted.measuredSteps[0].allocation.rows;
    assert.equal(rows.find((row) => row.callID === "call_no_weight")?.allocated, 0);
    assert.equal(rows.find((row) => row.callID === "call_mcp")?.allocated, 100);
  }
  const snapshot = build(0, 0);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
  assert.equal(snapshot.measuredSteps[0].conservation.allocated, 100);
  assert.equal(snapshot.measuredSteps[0].toolCalls.length, 2);
  const unavailableCall = snapshot.measuredSteps[0].toolCalls.find((call) => call.callID === "call_no_weight");
  assert.equal(unavailableCall?.allocation.classification, "unavailable");
  assert.equal(unavailableCall?.allocation.row?.allocated, 0);
  const availableCall = snapshot.measuredSteps[0].toolCalls.find((call) => call.callID === "call_mcp");
  assert.equal(availableCall?.allocation.classification, "estimated");
  assert.equal(snapshot.mcpRollups.length, 1);
  assert.equal(snapshot.mcpRollups[0].calls, 1, "unavailable row cannot contribute a rollup call");
  assert.equal(snapshot.mcpRollups[0].allocated, 100);
  assert.equal(snapshot.unattributedOutput, 0);
});

test("4C-C-22: repeated reconciliation is read-only and never changes status [I]", () => {
  const stepEvent = stepEnded("msg_1", { tokens: tokens(20), costUSD: 0.001 }, 2, 2000);
  function withSnapshot(cost: number): { ledger: Ledger; records: LedgerRecord[] } {
    const ledger = createLedger();
    const records = ledger.ingestEvent(stepEvent);
    ledger.ingestSnapshot(SESSION, tokens(200), cost, 3000);
    return { ledger, records };
  }

  const consistent = withSnapshot(0.02);
  const first = consistent.ledger.reconcile(SESSION);
  assert.deepEqual(consistent.ledger.reconcile(SESSION), first, "reconcile is read-only");
  assert.deepEqual(consistent.ledger.reconcile(SESSION), first);
  assert.equal(first.verdict, "consistent_diagnostic");
  assert.equal(first.residual.label, "unavailable");
  assert.equal(first.residual.value, 0.019);
  assert.deepEqual(first.disjointness, { additiveSet: "enforced", subsetOfC: "unproven" });

  const negative = withSnapshot(0.0005);
  const alarm = negative.ledger.reconcile(SESSION);
  assert.equal(alarm.verdict, "negative_residual");
  assert.deepEqual(negative.ledger.reconcile(SESSION), alarm);

  const missing = createLedger();
  missing.ingestEvent(stepEvent);
  assert.equal(missing.reconcile(SESSION).verdict, "missing_snapshot");

  function build(ledger: Ledger, records: readonly LedgerRecord[], result: ReturnType<Ledger["reconcile"]>): ToolAttributionSnapshot {
    return snapshotForLedger(ledger, records, {
      reconciliation: [result],
      diagnostics: {
        ...fixtureInput().diagnostics,
        reconciliation: {
          verdicts: { ...fixtureInput().diagnostics.reconciliation.verdicts, [result.verdict]: 1 },
          negativeResidualSessions: result.verdict === "negative_residual" ? [SESSION] : [],
          indeterminateSessions: result.verdict === "indeterminate" ? [SESSION] : [],
        },
      },
    });
  }

  const baseline = snapshotForLedger(consistent.ledger, consistent.records);
  const withReconciliation = build(consistent.ledger, consistent.records, first);
  // Reconciliation is reported in diagnostics only: status, reasons and all
  // allocation/conservation fields are unchanged (the verdict counter differs).
  assert.equal(withReconciliation.status, baseline.status);
  assert.deepEqual(codes(withReconciliation), codes(baseline));
  assert.deepEqual(withReconciliation.measuredSteps, baseline.measuredSteps);
  assert.equal(withReconciliation.unattributedOutput, baseline.unattributedOutput);
  assert.equal(withReconciliation.diagnostics.reconciliation.verdicts.consistent_diagnostic, 1);
  assertSnapshotV2(withReconciliation);
  assert.equal(withReconciliation.status, "final");
  assert.equal(withReconciliation.measuredSteps[0].conservation.equalsOutput, true);

  const alarmSnapshot = build(negative.ledger, negative.records, alarm);
  assertSnapshotV2(alarmSnapshot);
  assert.equal(alarmSnapshot.status, "final", "negative residual is diagnostic-only, never a verdict");
  assert.deepEqual(alarmSnapshot.diagnostics.reconciliation.negativeResidualSessions, [SESSION]);
  assert.equal(alarmSnapshot.unattributedOutput, baseline.unattributedOutput);
});

// ---------------------------------------------------------------------------
// 4C-C-23…26 — conservation, all-channel finality, F-03 replay, privacy
// ---------------------------------------------------------------------------

test("4C-C-23: conservation holds after C1/C2/C4/C6 and cap eviction [I]", () => {
  const ledger = createLedger({ maxStepRecordsPerSession: 3 });
  const records: LedgerRecord[] = [];
  records.push(...ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(20), costUSD: 0.001 }, 2, 1000)));
  const c1 = ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(20), costUSD: 0.001 }, 2, 1100));
  assert.deepEqual(c1, []);
  records.push(...c1);

  records.push(...ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(21), costUSD: 0.002 }, 2, 1200)), ...[]);
  const c4 = ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(22), costUSD: 0.003 }, 2, 1250));
  records.push(...c4);
  const c2 = ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(23), costUSD: 0.004 }, 3, 1300));
  records.push(...c2);
  assert.equal(correctionOf(c2)?.reason, "conflict_resolved_by_higher_seq");

  records.push(...ledger.ingestEvent(stepEnded("msg_b", { tokens: tokens(40), costUSD: 0.005 }, 2, 1400)));
  records.push(...ledger.ingestEvent(stepEnded("msg_b", undefined, 3, 1500))); // C6
  records.push(...ledger.ingestEvent(stepEnded("msg_c", { tokens: tokens(50), costUSD: 0.006 }, 2, 1600)));
  const capped = ledger.ingestEvent(stepEnded("msg_d", { tokens: tokens(60), costUSD: 0.007 }, 2, 1700));
  records.push(...capped);
  assert.ok(capped.some((record) => record.kind === "expiry" && record.reason === "step_cap_eviction"));

  const measured = ledger.listMeasuredSteps();
  // msg_a was cap-evicted after resolution; msg_b is C6-unavailable; msg_c and
  // msg_d retain their exact authoritative values with no clamp or fabrication.
  assert.deepEqual(measured.map((step) => [step.assistantMessageID, step.output]), [["msg_c", 50], ["msg_d", 60]]);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].assistantMessageID, "msg_b");
  assert.equal(views[0].reason, "higher_seq_usage_absent");

  const snapshot = snapshotForLedger(ledger, records);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.measuredSteps.length, 2);
  for (const step of snapshot.measuredSteps) {
    assert.equal(step.conservation.equalsOutput, true);
    assert.equal(step.conservation.allocated, step.measuredOutput);
  }
  assert.deepEqual(snapshot.measuredSteps.map((step) => step.measuredOutput), [50, 60]);
  assert.equal(snapshot.unattributedOutput, 0);
  assert.ok(codes(snapshot).includes("authoritative_usage_unavailable"));
  assert.ok(codes(snapshot).includes("ledger_step_eviction_overlap"));
  assert.equal(snapshot.evictionCount, ledger.snapshot().expired);
  assert.equal(snapshot.expiryCount, ledger.snapshot().expired);

  // [I] byte identity under permutation of calls, allocations and view order.
  const ledgerSnapshot = ledger.snapshot();
  const base = fixtureInput({
    steps: snapshot.measuredSteps.map((step) => ({
      stepKey: step.stepKey, sessionID: step.sessionID, assistantMessageID: step.assistantMessageID,
      output: step.measuredOutput, tokens: tokens(step.measuredOutput), costUSD: 0.001, rank: 1 as const,
    })),
    calls: snapshot.measuredSteps.flatMap((step) => step.toolCalls),
    allocationResults: snapshot.measuredSteps.map((step) => step.allocation),
    unavailableSteps: snapshot.unavailableSteps,
    unavailableStepTotal: snapshot.unavailableSteps.length,
    ledgerSnapshot,
    evictionRecords: ledgerEvictionRecords(records),
  });
  const canonical = JSON.stringify(buildAttributionSnapshot(base));
  assert.equal(JSON.stringify(buildAttributionSnapshot({
    ...base,
    calls: [...base.calls].reverse(),
    allocationResults: [...base.allocationResults].reverse(),
    unavailableSteps: [...base.unavailableSteps].reverse(),
    evictionRecords: [...base.evictionRecords].reverse(),
  })), canonical);
});

test("4C-C-24: all loss channels produce one non-final status with unique sorted codes [I]", () => {
  const step: MeasuredStepView = {
    stepKey: STEP_KEY, sessionID: SESSION, assistantMessageID: "msg_1",
    output: 10, tokens: tokens(10), costUSD: 0.001, rank: 1,
  };
  const measured = measuredFixtures(step);
  const missingAfter = measuredFixtures(
    { ...step, stepKey: `${SESSION}:msg_missing`, assistantMessageID: "msg_missing", output: 3 },
    { callID: "call_missing", lifecycle: "MISSING_AFTER", semanticOutcome: "unavailable",
      reason: "finalize_flush_no_terminal", evidence: ["finalize"] },
  );
  const conflictView: UnavailableStepView = {
    stepKey: `${SESSION}:msg_conflict`, sessionID: SESSION, assistantMessageID: "msg_conflict",
    rank: 1, reason: "conflicted_usage_unresolved", conflictCount: 1,
    candidates: [{ aggregateID: SESSION_B, fingerprint: "100|20|0|5|2|0.001", authority: "cross_aggregate" }],
    basis: "conflict", source: { kind: "derived" },
  };
  const malformedView: UnavailableStepView = {
    stepKey: `${SESSION}:msg_bad`, sessionID: SESSION, assistantMessageID: "msg_bad",
    rank: 1, reason: "malformed_or_missing_tokens", conflictCount: 0, candidates: [],
    basis: "malformed_authoritative_usage", source: { kind: "event", eventType: "session.step.ended" },
  };
  const evictionRecords: EvictionRecord[] = [
    { sessionID: SESSION, callID: CALL, basis: "tool:capacity" },
    { sessionID: SESSION, basis: "tool:age" },
  ];
  const summary = {
    sessions: [{
      sessionID: SESSION, degraded: true, conflictSignals: 0, outOfOrderSignals: 0,
      expiredWithStep: 0, cancelledWithStep: 0, correctionsWithStep: 0,
      affectedStepKeys: [STEP_KEY], truncated: false, saturated: false,
    }],
    gapSignals: 0, expiryBasisCounts: {}, sessionsTruncated: false,
  };

  function build(order: number): ToolAttributionSnapshot {
    const calls = shuffles([measured.call, missingAfter.call])[order % 2];
    const views = shuffles([conflictView, malformedView])[order % 2];
    const evictions = shuffles(evictionRecords)[order % 2];
    return buildAttributionSnapshot(fixtureInput({
      steps: [step],
      calls,
      allocationResults: shuffles([measured.allocation, { ...missingAfter.allocation, output: 3 }])[order % 2],
      unavailableSteps: views,
      unavailableStepTotal: views.length,
      evictionRecords: evictions,
      toolSnapshot: { ...ZERO_TOOL, conflicts: 1, evicted: 1 },
      ledgerSnapshot: { ...ZERO_LEDGER, conflicts: 1 },
      collectorStats: { ...fixtureInput().collectorStats, droppedMalformed: 1 },
      diagnostics: {
        ...fixtureInput().diagnostics,
        collection: { ...fixtureInput().diagnostics.collection, errors: 1, errorKinds: ["malformed_event"] },
        cleanup: { ...fixtureInput().diagnostics.cleanup, failedStages: ["ledger_flush"] },
        assistantFallback: { ...fixtureInput().diagnostics.assistantFallback, unavailableSessions: [SESSION] },
        correlation: summary,
      },
    }));
  }

  const canonical = JSON.stringify(build(0));
  for (let order = 1; order < 4; order += 1) {
    assert.equal(JSON.stringify(build(order)), canonical, "all-channel shuffle is byte-identical");
  }
  const snapshot = build(0);
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "incomplete", "single non-final status even with every channel firing");
  const emitted = codes(snapshot);
  assert.deepEqual(emitted, [...emitted].sort());
  assert.equal(new Set(emitted).size, emitted.length, "no duplicate reason codes");
  for (const code of [
    "collection_error", "tool_call_capacity_eviction", "tool_call_age_expiry", "dropped_event",
    "step_conflict", "authoritative_usage_unavailable", "call_conflict",
    "higher_seq_supersede_unresolved", "allocation_incomplete", "assistant_fallback_unavailable",
    "correlation_degraded", "cleanup_incomplete",
  ]) {
    assert.ok(emitted.includes(code), `missing hard channel: ${code}`);
  }
  assert.equal(emitted.includes("stream_abort"), false, "one cause -> one code");
  assert.equal(emitted.includes("legitimate_empty_session"), false, "no false final legitimacy");
});

test("4C-C-25: F-03 resolved conflict via C2/C6/eviction must not emit step_conflict [I] [RED]", () => {
  const ledger = createLedger();
  const records: LedgerRecord[] = [];
  records.push(...ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(20), costUSD: 0.001 }, 2, 1000)));
  records.push(...ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(21), costUSD: 0.002 }, 2, 1100)));
  assert.equal(ledger.listUnavailableSteps().length, 1);
  records.push(...ledger.ingestEvent(stepEnded("msg_a", { tokens: tokens(22), costUSD: 0.003 }, 3, 1200)));
  records.push(...ledger.ingestEvent(stepEnded("msg_b", { tokens: tokens(40), costUSD: 0.004 }, 2, 1300)));
  records.push(...ledger.ingestEvent(stepEnded("msg_b", undefined, 3, 1400))); // C6
  records.push(...ledger.ingestEvent(stepStarted("msg_open", 4, 1500)));
  records.push(...ledger.stop()); // benign rank-0 stop_flush

  assert.deepEqual(ledger.listConflictedSteps(), [], "both conflicts resolved");
  assert.deepEqual(ledger.listUnavailableSteps().map((view) => view.reason), ["higher_seq_usage_absent"]);

  const snapshot = snapshotForLedger(ledger, records);
  assertSnapshotV2(snapshot);
  assert.equal(codes(snapshot).includes("step_conflict"), false, "F-03: no step_conflict after C2/C6 resolution");
  assert.equal(snapshot.conflictCount, 0, "F-03: conflictCount is current, not cumulative");
  assert.equal(snapshot.status, "incomplete", "only the C6 authoritative_usage_unavailable remains");
  assert.deepEqual(codes(snapshot), ["authoritative_usage_unavailable"]);
  assert.equal(ledger.snapshot().activeConflicts, 0, "F-03: no currently unresolved conflicts");
});

test("4C-C-26: plugin-shaped ledger/eviction/view replay is sentinel-free and bounded [I]", () => {
  const ledger = createLedger();
  const records: LedgerRecord[] = [];
  records.push(...ledger.ingestEvent(stepEnded("msg_ok", { tokens: tokens(20), costUSD: 0.001 }, 2, 2000)));
  const hostile = event("session.step.ended", {
    assistantMessageID: "msg_bad",
    finish: "stop",
    text: "SENTINEL_TEXT",
    prompt: "SENTINEL_PROMPT",
    arguments: "SENTINEL_ARG",
    path: "/SENTINEL_PATH",
    apiKey: "SENTINEL_KEY",
    result: "SENTINEL_RESULT",
  }, 2100, 3);
  records.push(...ledger.ingestEvent(hostile));

  const store = createEvictionRecordStore();
  store.add({ sessionID: SESSION, callID: "call_1\nSENTINEL_CALL", basis: "tool:capacity arg=SENTINEL_BASIS /etc/passwd" });
  for (let index = 0; index < 100; index += 1) {
    store.add({ sessionID: SESSION_B, callID: `call_${index}`, basis: "ledger:step_cap_eviction" });
  }
  assert.equal(store.records().length, 65, "64 for the flooded session + 1 other");
  assert.equal(store.truncated(), true);

  const views = ledger.listUnavailableSteps();
  const fixtures = ledger.listMeasuredSteps().map((step) => measuredFixtures(step));
  const base = fixtureInput({
    steps: ledger.listMeasuredSteps(),
    calls: fixtures.map((fixture) => fixture.call),
    allocationResults: fixtures.map((fixture) => fixture.allocation),
    unavailableSteps: views,
    unavailableStepTotal: ledger.unavailableStepTotal(),
    ledgerSnapshot: ledger.snapshot(),
    evictionRecords: [...store.records()],
    diagnostics: {
      ...fixtureInput().diagnostics,
      evictions: { ...fixtureInput().diagnostics.evictions, ledgerSteps: ledger.snapshot().expired },
      dropped: { ...fixtureInput().diagnostics.dropped, droppedSteps: ledger.unavailableStepTotal() },
    },
  });

  const canonical = JSON.stringify(buildAttributionSnapshot(base));
  for (const order of shuffles([...store.records()])) {
    const snapshot = buildAttributionSnapshot({
      ...base,
      evictionRecords: order,
      calls: [...base.calls].reverse(),
      unavailableSteps: [...base.unavailableSteps].reverse(),
    });
    assertSnapshotV2(snapshot);
    assert.equal(JSON.stringify(snapshot), canonical, "shuffled plugin-shaped arrays are byte-identical");
  }

  const snapshot = buildAttributionSnapshot(base);
  const serialized = JSON.stringify({ snapshot, records, views, evictionRecords: store.records() });
  for (const sentinel of [
    "SENTINEL_TEXT", "SENTINEL_PROMPT", "SENTINEL_ARG", "SENTINEL_PATH", "SENTINEL_KEY",
    "SENTINEL_RESULT", "SENTINEL_CALL", "SENTINEL_BASIS", "/etc/passwd", "arg=", "\\n",
  ]) {
    assert.equal(serialized.includes(sentinel), false, `leaked ${sentinel}`);
  }
  assert.equal(snapshot.status, "incomplete");
  assert.equal(snapshot.diagnostics.evictions.overlappingAttribution, true);
  for (const step of snapshot.unavailableSteps) {
    assert.ok(step.candidates.length <= 16);
    assert.equal(Object.hasOwn(step, "tokens"), false);
    assert.equal(Object.hasOwn(step, "costUSD"), false);
  }
  const emitted = codes(snapshot);
  assert.deepEqual(emitted, [...emitted].sort());
  assert.equal(new Set(emitted).size, emitted.length);
  // F-03/F-04/F-06 are asserted as dedicated red cases above (4C-C-02/07/16/25).
});
