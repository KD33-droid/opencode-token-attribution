/**
 * F4C-02 — malformed authoritative step visibility (Phase 4C-1).
 *
 * Content-free, deterministic producer tests. No runtime script, network,
 * dependency or global config is involved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { DurableRef, NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import { createLedger, type LedgerRecord, type Tokens } from "../src/ledger/index.ts";

function tokens(input = 100, output = 20, reasoning = 0, read = 5, write = 2): Tokens {
  return { input, output, reasoning, cache: { read, write } };
}

function durable(seq: number, aggregateID = "ses_1"): DurableRef {
  return { aggregateID, seq, version: 1 };
}

function ev(
  eventType: string,
  data: Record<string, unknown>,
  created: number,
  ref: DurableRef,
  sessionID: string,
): NormalizedEvent {
  const payload = { sessionID, ...data } as unknown as SafeEventData;
  return { eventType, eventID: null, created, durable: ref, sessionID, data: payload };
}

/** Usage is intentionally optional: absence is the malformed condition. */
function stepEnded(
  assistantMessageID: string,
  usage: { tokens?: unknown; costUSD?: unknown } | undefined,
  seq: number,
  created: number,
  sessionID = "ses_1",
  extra: Record<string, unknown> = {},
): NormalizedEvent {
  const data: Record<string, unknown> = {
    assistantMessageID,
    finish: "stop",
    ...(usage?.tokens === undefined ? {} : { tokens: usage.tokens }),
    ...(usage?.costUSD === undefined ? {} : { costUSD: usage.costUSD }),
    ...extra,
  };
  return ev("session.step.ended", data, created, durable(seq, sessionID), sessionID);
}

function correctionOf(records: LedgerRecord[]): LedgerRecord | undefined {
  return records.find((record) => record.kind === "correction");
}

function stepOf(records: LedgerRecord[]): LedgerRecord | undefined {
  return records.find((record) => record.kind === "step");
}

test("F4C-02-01: first malformed step.ended is one content-free unavailable step", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2000));
  const steps = records.filter((record) => record.kind === "step");
  assert.equal(steps.length, 1);
  assert.equal(steps[0].label, "unavailable");
  assert.equal(steps[0].tokens, undefined);
  assert.equal(steps[0].costUSD, undefined);
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 0);
  assert.equal(ledger.snapshot().conflicts, 0);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.deepEqual(views[0], {
    stepKey: "ses_1:msg_1",
    sessionID: "ses_1",
    assistantMessageID: "msg_1",
    rank: 1,
    reason: "malformed_or_missing_tokens",
    conflictCount: 0,
    candidates: [],
    basis: "malformed_authoritative_usage",
    source: { kind: "event", eventType: "session.step.ended" },
  });
  assert.equal(ledger.unavailableStepTotal(), 1);

  // A structurally invalid tokens object is malformed too, never a zero value.
  const malformedShape = createLedger();
  malformedShape.ingestEvent(stepEnded("msg_1", {
    tokens: { input: "not-a-number", output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: 0.001,
  }, 2, 2000));
  assert.equal(malformedShape.listMeasuredSteps().length, 0);
  assert.equal(malformedShape.listUnavailableSteps()[0].reason, "malformed_or_missing_tokens");

  // Rank-0 identity-only placeholders are never surfaced as unavailable steps.
  const openOnly = createLedger();
  openOnly.ingestEvent(ev(
    "session.step.started",
    { assistantMessageID: "msg_open", agent: "build" },
    1000,
    durable(1),
    "ses_1",
  ));
  assert.equal(openOnly.listUnavailableSteps().length, 0);
});

test("F4C-02-02: valid tokens with absent cost is visible as malformed_or_missing_cost", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens() }, 2, 2000));
  const step = stepOf(records);
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);
  assert.equal(step?.reason, "malformed_or_missing_cost");
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 0);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "malformed_authoritative_usage");
  assert.equal(views[0].reason, "malformed_or_missing_cost");
  assert.equal(views[0].conflictCount, 0);
  assert.deepEqual(views[0].source, { kind: "event", eventType: "session.step.ended" });
});

test("F4C-02-03: C6 higher-seq malformed supersedes to an unavailable view", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(100, 100), costUSD: 0.001 }, 2, 2000));
  const records = ledger.ingestEvent(stepEnded("msg_1", undefined, 3, 2100));

  assert.equal(correctionOf(records)?.status, "higher_seq_supersede");
  assert.equal(correctionOf(records)?.reason, "higher_seq_usage_absent");
  const step = stepOf(records);
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 0);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "malformed_authoritative_usage");
  assert.equal(views[0].reason, "higher_seq_usage_absent");
  assert.deepEqual(views[0].source, { kind: "event", eventType: "session.step.ended" });
  assert.equal(ledger.unavailableStepTotal(), 1);
});

test("F4C-02-04: C2 well-formed higher seq re-admits a malformed step", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2000));
  assert.equal(ledger.listUnavailableSteps().length, 1);

  const records = ledger.ingestEvent(stepEnded(
    "msg_1",
    { tokens: tokens(100, 99), costUSD: 0.002 },
    3,
    2100,
  ));
  assert.equal(correctionOf(records)?.status, "higher_seq_supersede");
  assert.equal(stepOf(records)?.label, "measured");
  assert.deepEqual(stepOf(records)?.tokens, tokens(100, 99));
  assert.equal(stepOf(records)?.costUSD, 0.002);

  const measured = ledger.listMeasuredSteps();
  assert.equal(measured.length, 1);
  assert.equal(measured[0].output, 99);
  assert.equal(measured[0].costUSD, 0.002);
  assert.equal(ledger.listUnavailableSteps().length, 0);
  assert.equal(ledger.unavailableStepTotal(), 0);
  assert.equal(ledger.snapshot().conflicts, 0);
});

test("F4C-02-05: identical malformed replay is a C1 no-op, never a conflict", () => {
  const ledger = createLedger();
  assert.equal(ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2000)).length, 1);

  const replay = ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2100));
  assert.deepEqual(replay, []);
  assert.equal(ledger.snapshot().conflicts, 0);
  assert.equal(ledger.listConflictedSteps().length, 0);
  assert.equal(ledger.listUnavailableSteps().length, 1);
  assert.equal(ledger.unavailableStepTotal(), 1);

  // Higher-seq malformed replay with equal reason codes is still a no-op, but
  // it advances the durable authority; a lower-seq well-formed event is stale.
  assert.deepEqual(ledger.ingestEvent(stepEnded("msg_1", undefined, 4, 2200)), []);
  assert.equal(ledger.snapshot().conflicts, 0);
  const stale = ledger.ingestEvent(stepEnded(
    "msg_1",
    { tokens: tokens(), costUSD: 0.001 },
    3,
    2300,
  ));
  assert.equal(correctionOf(stale)?.status, "lower_seq_stale_ignored");
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listUnavailableSteps().length, 1);

  // Different malformed reason codes at equal seq do conflict.
  const differing = createLedger();
  differing.ingestEvent(stepEnded("msg_1", { tokens: tokens() }, 2, 2000));
  const conflict = differing.ingestEvent(stepEnded("msg_1", undefined, 2, 2100));
  assert.equal(correctionOf(conflict)?.status, "conflict");
  assert.equal(differing.listUnavailableSteps()[0].basis, "conflict");
});

test("F4C-02-06: equal-seq conflicting fingerprints keep conflict basis and 16 candidates", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(100, 100), costUSD: 0.001 }, 3, 2000));
  for (let i = 0; i < 100; i += 1) {
    ledger.ingestEvent(stepEnded(
      "msg_1",
      { tokens: tokens(100, 100 - i), costUSD: 0.002 + i / 1000 },
      3,
      2100 + i,
    ));
  }

  const conflicted = ledger.listConflictedSteps();
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].conflictCount, 16);
  assert.equal(conflicted[0].candidates.length, 16);
  assert.equal(conflicted[0].candidates.every((candidate) => candidate.authority === "equal_seq"), true);
  assert.equal(conflicted[0].candidates[0].aggregateID, "ses_1");

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "conflict");
  assert.equal(views[0].reason, "conflicted_usage_unresolved");
  assert.equal(views[0].conflictCount, 16);
  assert.equal(views[0].candidates.length, 16);
  assert.deepEqual(views[0].source, { kind: "derived" });
  assert.equal(ledger.listMeasuredSteps().length, 0);
});

test("F4C-02-07: visibility caps are deterministic (16/session, 64 total) with true total", () => {
  const ledger = createLedger();
  const counts: Array<[string, number]> = [
    ["ses_a", 20], ["ses_b", 10], ["ses_c", 40], ["ses_d", 30], ["ses_e", 30],
  ];
  for (const [sessionID, count] of counts) {
    for (let i = 0; i < count; i += 1) {
      const messageID = `msg_${String(i).padStart(2, "0")}`;
      ledger.ingestEvent(stepEnded(messageID, undefined, i + 1, 1000 + i, sessionID));
    }
  }

  assert.equal(ledger.unavailableStepTotal(), 130);
  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 64);
  const perSession = new Map<string, number>();
  for (const view of views) perSession.set(view.sessionID, (perSession.get(view.sessionID) ?? 0) + 1);
  assert.equal(perSession.get("ses_a"), 16);
  assert.equal(perSession.get("ses_b"), 10);
  assert.equal(perSession.get("ses_c"), 16);
  assert.equal(perSession.get("ses_d"), 16);
  assert.equal(perSession.get("ses_e"), 6);
  assert.equal(views[0].sessionID, "ses_a");
  assert.equal(views[0].stepKey, "ses_a:msg_00");
  assert.equal(views[15].stepKey, "ses_a:msg_15");
  assert.equal(views[16].sessionID, "ses_b");
  assert.equal(views[63].sessionID, "ses_e");
  assert.deepEqual(ledger.listUnavailableSteps(), views);
});

test("F4C-02-08: malformed plus conflict on one step resolves to conflict basis", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2000));
  const records = ledger.ingestEvent(stepEnded(
    "msg_1",
    { tokens: tokens(100, 100), costUSD: 0.001 },
    2,
    2100,
  ));
  assert.equal(correctionOf(records)?.status, "conflict");
  const step = stepOf(records);
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);

  const views = ledger.listUnavailableSteps();
  assert.equal(views.length, 1);
  assert.equal(views[0].basis, "conflict");
  assert.equal(views[0].reason, "conflicted_usage_unresolved");
  assert.equal(views[0].conflictCount, 2);
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.reconcile("ses_1").P.value, null);
});

test("F4C-02-09: malformed views and step markers carry no content or value fields", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(stepEnded("msg_1", undefined, 2, 2000, "ses_1", {
    text: "SENTINEL_TOKEN_TEXT",
    prompt: "SENTINEL_PROMPT",
    arguments: "SENTINEL_ARGUMENTS",
    path: "/SENTINEL_FILE_PATH",
    apiKey: "SENTINEL_CREDENTIAL",
    error: { message: "SENTINEL_ERROR_MESSAGE" },
  }));
  const views = ledger.listUnavailableSteps();
  const serialized = JSON.stringify({ views, records });

  for (const sentinel of [
    "SENTINEL_TOKEN_TEXT", "SENTINEL_PROMPT", "SENTINEL_ARGUMENTS",
    "SENTINEL_FILE_PATH", "SENTINEL_CREDENTIAL", "SENTINEL_ERROR_MESSAGE",
  ]) {
    assert.equal(serialized.includes(sentinel), false, `leaked ${sentinel}`);
  }
  assert.equal(serialized.includes("/home/"), false);
  assert.equal(/"(tokens|costUSD|input|output|prompt|arguments)"\s*:/.test(serialized), false);

  const forbiddenKeys = new Set([
    "tokens", "costUSD", "input", "output", "prompt", "arguments", "result",
    "text", "path", "apiKey", "error", "message", "native", "files", "uri", "command",
  ]);
  function checkKeys(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) checkKeys(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      assert.equal(forbiddenKeys.has(key), false, `unexpected key ${key}`);
      checkKeys(child);
    }
  }
  checkKeys(views);
  checkKeys(records.filter((record) => record.kind === "step"));
});

test("F4C-02-10: Phase 4B measured/conflicted view semantics remain unchanged", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(), costUSD: 0.001 }, 2, 2000));
  assert.deepEqual(ledger.ingestEvent(stepEnded(
    "msg_1",
    { tokens: tokens(), costUSD: 0.001 },
    2,
    2100,
  )), []);
  assert.equal(ledger.listMeasuredSteps().length, 1);
  assert.equal(ledger.listConflictedSteps().length, 0);
  assert.equal(ledger.listUnavailableSteps().length, 0);

  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(100, 99), costUSD: 0.002 }, 2, 2200));
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 1);
  assert.equal(ledger.listUnavailableSteps().length, 1);
  assert.equal(ledger.listUnavailableSteps()[0].basis, "conflict");

  ledger.ingestEvent(stepEnded("msg_1", { tokens: tokens(100, 42), costUSD: 0.003 }, 3, 2300));
  assert.equal(ledger.listMeasuredSteps()[0].output, 42);
  assert.equal(ledger.listConflictedSteps().length, 0);
  assert.equal(ledger.listUnavailableSteps().length, 0);
});
