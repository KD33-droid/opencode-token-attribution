/**
 * Frozen Phase 4C-3 replay validation — Agent B (collection/ordering).
 *
 * IDs implemented: 4C-B-01 … 4C-B-24 (exact IDs in test names).
 *
 * Taxonomy (frozen contract §2 / plan §8):
 *   [I] byte-identical invariant — identical durable replay, session
 *       isolation, fallback bounds/key, no synthetic keys, projection and
 *       snapshot determinism, collector termination enum.
 *   [O] fixed-order deterministic — gap/out-of-order split, LRU victim,
 *       conflict first-wins retained value, saturation count, deferred
 *       ephemeral reuse and unbounded durable state.
 *   [A] timestamp metadata, never authority — 4C-B-20 (and 4C-A-16 owned by
 *       Agent A): normalized outputs are asserted; no timestamp authority.
 *
 * 4C-B-18 is the frozen F-01 P0 RED expectation. The plugin-shaped scenario
 * (same assistant message ID with two different token fingerprints AFTER an
 * earlier accepted message) must force `assistant_fallback_unavailable` and a
 * non-final snapshot. Contract §5.3 records the tension between "not already
 * available" and "ambiguous duplicate IDs mark S unavailable"; no winner is
 * invented here. If the source still suppresses the signal, this test remains
 * RED and is reported as a blocker — no production edit is made by this agent.
 *
 * 4C-B-23 documents deferred unbounded durable state (F4C-07); it asserts no
 * false ceiling. 4C-B-22 documents deferred ephemeral ID reuse (F4C-06).
 *
 * No source file, shared helper, other agent test, runtime script, credential
 * or commit is touched by this file.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createCollector,
  DedupTracker,
  EMPTY_STATS,
  projectAssistantMessage,
  projectEvent,
  type Collector,
  type CollectorStats,
  type NormalizedEvent,
} from "../src/collect/index.ts";
import {
  createFallbackAvailability,
  fallbackKey,
  needsFallback,
  MAX_SEEN_ASSISTANT,
  MAX_SESSIONS,
} from "../src/collect/fallback-availability.ts";
import {
  createCorrelator,
  type CorrelationInput,
  type CorrelationSummary,
} from "../src/correlation/index.ts";
import {
  buildAttributionSnapshot,
  type SnapshotInput,
  type ToolAttributionRecord,
  type ToolAttributionSnapshot,
} from "../src/report/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_b";
const MSG = "msg_b";
const STEP = `${SESSION}:${MSG}`;
const CALL = "call_b";
const TOKENS = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
const TOKENS_OTHER = { input: 100, output: 99, reasoning: 0, cache: { read: 0, write: 0 } };

type Subscribe = (options: { types?: readonly string[]; signal?: AbortSignal }) => AsyncIterable<unknown>;

function source(values: readonly unknown[], failure?: unknown): Subscribe {
  return async function* () {
    for (const value of values) yield value;
    if (failure !== undefined) throw failure;
  };
}

async function collect(collector: Collector): Promise<NormalizedEvent[]> {
  const out: NormalizedEvent[] = [];
  for await (const event of collector.events()) out.push(event);
  return out;
}

function rawDurable(
  seq: number,
  type: string,
  data: Record<string, unknown> = { sessionID: SESSION },
  created = seq * 10,
): Record<string, unknown> {
  return {
    id: `evt_${seq}`,
    created,
    type,
    durable: { aggregateID: SESSION, seq, version: 1 },
    data,
  };
}

function rawEphemeral(id: string, created = 100): Record<string, unknown> {
  return {
    id,
    created,
    type: "session.usage.updated",
    data: { sessionID: SESSION, tokens: TOKENS, cost: 0 },
  };
}

function durableEvent(
  seq: number,
  type = "session.step.ended",
  data: Record<string, unknown> = { sessionID: SESSION },
  created = seq * 10,
): NormalizedEvent {
  return {
    eventType: type,
    eventID: `evt_${seq}`,
    created,
    durable: { aggregateID: SESSION, seq, version: 1 },
    sessionID: SESSION,
    data: data as NormalizedEvent["data"],
  };
}

function ephemeralEvent(id: string, created = 100): NormalizedEvent {
  return {
    eventType: "session.usage.updated",
    eventID: id,
    created,
    sessionID: SESSION,
    data: { sessionID: SESSION } as NormalizedEvent["data"],
  };
}

function codes(snapshot: ToolAttributionSnapshot): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function baseInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [],
    calls: [],
    allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: { ...EMPTY_STATS },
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
      collection: {
        errors: 0, errorKinds: [], abort: false,
        consumerTermination: "natural", partialConsumption: false,
      },
      evictions: {
        collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false,
      },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: {
          indeterminate: 0, consistent_diagnostic: 0, negative_residual: 0,
          missing_snapshot: 0, invalid_inputs: 0,
        },
        negativeResidualSessions: [], indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: {
        attempted: false, availableSessions: [], unavailableSessions: [],
      },
    },
    ...overrides,
  };
}

/** One retained measured step, call and exact allocation row. */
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
    promptKey: "prompt_b",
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

/**
 * Plugin-shaped collection diagnostic mapping, re-derived here because the
 * plugin is Main-owned. A terminal error wins; a cleanup abort is benign.
 */
function pluginCollectionDiagnostics(
  state: "natural" | "abort" | "error" | "streaming",
  cleanupStarted: boolean,
): SnapshotInput["diagnostics"]["collection"] {
  const consumerTermination = state === "error"
    ? "error"
    : state === "natural"
      ? "natural"
      : (cleanupStarted ? "cleanup_stop" : "unexpected_abort");
  return {
    errors: 0,
    errorKinds: [],
    abort: state === "abort" && !cleanupStarted,
    partialConsumption: state !== "natural",
    consumerTermination,
  };
}

/** Bound correlator summary: prompt + step, then the supplied derived signals. */
function summaryOfSignals(
  signals: readonly { eventType: string; count: number }[],
): CorrelationSummary {
  const correlator = createCorrelator();
  const prompt: CorrelationInput = {
    source: "prompt",
    admission: { sessionID: SESSION, messageID: "msg_prompt", delivery: "steer", created: 1 },
  };
  correlator.ingest(prompt);
  const step: CorrelationInput = {
    source: "event",
    event: {
      eventType: "session.step.started",
      eventID: null,
      created: 2,
      sessionID: SESSION,
      data: { sessionID: SESSION, assistantMessageID: MSG } as NormalizedEvent["data"],
    },
  };
  correlator.ingest(step);
  let at = 3;
  for (const signal of signals) {
    for (let i = 0; i < signal.count; i += 1) {
      correlator.ingest({
        source: "event",
        event: {
          eventType: signal.eventType,
          eventID: null,
          created: at++,
          sessionID: SESSION,
          data: { sessionID: SESSION } as NormalizedEvent["data"],
        },
      });
    }
  }
  const summary = correlator.snapshot().correlation;
  assert.ok(summary, "correlation summary must be present");
  return summary;
}

function withCorrelation(summary: CorrelationSummary): SnapshotInput {
  return measuredInput({
    diagnostics: {
      ...baseInput().diagnostics,
      correlation: summary,
    },
  });
}

/** Recursive raw-key permutation; never changes values or array order. */
function reorderKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderKeys);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).reverse()) {
      out[key] = reorderKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function adversarialFixture(): Record<string, unknown>[] {
  const file = new URL("./fixtures/events/adversarial.json", import.meta.url);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { events: Record<string, unknown>[] };
  return parsed.events;
}

function fingerprint(tokens: typeof TOKENS, cost: number): string {
  return [tokens.input, tokens.output, tokens.reasoning, tokens.cache.read, tokens.cache.write, cost].join("|");
}

function pinnedMessage(id: string, tokens: typeof TOKENS, completed: number): Record<string, unknown> {
  return {
    id,
    tokens,
    cost: 0,
    finish: "tool-calls",
    time: { completed },
    model: { providerID: "fake", id: "tool" },
  };
}

// ---------------------------------------------------------------------------
// 4C-B-01 … 4C-B-06 — durable replay, conflict, saturation, gaps, isolation
// ---------------------------------------------------------------------------

test("4C-B-01: identical durable replay of 2 steps and 3 calls is byte-identical with no state change [I]", async () => {
  const canonical = [
    rawDurable(1, "session.step.started", { sessionID: SESSION, assistantMessageID: "msg_1", agent: "build" }),
    rawDurable(2, "session.tool.input.started", { sessionID: SESSION, assistantMessageID: "msg_1", id: "call_1", name: "shell" }),
    rawDurable(3, "session.tool.called", { sessionID: SESSION, assistantMessageID: "msg_1", id: "call_1", executed: false }),
    rawDurable(4, "session.step.ended", { sessionID: SESSION, assistantMessageID: "msg_1", finish: "stop" }),
    rawDurable(5, "session.step.started", { sessionID: SESSION, assistantMessageID: "msg_2", agent: "build" }),
    rawDurable(6, "session.tool.input.started", { sessionID: SESSION, assistantMessageID: "msg_2", id: "call_2", name: "shell" }),
    rawDurable(7, "session.tool.called", { sessionID: SESSION, assistantMessageID: "msg_2", id: "call_2", executed: false }),
    rawDurable(8, "session.tool.input.started", { sessionID: SESSION, assistantMessageID: "msg_2", id: "call_3", name: "shell" }),
    rawDurable(9, "session.step.ended", { sessionID: SESSION, assistantMessageID: "msg_2", finish: "stop" }),
  ];
  // Same logical stream with exact duplicates interleaved.
  const duplicated = [
    canonical[0], canonical[0], canonical[1], canonical[2], canonical[2], canonical[3],
    canonical[4], canonical[5], canonical[6], canonical[6], canonical[7], canonical[8], canonical[8],
  ];

  const plain = createCollector(source(canonical));
  const replay = createCollector(source(duplicated));
  const plainEvents = await collect(plain);
  const replayEvents = await collect(replay);

  assert.deepEqual(replayEvents, plainEvents);
  assert.equal(plainEvents.length, 9);
  assert.equal(plainEvents.filter((event) => event.eventType === "session.step.started").length, 2);
  assert.equal(plainEvents.filter((event) => event.eventType.startsWith("session.tool.")).length, 5);

  const plainStats = plain.snapshot();
  const replayStats = replay.snapshot();
  assert.equal(plainStats.seenDurable, 9);
  assert.equal(replayStats.seenDurable, 9, "seenDurable stable under exact replay");
  assert.equal(plainStats.duplicateDurable, 0);
  assert.equal(replayStats.duplicateDurable, 4);
  assert.equal(replayStats.conflicts, 0);
  assert.deepEqual(plain.termination(), { state: "natural", partialConsumption: false });
  assert.deepEqual(replay.termination(), { state: "natural", partialConsumption: false });

  const first = buildAttributionSnapshot(measuredInput({ collectorStats: plainStats }));
  const second = buildAttributionSnapshot(measuredInput({ collectorStats: replayStats }));
  assertSnapshotV2(first);
  assertSnapshotV2(second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("4C-B-02: conflicting duplicate is first-wins in value [O] with one stable conflict signal [I]", async () => {
  const aggregateA = rawDurable(1, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "stop",
  });
  const aggregateB = rawDurable(1, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "error",
  });

  const forward = createCollector(source([aggregateA, aggregateB]));
  const reverse = createCollector(source([aggregateB, aggregateA]));
  const forwardEvents = await collect(forward);
  const reverseEvents = await collect(reverse);

  assert.deepEqual(forwardEvents.map((event) => event.eventType), ["session.step.ended", "collector.conflict"]);
  assert.deepEqual(reverseEvents.map((event) => event.eventType), ["session.step.ended", "collector.conflict"]);
  // [O] value: each order retains its own first fingerprint.
  assert.equal(forwardEvents[0].data.finish, "stop");
  assert.equal(reverseEvents[0].data.finish, "error");
  assert.notEqual(JSON.stringify(forwardEvents[0]), JSON.stringify(reverseEvents[0]));
  // [I] signal: exactly one conflict in each order, no silent second value.
  const forwardStats = forward.snapshot();
  const reverseStats = reverse.snapshot();
  assert.equal(forwardStats.seenDurable, 1);
  assert.equal(reverseStats.seenDurable, 1);
  assert.equal(forwardStats.conflicts, 1);
  assert.equal(reverseStats.conflicts, 1);
  assert.equal(forwardStats.duplicateDurable, 1);
  assert.equal(reverseStats.duplicateDurable, 1);

  // Direct tracker check of the same first-wins rule.
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durableEvent(1, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "stop",
  })), "emit");
  assert.equal(tracker.accept(durableEvent(1, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "error",
  })), "duplicate");
  assert.equal(tracker.snapshot().conflicts, 1);
});

test("4C-B-03: 1026 conflicts saturate at 1024; reason set is order-invariant [O] count / [I] reason", () => {
  const conflictsFirst = summaryOfSignals([
    { eventType: "collector.conflict", count: 1026 },
    { eventType: "collector.gap", count: 1026 },
  ]);
  const gapsFirst = summaryOfSignals([
    { eventType: "collector.gap", count: 1026 },
    { eventType: "collector.conflict", count: 1026 },
  ]);

  const entryA = conflictsFirst.sessions.find((session) => session.sessionID === SESSION)!;
  const entryB = gapsFirst.sessions.find((session) => session.sessionID === SESSION)!;
  assert.equal(entryA.conflictSignals, 1024);
  assert.equal(entryB.conflictSignals, 1024);
  assert.equal(entryA.saturated, true);
  assert.equal(entryB.saturated, true);
  assert.equal(conflictsFirst.gapSignals, 1024);
  assert.equal(gapsFirst.gapSignals, 1024);

  const first = buildAttributionSnapshot(withCorrelation(conflictsFirst));
  const second = buildAttributionSnapshot(withCorrelation(gapsFirst));
  assertSnapshotV2(first);
  assertSnapshotV2(second);
  assert.deepEqual(codes(first), codes(second));
  assert.deepEqual(codes(first), ["allocation_incomplete", "correlation_degraded"]);
  const degraded = first.finalityReasons.find((reason) => reason.code === "correlation_degraded")!;
  assert.equal(degraded.detail, "collector_conflict");
  assert.equal(first.diagnostics.correlation!.sessions[0].conflictSignals, 1024);
  assert.equal(first.diagnostics.correlation!.sessions[0].saturated, true);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("4C-B-04: [1,4] vs [4,1] differ only in gap/out-of-order split [O]; seenDurable and max seq agree", () => {
  const ordered = [durableEvent(1), durableEvent(4)];
  const reversed = [durableEvent(4), durableEvent(1)];
  const maxSeq = (events: readonly NormalizedEvent[]): number =>
    Math.max(...events.map((event) => event.durable!.seq));

  const forward = new DedupTracker();
  const backward = new DedupTracker();
  const forwardDecisions = ordered.map((event) => forward.accept(event));
  const backwardDecisions = reversed.map((event) => backward.accept(event));

  assert.deepEqual(forwardDecisions, ["emit", "gap"]);
  assert.deepEqual(backwardDecisions, ["emit", "out_of_order"]);
  const forwardStats = forward.snapshot();
  const backwardStats = backward.snapshot();
  assert.equal(forwardStats.seenDurable, backwardStats.seenDurable);
  assert.equal(maxSeq(ordered), maxSeq(reversed));
  assert.notDeepEqual(
    { gaps: forwardStats.gaps, outOfOrder: forwardStats.outOfOrder },
    { gaps: backwardStats.gaps, outOfOrder: backwardStats.outOfOrder },
  );
  assert.deepEqual(
    { gaps: forwardStats.gaps, outOfOrder: forwardStats.outOfOrder },
    { gaps: 2, outOfOrder: 0 },
  );
  assert.deepEqual(
    { gaps: backwardStats.gaps, outOfOrder: backwardStats.outOfOrder },
    { gaps: 0, outOfOrder: 1 },
  );
});

test("4C-B-05: a skipped position never backfills; out-of-order once, duplicate, then emit [O]", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durableEvent(4)), "emit");
  assert.equal(tracker.accept(durableEvent(3)), "out_of_order");
  assert.equal(tracker.accept(durableEvent(3)), "duplicate");
  assert.equal(tracker.accept(durableEvent(5)), "emit");
  const stats = tracker.snapshot();
  assert.equal(stats.outOfOrder, 1);
  assert.equal(stats.gaps, 0);
  assert.equal(stats.duplicateDurable, 1);
  assert.equal(stats.seenDurable, 3);
  // lastSeq is monotonic and now 5: seq 4 is a lower unseen-position replay.
  assert.equal(tracker.accept(durableEvent(4)), "duplicate", "seq 4 was already seen");
  assert.equal(tracker.accept(durableEvent(2)), "out_of_order", "lastSeq did not regress to 3");
  assert.equal(tracker.snapshot().outOfOrder, 2);
});

test("4C-B-06: identical sequence numbers in two aggregates are isolated [I]", () => {
  const build = (): { tracker: DedupTracker; stats: CollectorStats } => {
    const tracker = new DedupTracker();
    const event = (aggregateID: string, seq: number): NormalizedEvent => ({
      eventType: "session.step.ended",
      eventID: `evt_${aggregateID}_${seq}`,
      created: seq,
      durable: { aggregateID, seq, version: 1 },
      sessionID: aggregateID,
      data: { sessionID: aggregateID } as NormalizedEvent["data"],
    });
    assert.equal(tracker.accept(event("ses_a", 1)), "emit");
    assert.equal(tracker.accept(event("ses_b", 1)), "emit");
    assert.equal(tracker.accept(event("ses_a", 3)), "gap");
    assert.equal(tracker.accept(event("ses_b", 2)), "emit");
    // Per-aggregate lastSeq: A is at 3, B is at 2.
    assert.equal(tracker.accept(event("ses_a", 2)), "out_of_order");
    assert.equal(tracker.accept(event("ses_b", 3)), "emit");
    return { tracker, stats: tracker.snapshot() as CollectorStats };
  };
  const first = build();
  const second = build();
  assert.deepEqual(first.stats, second.stats);
  assert.equal(first.stats.seenDurable, 6);
  assert.equal(first.stats.gaps, 1);
  assert.equal(first.stats.outOfOrder, 1);
  assert.equal(first.stats.conflicts, 0);
  assert.equal(JSON.stringify(first.stats), JSON.stringify(second.stats));
});

// ---------------------------------------------------------------------------
// 4C-B-07 … 4C-B-10 — LRU, synthetic keys, projection, fail-closed durable
// ---------------------------------------------------------------------------

test("4C-B-07: cap-2 LRU victim is order-dependent [O]; survivors and bounds are stable", () => {
  const order = (ids: readonly string[], touch: string): { survivors: string[]; stats: ReturnType<DedupTracker["snapshot"]> } => {
    const tracker = new DedupTracker(2);
    for (const id of ids) assert.equal(tracker.accept(ephemeralEvent(id)), "emit");
    assert.equal(tracker.accept(ephemeralEvent(touch)), "duplicate"); // refresh recency
    const victim = ids.find((id) => id !== touch)!;
    const newcomer = "evt_new";
    assert.equal(tracker.accept(ephemeralEvent(newcomer)), "emit"); // fills the cap and evicts the LRU victim
    assert.equal(tracker.accept(ephemeralEvent(victim)), "emit", "victim re-emits");
    // Re-emitting the victim evicts the next-oldest entry; the two most
    // recently seen IDs are the survivors whose protection is asserted.
    const survivors = [newcomer, victim];
    for (const id of survivors) {
      assert.equal(tracker.accept(ephemeralEvent(id)), "duplicate", `${id} survived`);
    }
    return { survivors, stats: tracker.snapshot() };
  };

  const first = order(["evt_a", "evt_b"], "evt_a");
  const second = order(["evt_b", "evt_a"], "evt_b");
  assert.deepEqual(first.survivors, ["evt_new", "evt_b"]);
  assert.deepEqual(second.survivors, ["evt_new", "evt_a"]);
  // No eviction counter is exposed; size is bounded by construction.
  assert.equal(first.stats.seenEphemeral, 4);
  assert.equal(second.stats.seenEphemeral, 4);
  assert.equal(first.stats.duplicateEphemeral, 3);
  assert.equal(second.stats.duplicateEphemeral, 3);
  assert.ok(!Object.hasOwn(first.stats, "evictionCount"));
  assert.ok(!Object.hasOwn(first.stats, "evictions"));
});

test("4C-B-08: null/credential event IDs emit without a synthetic key and retain no credential [I]", async () => {
  const credential = "Bearer sk_live_secret_4CB08";
  const collector = createCollector(source([
    { ...rawEphemeral("null_id"), id: null },
    { ...rawEphemeral("null_id"), id: null },
    { ...rawEphemeral(credential), id: credential },
    { ...rawEphemeral(credential), id: credential },
  ]));
  const emitted = await collect(collector);
  const stats = collector.snapshot();

  assert.equal(emitted.length, 4);
  assert.deepEqual(emitted.map((event) => event.eventID), [null, null, null, null]);
  assert.equal(stats.seenEphemeral, 0);
  assert.equal(stats.duplicateEphemeral, 0);
  assert.equal(stats.emitted, 4);
  const serialized = JSON.stringify([emitted, stats]);
  assert.ok(!serialized.includes("sk_live"), "credential retained");

  const tracker = new DedupTracker();
  const unsafe: NormalizedEvent = { ...ephemeralEvent("x"), eventID: credential };
  const missing: NormalizedEvent = { ...ephemeralEvent("y"), eventID: null };
  for (const event of [unsafe, unsafe, missing, missing]) assert.equal(tracker.accept(event), "emit");
  assert.equal(tracker.snapshot().seenEphemeral, 0);
});

test("4C-B-09: allowlist projection is byte-identical under raw key-order permutations [I]", () => {
  const events = adversarialFixture();
  assert.ok(events.length >= 22);
  for (const raw of events) {
    const canonical = projectEvent(raw);
    assert.ok(canonical, `expected ${String(raw.type)} to project`);
    const permuted = projectEvent(reorderKeys(raw));
    assert.deepEqual(permuted, canonical);
    assert.equal(JSON.stringify(permuted), JSON.stringify(canonical));
    const serialized = JSON.stringify(permuted);
    assert.ok(!serialized.includes("SENTINEL"), "sentinel leaked");
    assert.ok(!serialized.includes("/SENTINEL"), "path leaked");
  }
});

test("4C-B-10: malformed durable identity fails closed exactly once [I]", async () => {
  const badSeq = { ...rawDurable(1, "session.idle"), durable: { aggregateID: SESSION, seq: "x", version: 1 } };
  const badVersion = { ...rawDurable(2, "session.idle"), durable: { aggregateID: SESSION, seq: 2, version: 0 } };
  const badAggregate = { ...rawDurable(3, "session.idle"), durable: { aggregateID: 42, seq: 3, version: 1 } };
  for (const raw of [badSeq, badVersion, badAggregate]) assert.equal(projectEvent(raw), null);

  const valid = rawDurable(4, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "stop",
  });
  const collector = createCollector(source([badSeq, badVersion, badAggregate, valid]));
  const emitted = await collect(collector);
  const stats = collector.snapshot();
  assert.deepEqual(emitted.map((event) => event.eventType), ["session.step.ended"]);
  assert.equal(stats.droppedMalformed, 3);
  assert.equal(stats.droppedUnknown, 0);
  assert.equal(stats.emitted, 1);
  assert.equal(stats.seenDurable, 1);
  assert.equal(stats.errors, 0);
});

// ---------------------------------------------------------------------------
// 4C-B-11 … 4C-B-15 — accounting, gap metadata, termination, restart, cap
// ---------------------------------------------------------------------------

test("4C-B-11: input = dropped + duplicate + primaryEmitted, and emitted equals array length [I]", async () => {
  const valid = rawDurable(1, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "stop",
  });
  const duplicate = { ...valid };
  const conflicting = rawDurable(1, "session.step.ended", {
    sessionID: SESSION, assistantMessageID: MSG, finish: "error",
  });
  const withGap = rawDurable(4, "session.tool.called", {
    sessionID: SESSION, assistantMessageID: MSG, id: "call_gap", executed: false,
  });
  const unknown = { id: "evt_unknown", created: 50, type: "unknown.kind", data: {} };
  const malformed = { id: "evt_malformed", created: "bad", type: "session.idle", data: { sessionID: SESSION } };

  const input = [valid, duplicate, conflicting, withGap, unknown, malformed];
  const collector = createCollector(source(input));
  const emitted = await collect(collector);
  const stats = collector.snapshot();
  const derived = emitted.filter((event) => event.eventType.startsWith("collector.")).length;
  const primaryEmitted = emitted.length - derived;

  assert.equal(derived, 2); // conflict + gap signals
  assert.equal(primaryEmitted, 2);
  assert.equal(stats.droppedUnknown + stats.droppedMalformed, 2);
  assert.equal(stats.duplicateDurable, 2);
  assert.equal(input.length, stats.droppedUnknown + stats.droppedMalformed + stats.duplicateDurable + primaryEmitted);
  assert.equal(stats.emitted, emitted.length);
  assert.equal(stats.emitted, 4);
  assert.deepEqual(collector.termination(), { state: "natural", partialConsumption: false });
});

test("4C-B-12: collector gap is metadata-only; conflict/out-of-order degrade [I] reason / [O] detail", () => {
  const gap = summaryOfSignals([{ eventType: "collector.gap", count: 3 }]);
  const conflict = summaryOfSignals([{ eventType: "collector.conflict", count: 2 }]);
  const outOfOrder = summaryOfSignals([{ eventType: "collector.out_of_order", count: 2 }]);

  assert.equal(gap.gapSignals, 3);
  assert.equal(gap.sessions.every((session) => !session.degraded && session.conflictSignals === 0), true);

  const gapSnapshot = buildAttributionSnapshot(withCorrelation(gap));
  const conflictSnapshot = buildAttributionSnapshot(withCorrelation(conflict));
  const oooSnapshot = buildAttributionSnapshot(withCorrelation(outOfOrder));
  for (const snapshot of [gapSnapshot, conflictSnapshot, oooSnapshot]) assertSnapshotV2(snapshot);

  assert.deepEqual(codes(gapSnapshot), []);
  assert.equal(gapSnapshot.status, "final");
  assert.equal(gapSnapshot.diagnostics.correlation!.gapSignals, 3);
  assert.deepEqual(codes(conflictSnapshot), ["correlation_degraded"]);
  assert.deepEqual(codes(oooSnapshot), ["correlation_degraded"]);
  assert.equal(conflictSnapshot.finalityReasons[0].detail, "collector_conflict");
  assert.equal(oooSnapshot.finalityReasons[0].detail, "collector_out_of_order");
  assert.notEqual(conflictSnapshot.finalityReasons[0].detail, oooSnapshot.finalityReasons[0].detail);
  assert.equal(conflictSnapshot.status, "incomplete");
  assert.equal(oooSnapshot.status, "incomplete");
});

test("4C-B-13: termination is a one-shot enum with one code and partial = state != natural [I]", async () => {
  const natural = createCollector(source([rawDurable(1, "session.idle")]));
  assert.deepEqual(natural.termination(), { state: "streaming", partialConsumption: true });
  await collect(natural);
  assert.deepEqual(natural.termination(), { state: "natural", partialConsumption: false });

  const aborted = createCollector(async function* () {
    yield rawDurable(1, "session.idle");
    await new Promise<void>(() => undefined); // settles only on abort
  });
  const consumer = (async () => { await collect(aborted); })();
  await Promise.resolve();
  aborted.stop();
  await consumer;
  assert.deepEqual(aborted.termination(), { state: "abort", partialConsumption: true });

  const thrown = createCollector(source([rawDurable(1, "session.idle")], new Error("4CB13_TEXT")));
  await collect(thrown);
  assert.deepEqual(thrown.termination(), { state: "error", partialConsumption: true });
  assert.equal(thrown.snapshot().errors, 1);

  const stopped = createCollector(source([rawDurable(1, "session.idle")]));
  stopped.stop();
  stopped.stop();
  await collect(stopped);
  assert.deepEqual(stopped.termination(), { state: "abort", partialConsumption: true });
  assert.equal(stopped.snapshot().emitted, 0);

  const streaming = createCollector(source([rawDurable(1, "session.idle")]));
  assert.deepEqual(streaming.termination(), { state: "streaming", partialConsumption: true });

  // Error after abort cannot overwrite the one-shot abort fact.
  const errorAfterAbort = createCollector(source([], new Error("4CB13_LATE")));
  errorAfterAbort.stop();
  await collect(errorAfterAbort);
  assert.deepEqual(errorAfterAbort.termination(), { state: "abort", partialConsumption: true });
  assert.equal(errorAfterAbort.snapshot().errors, 0);

  const variants = [
    { state: natural.termination(), cleanup: false },
    { state: aborted.termination(), cleanup: false },
    { state: aborted.termination(), cleanup: true },
    { state: thrown.termination(), cleanup: false },
    { state: streaming.termination(), cleanup: true },
  ];
  for (const variant of variants) {
    assert.equal(
      variant.state.partialConsumption,
      variant.state.state !== "natural",
    );
    const snapshot = buildAttributionSnapshot(measuredInput({
      diagnostics: {
        ...baseInput().diagnostics,
        collection: pluginCollectionDiagnostics(variant.state.state, variant.cleanup),
      },
    }));
    assertSnapshotV2(snapshot);
    const streamCodes = codes(snapshot).filter((code) =>
      ["consumer_error", "collection_error", "stream_abort"].includes(code));
    assert.ok(streamCodes.length <= 1, "one cause one code");
  }
});

test("4C-B-14: restart boundary resets seenDurable; cycle 1 state never leaks into cycle 2 [I]", async () => {
  const events = [
    rawDurable(1, "session.step.started", { sessionID: SESSION, assistantMessageID: MSG }),
    rawDurable(2, "session.step.ended", { sessionID: SESSION, assistantMessageID: MSG, finish: "stop" }),
  ];
  const factory = (): Collector => createCollector(source(events));

  const cycle1 = factory();
  const iterator = cycle1.events()[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.done, false);
  cycle1.stop();
  assert.equal((await iterator.next()).done, true);
  assert.equal(cycle1.snapshot().seenDurable, 1);

  const cycle2 = factory();
  const secondEvents = await collect(cycle2);
  assert.equal(cycle2.snapshot().seenDurable, 2);
  assert.equal(cycle2.snapshot().duplicateDurable, 0);
  assert.equal(secondEvents.length, 2);

  const fresh = createCollector(source(events));
  const freshEvents = await collect(fresh);
  assert.deepEqual(secondEvents, freshEvents);
  assert.equal(JSON.stringify(cycle2.snapshot()), JSON.stringify(fresh.snapshot()));
  const firstSnapshot = buildAttributionSnapshot(measuredInput({ collectorStats: cycle2.snapshot() }));
  const secondSnapshot = buildAttributionSnapshot(measuredInput({ collectorStats: fresh.snapshot() }));
  assert.equal(JSON.stringify(firstSnapshot), JSON.stringify(secondSnapshot));
});

test("4C-B-15: 100-entry cap holds; evicted early IDs re-emit and unique IDs are never silently dropped [O]/[I]", () => {
  const tracker = new DedupTracker(100);
  for (let i = 0; i < 100; i += 1) {
    assert.equal(tracker.accept(ephemeralEvent(`evt_${i}`)), "emit");
  }
  assert.equal(tracker.accept(ephemeralEvent("evt_1")), "duplicate", "replay refreshes recency");
  for (let i = 100; i < 250; i += 1) {
    assert.equal(tracker.accept(ephemeralEvent(`evt_${i}`)), "emit", `unique ${i} must not be dropped`);
  }
  assert.equal(tracker.accept(ephemeralEvent("evt_249")), "duplicate", "recent ID survived");
  assert.equal(tracker.accept(ephemeralEvent("evt_2")), "emit", "oldest FIFO victim re-emits");
  assert.equal(tracker.accept(ephemeralEvent("evt_249")), "duplicate", "most recent ID still survives");
  const stats = tracker.snapshot();
  assert.equal(stats.seenEphemeral, 251);
  assert.equal(stats.duplicateEphemeral, 3);
  assert.equal(stats.gaps, 0);
  assert.equal(stats.conflicts, 0);
  assert.ok(!Object.hasOwn(stats, "evictionCount"), "no eviction counter is invented");
});

// ---------------------------------------------------------------------------
// 4C-B-16 … 4C-B-18 — fallback bounds, identity, and F-01 (frozen RED)
// ---------------------------------------------------------------------------

test("4C-B-16: fallback bounds are 4096 FIFO keys and 256 sorted sessions; keys are collision-safe [I]", () => {
  const fifo = createFallbackAvailability();
  const key = (index: number): string => `msg_${String(index).padStart(5, "0")}`;
  for (let i = 0; i < MAX_SEEN_ASSISTANT; i += 1) fifo.markAccepted(SESSION, key(i));
  assert.equal(fifo.seenCount(), MAX_SEEN_ASSISTANT);
  assert.equal(fifo.hasSeen(SESSION, key(0)), true);
  fifo.markAccepted(SESSION, "msg_last");
  assert.equal(fifo.seenCount(), MAX_SEEN_ASSISTANT);
  assert.equal(fifo.hasSeen(SESSION, key(0)), false, "oldest key evicted FIFO");
  assert.equal(fifo.hasSeen(SESSION, key(1)), true);
  assert.equal(fifo.hasSeen(SESSION, "msg_last"), true);

  const sessions = createFallbackAvailability();
  for (let i = 0; i < 300; i += 1) {
    sessions.markAccepted(`ses_${String(i).padStart(3, "0")}`, `msg_${i}`);
  }
  const snapshot = sessions.snapshot();
  assert.equal(snapshot.availableSessions.length, MAX_SESSIONS);
  assert.deepEqual(snapshot.availableSessions, [...snapshot.availableSessions].sort());
  assert.equal(snapshot.availableSessions.includes("ses_000"), false);
  assert.equal(snapshot.availableSessions.includes("ses_299"), true);
  assert.equal(snapshot.truncated, true);

  const firstTuple = fallbackKey("a:b", "c");
  const secondTuple = fallbackKey("a", "b:c");
  assert.notEqual(firstTuple, secondTuple);
  assert.equal(fallbackKey("a:b", "c"), firstTuple);
  assert.ok(firstTuple.length < 64 && secondTuple.length < 64);
  const collision = createFallbackAvailability();
  collision.markAccepted("a:b", "c");
  assert.equal(collision.hasSeen("a:b", "c"), true);
  assert.equal(collision.hasSeen("a", "b:c"), false);
});

test("4C-B-17: fallback identity never burns a pre-final key and never infers an identity [I]", () => {
  const inProgress = projectAssistantMessage(pinnedMessage("msg_wip", TOKENS, NaN), SESSION);
  // `NaN` time is unsafe and fails closed; use an empty time object for in-progress.
  assert.equal(inProgress, null);
  const wip = projectAssistantMessage({
    id: "msg_wip", tokens: TOKENS, cost: 0, finish: "tool-calls", time: {},
  }, SESSION);
  assert.ok(wip);
  assert.equal(wip!.timeCompleted, undefined);

  const availability = createFallbackAvailability();
  availability.markAttempt(SESSION);
  assert.equal(availability.hasSeen(SESSION, "msg_wip"), false);
  assert.deepEqual(availability.snapshot().unavailableSessions, []);

  const finalized = projectAssistantMessage(pinnedMessage("msg_wip", TOKENS, 1234), SESSION);
  assert.ok(finalized);
  assert.equal(finalized!.timeCompleted, 1234);
  availability.markAccepted(finalized!.sessionID, finalized!.assistantMessageID);
  assert.equal(availability.hasSeen(SESSION, "msg_wip"), true);
  assert.deepEqual(availability.snapshot().availableSessions, [SESSION]);

  // Conflicting / unsafe identities fail closed; no inferred identity from an ID alone.
  assert.equal(projectAssistantMessage({
    ...pinnedMessage("msg_conflict", TOKENS, 1234), sessionID: "ses_other",
  }, SESSION), null);
  assert.equal(projectAssistantMessage({
    ...pinnedMessage("msg_unsafe", TOKENS, 1234), id: "bad id\n",
  }, SESSION), null);
  assert.equal(projectAssistantMessage(pinnedMessage("msg_orphan", TOKENS, 1234)), null);
  assert.equal(availability.hasSeen(SESSION, "msg_conflict"), false);
  assert.equal(availability.hasSeen(SESSION, "msg_orphan"), false);
});

test("4C-B-18: F-01 — same assistant ID with a different fingerprint after acceptance forces assistant_fallback_unavailable and non-final [I]", () => {
  // Plugin-shaped (Main-owned plugin is not edited): inspectAssistantMessages()
  // plus the cleanup available-session gate, replayed with pure helpers.
  const availability = createFallbackAvailability();
  availability.markAttempt(SESSION);

  const messageF1 = projectAssistantMessage(pinnedMessage(MSG, TOKENS, 1000), SESSION);
  assert.ok(messageF1);
  assert.equal(messageF1!.timeCompleted, 1000);
  const firstFingerprint = fingerprint(TOKENS, 0);
  // Ledger accepted the finalized projection; only now mark accepted.
  availability.markAccepted(messageF1!.sessionID, messageF1!.assistantMessageID);

  const messageF2 = projectAssistantMessage(pinnedMessage(MSG, TOKENS_OTHER, 1001), SESSION);
  assert.ok(messageF2);
  assert.equal(messageF2!.assistantMessageID, messageF1!.assistantMessageID);
  const secondFingerprint = fingerprint(TOKENS_OTHER, 0);
  assert.notEqual(firstFingerprint, secondFingerprint);

  // Ambiguous duplicate identity: the frozen expectation is that S becomes
  // unavailable; no fingerprint winner is invented.
  if (firstFingerprint !== secondFingerprint) availability.markAmbiguous(SESSION);

  // Cleanup gate: a retained call at S with a rank-1 step covering it.
  const calls = [{ sessionID: SESSION, assistantMessageID: MSG }];
  const rank1Keys = [{ sessionID: SESSION, assistantMessageID: MSG }];
  if (needsFallback(SESSION, calls, rank1Keys)
    && !availability.snapshot().availableSessions.includes(SESSION)) {
    availability.markUnavailable(SESSION);
  }

  const snapshot = buildAttributionSnapshot(measuredInput({
    diagnostics: {
      ...baseInput().diagnostics,
      assistantFallback: availability.snapshot(),
    },
    terminalEvidenceSessions: [SESSION],
  }));
  assertSnapshotV2(snapshot);

  // FROZEN P0 RED expectation (contract §5.3 tension recorded above).
  assert.deepEqual(
    availability.snapshot().unavailableSessions,
    [SESSION],
    "F-01: ambiguous duplicate must mark the session unavailable",
  );
  assert.ok(
    codes(snapshot).includes("assistant_fallback_unavailable"),
    "F-01: ambiguous fallback must emit assistant_fallback_unavailable",
  );
  assert.notEqual(snapshot.status, "final", "F-01: no false final");
  // No fabricated usage: the retained measured step is unchanged.
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 10);
});

// ---------------------------------------------------------------------------
// 4C-B-19 … 4C-B-24 — shuffled snapshots, timestamps, restart, deferred, full
// ---------------------------------------------------------------------------

function richInput(): SnapshotInput {
  const call = (callID: string, messageID: string, stepKey: string, allocated: number): ToolAttributionRecord => ({
    callID,
    sessionID: SESSION,
    assistantMessageID: messageID,
    stepKey,
    promptKey: `prompt_${callID}`,
    promptConfidence: "high",
    promptBasis: "singleton_active_in_turn",
    toolName: "shell",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: {
      identityKey: `native:${callID}`,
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
    allocation: {
      classification: "estimated",
      row: {
        callID, allocated, eligible: true, weight: allocated,
        allocationClass: "estimated" as const,
      },
      reason: undefined,
    },
    corrections: 0,
  });
  const step = (messageID: string, stepKey: string, output: number) => ({
    stepKey,
    sessionID: SESSION,
    assistantMessageID: messageID,
    output,
    tokens: { input: 1, output, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: 0.001,
    rank: 1 as const,
  });
  const allocation = (stepKey: string, output: number, allocated: number) => ({
    stepKey,
    output,
    rows: [{
      callID: stepKey === "ses_b:msg_a" ? "call_a" : "call_c",
      allocated,
      eligible: true,
      weight: allocated,
      allocationClass: "estimated" as const,
    }],
    allocated,
    unallocated: output - allocated,
    status: "final" as const,
    method: "output_weight_largest_remainder_v1" as const,
    reasons: [],
  });

  const base = baseInput();
  return baseInput({
    steps: [step("msg_a", "ses_b:msg_a", 10), step("msg_b", "ses_b:msg_b", 20)],
    calls: [call("call_a", "msg_a", "ses_b:msg_a", 6), call("call_b", "msg_b", "ses_b:msg_b", 8), call("call_c", "msg_b", "ses_b:msg_b", 12)],
    allocationResults: [allocation("ses_b:msg_a", 10, 6), allocation("ses_b:msg_b", 20, 12)],
    collectorStats: {
      ...EMPTY_STATS,
      emitted: 8, seenDurable: 5, duplicateDurable: 2,
      droppedUnknown: 1, droppedMalformed: 1, conflicts: 1,
    },
    terminalEvidenceSessions: [SESSION],
    evictionRecords: [{ sessionID: "ses_other", basis: "tool:capacity" }],
    diagnostics: {
      ...base.diagnostics,
      collection: {
        errors: 1, errorKinds: ["TypeError", "RangeError"], abort: false,
        consumerTermination: "natural", partialConsumption: false,
      },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 1, malformedEvents: 1, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: {
          indeterminate: 1, consistent_diagnostic: 0, negative_residual: 0,
          missing_snapshot: 0, invalid_inputs: 0,
        },
        negativeResidualSessions: ["ses_z", "ses_a"],
        indeterminateSessions: ["ses_y", "ses_b"],
      },
      cleanup: { completed: true, failedStages: ["stage_b", "stage_a"] },
      assistantFallback: {
        attempted: true, availableSessions: ["ses_z", "ses_a"],
        unavailableSessions: ["ses_y", "ses_b"],
      },
    },
  });
}

test("4C-B-19: collector-stage shuffled calls, signals and diagnostics produce a byte-identical snapshot [I]", () => {
  const canonical = richInput();
  const shuffled = richInput();
  shuffled.steps = [...canonical.steps].reverse();
  shuffled.calls = [canonical.calls[2]!, canonical.calls[0]!, canonical.calls[1]!];
  shuffled.allocationResults = [...canonical.allocationResults].reverse();
  shuffled.evictionRecords = [...canonical.evictionRecords].reverse();
  shuffled.terminalEvidenceSessions = [...canonical.terminalEvidenceSessions];
  shuffled.diagnostics = {
    ...canonical.diagnostics,
    collection: { ...canonical.diagnostics.collection, errorKinds: [...canonical.diagnostics.collection.errorKinds].reverse() },
    reconciliation: {
      ...canonical.diagnostics.reconciliation,
      negativeResidualSessions: [...canonical.diagnostics.reconciliation.negativeResidualSessions].reverse(),
      indeterminateSessions: [...canonical.diagnostics.reconciliation.indeterminateSessions].reverse(),
    },
    cleanup: { ...canonical.diagnostics.cleanup, failedStages: [...canonical.diagnostics.cleanup.failedStages].reverse() },
    assistantFallback: {
      ...canonical.diagnostics.assistantFallback,
      availableSessions: [...canonical.diagnostics.assistantFallback.availableSessions].reverse(),
      unavailableSessions: [...canonical.diagnostics.assistantFallback.unavailableSessions].reverse(),
    },
  };

  const first = buildAttributionSnapshot(canonical);
  const second = buildAttributionSnapshot(shuffled);
  assertSnapshotV2(first);
  assertSnapshotV2(second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(
    first.finalityReasons.map((reason) => reason.code),
    [...first.finalityReasons.map((reason) => reason.code)].sort(),
  );
  for (const step of first.measuredSteps) {
    assert.equal(step.conservation.allocated + step.conservation.unallocated, step.measuredOutput);
  }
});

test("4C-B-20: timestamp variants normalize away; snapshot has no clock authority [A]/[I]", async () => {
  const logical = [
    rawDurable(1, "session.step.started", { sessionID: SESSION, assistantMessageID: MSG }),
    rawDurable(2, "session.retry.scheduled", {
      sessionID: SESSION, assistantMessageID: MSG, attempt: 2, at: 200,
      error: { type: "provider_error" },
    }),
  ];
  const shifted = logical.map((raw) => ({
    ...raw,
    created: (raw.created as number) + 9_000_000,
    data: { ...(raw.data as Record<string, unknown>), ...(Object.hasOwn(raw.data as object, "at") ? { at: 9_000_200 } : {}) },
  }));

  const firstCollector = createCollector(source(logical));
  const secondCollector = createCollector(source(shifted));
  const firstEvents = await collect(firstCollector);
  const secondEvents = await collect(secondCollector);

  const stripTime = (event: NormalizedEvent): Record<string, unknown> => {
    const { created: _created, ...withoutCreated } = event;
    const data = { ...(withoutCreated.data as Record<string, unknown>) };
    delete data.at;
    return { ...withoutCreated, data };
  };
  assert.deepEqual(firstEvents.map(stripTime), secondEvents.map(stripTime));
  assert.notEqual(firstEvents[0].created, secondEvents[0].created);

  const first = buildAttributionSnapshot(measuredInput({ collectorStats: firstCollector.snapshot() }));
  const second = buildAttributionSnapshot(measuredInput({ collectorStats: secondCollector.snapshot() }));
  assertSnapshotV2(first);
  assertSnapshotV2(second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  const serialized = JSON.stringify(first);
  for (const field of ['"created"', '"at"', '"refreshedAt"']) {
    assert.ok(!serialized.includes(field), `timestamp field ${field} leaked into snapshot`);
  }
});

test("4C-B-21: restart isolation leaves no retained keys across two cycles of the same session [I]", async () => {
  const events = [
    { ...rawEphemeral("evt_shared"), durable: undefined },
    rawDurable(1, "session.step.started", { sessionID: SESSION, assistantMessageID: MSG }),
  ];
  const cycle1 = createCollector(source([events[0]]));
  const first = await collect(cycle1);
  assert.equal(first.length, 1);

  const cycle2 = createCollector(source(events));
  const second = await collect(cycle2);
  assert.equal(second.length, 2);
  assert.equal(cycle2.snapshot().seenEphemeral, 1);
  assert.equal(cycle2.snapshot().duplicateEphemeral, 0);
  assert.equal(cycle2.snapshot().seenDurable, 1);
  assert.equal(cycle1.snapshot().seenEphemeral, 1);
  // No key intersection: the ephemeral ID from cycle 1 is emitted again.
  assert.equal(second[0].eventType, first[0].eventType);
  assert.equal(second[0].eventID, first[0].eventID);

  const tracker1 = new DedupTracker();
  tracker1.accept(ephemeralEvent("evt_shared"));
  const tracker2 = new DedupTracker();
  assert.equal(tracker2.accept(ephemeralEvent("evt_shared")), "emit");
  assert.equal(tracker2.snapshot().seenEphemeral, 1);
  assert.equal(JSON.stringify(buildAttributionSnapshot(measuredInput())), JSON.stringify(buildAttributionSnapshot(measuredInput())));
});

test("4C-B-22: F4C-06 deferred — same ephemeral event ID in two sessions is suppressed; no token cross-flow [O]/deferred", async () => {
  const first = {
    id: "evt_shared_id",
    created: 1,
    type: "session.usage.updated",
    data: { sessionID: "ses_parent", tokens: TOKENS, cost: 0 },
  };
  const second = {
    id: "evt_shared_id",
    created: 2,
    type: "session.usage.updated",
    data: { sessionID: "ses_child", tokens: TOKENS_OTHER, cost: 0 },
  };
  const collector = createCollector(source([first, second]));
  const emitted = await collect(collector);
  assert.equal(emitted.length, 1, "second session's event is suppressed by the shared ephemeral ID");
  assert.equal(emitted[0].sessionID, "ses_parent");
  assert.equal(emitted[0].data.tokens!.output, TOKENS.output, "no child tokens cross into parent");
  const stats = collector.snapshot();
  assert.equal(stats.seenEphemeral, 1);
  assert.equal(stats.duplicateEphemeral, 1);
  assert.equal(stats.emitted, 1);

  // Document the deferred nature: the tracker keys by event ID alone, not by
  // session. No invariant or cap beyond the observed behavior is asserted.
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(ephemeralEvent("evt_shared_id")), "emit");
  assert.equal(tracker.accept({
    ...ephemeralEvent("evt_shared_id"),
    sessionID: "ses_child",
  }), "duplicate");
  assert.equal(tracker.snapshot().seenEphemeral, 1);
});

test("4C-B-23: F4C-07 deferred — 10k unique durable events grow state to 10k with no silent drop [O]/deferred", () => {
  const tracker = new DedupTracker();
  for (let seq = 1; seq <= 10_000; seq += 1) {
    const event = durableEvent(seq, "session.step.ended", { sessionID: SESSION, assistantMessageID: `msg_${seq}` });
    assert.equal(tracker.accept(event), "emit", `seq ${seq} must not be silently dropped`);
  }
  const stats = tracker.snapshot();
  assert.equal(stats.seenDurable, 10_000);
  assert.equal(stats.duplicateDurable, 0);
  assert.equal(stats.gaps, 0);
  assert.equal(stats.outOfOrder, 0);
  assert.equal(stats.conflicts, 0);
  // Deferred unbounded durable state: no ceiling is asserted and no cap is
  // invented. The only documented fact is that all 10k IDs were retained.
  assert.equal(tracker.snapshot().seenDurable, stats.seenDurable);
});

test("4C-B-24: full collect→snapshot replay is byte-identical across shuffles and duplicates, final, conserved [I]", async () => {
  const canonical = [
    rawDurable(1, "session.step.started", { sessionID: SESSION, assistantMessageID: "msg_a", agent: "build" }),
    rawDurable(2, "session.tool.input.started", { sessionID: SESSION, assistantMessageID: "msg_a", id: "call_a", name: "shell" }),
    rawDurable(3, "session.tool.called", { sessionID: SESSION, assistantMessageID: "msg_a", id: "call_a", executed: false }),
    rawDurable(4, "session.step.ended", { sessionID: SESSION, assistantMessageID: "msg_a", finish: "stop" }),
  ];
  const duplicatesInjected = [
    canonical[0], canonical[1], canonical[1], canonical[2], canonical[3], canonical[3],
  ];
  const reversed = [...canonical].reverse();
  const interleaved = [canonical[0], canonical[2], canonical[1], canonical[3]];

  const snapshots: ToolAttributionSnapshot[] = [];
  for (const stream of [canonical, duplicatesInjected, reversed, interleaved]) {
    const collector = createCollector(source(stream));
    const emitted = await collect(collector);
    const primary = emitted.filter((event) => !event.eventType.startsWith("collector."));
    assert.equal(primary.length, 4, "the same four authoritative events are replayed");
    assert.deepEqual(primary.map((event) => event.eventType).sort(), canonical.map((event) => event.type).sort());
    // Built with fixed property insertion order from the normalized event set;
    // derived gap/out-of-order signals are metadata-only (4C-B-12) and never
    // enter the snapshot, so [O] delivery-order divergence cannot leak in.
    snapshots.push(buildAttributionSnapshot(measuredInput({ collectorStats: collector.snapshot() })));
  }

  for (const snapshot of snapshots) {
    assertSnapshotV2(snapshot);
    assert.equal(snapshot.status, "final");
    assert.deepEqual(snapshot.finalityReasons, []);
    for (const step of snapshot.measuredSteps) {
      assert.equal(step.conservation.equalsOutput, true);
      assert.equal(step.conservation.allocated + step.conservation.unallocated, step.measuredOutput);
    }
    assert.equal(JSON.stringify(snapshot), JSON.stringify(snapshots[0]));
  }
});
