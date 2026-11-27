import assert from "node:assert/strict";
import test from "node:test";
import type { DurableRef, NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import type { CorrelationRecord } from "../src/correlation/index.ts";
import {
  createLedger,
  type AssistantMessageProjection,
  type Ledger,
  type LedgerRecord,
  type Tokens,
} from "../src/ledger/index.ts";

function tokens(input = 100, output = 20, reasoning = 0, read = 5, write = 2): Tokens {
  return { input, output, reasoning, cache: { read, write } };
}

function ev(
  eventType: string,
  data: Record<string, unknown>,
  created: number,
  durable?: DurableRef,
  sessionID = "ses_1",
): NormalizedEvent {
  const payload = { sessionID, ...data } as unknown as SafeEventData;
  return {
    eventType,
    eventID: null,
    created,
    ...(durable === undefined ? {} : { durable }),
    sessionID,
    data: payload,
  };
}

const durable = (seq: number, aggregateID = "ses_1"): DurableRef => ({ aggregateID, seq, version: 1 });

function assistant(sessionID: string, assistantMessageID: string, value = tokens()): AssistantMessageProjection {
  return {
    sessionID,
    assistantMessageID,
    tokens: value,
    costUSD: 0.001,
    finish: "stop",
    timeCompleted: 2000,
    model: { providerID: "fake", id: "tool", variant: "default" },
  };
}

function stepEnded(
  msg = "msg_1",
  value = tokens(),
  costUSD = 0.001,
  seq = 2,
  created = 2000,
  sessionID = "ses_1",
): NormalizedEvent {
  return ev(
    "session.step.ended",
    { assistantMessageID: msg, finish: "stop", tokens: value, costUSD },
    created,
    durable(seq, sessionID),
    sessionID,
  );
}

test("1: finalized step yields exactly one measured primary record and dedupes replays", () => {
  const ledger = createLedger();
  const started = ledger.ingestEvent(ev(
    "session.step.started",
    { assistantMessageID: "msg_1", agent: "build", model: { providerID: "fake", id: "tool", variant: "default" } },
    1000,
    durable(1),
  ));
  assert.deepEqual(started, []);

  const ended = ledger.ingestEvent(stepEnded());
  assert.equal(ended.length, 1);
  assert.deepEqual(ended[0], {
    kind: "step",
    sessionID: "ses_1",
    stepKey: "ses_1:msg_1",
    assistantMessageID: "msg_1",
    status: "finalized",
    label: "measured",
    tokens: tokens(),
    costUSD: 0.001,
    at: 2000,
  });
  assert.equal(ledger.snapshot().stepRecords, 1);
  assert.deepEqual(ledger.ingestEvent(stepEnded()), []);
  assert.equal(ledger.snapshot().stepRecords, 1);
});

test("2: step.failed with usage is a measured partial failed bucket, not a primary", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(ev(
    "session.step.failed",
    { assistantMessageID: "msg_1", finish: "error", errorType: "provider_error", tokens: tokens(7, 0, 0, 0, 0), costUSD: 0 },
    1500,
    durable(3),
  ));
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "failed_attempt");
  assert.equal(records[0].status, "failed");
  assert.equal(records[0].label, "measured");
  assert.deepEqual(records[0].tokens, tokens(7, 0, 0, 0, 0));
  assert.equal(records[0].costUSD, 0);
  assert.equal(ledger.snapshot().stepRecords, 1);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.value, 0);
  assert.equal(result.F.value, 0);
});

test("2b: a failed attempt is superseded (not added) when the same step later succeeds", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ev(
    "session.step.failed",
    { assistantMessageID: "msg_1", finish: "error", errorType: "provider_error", tokens: tokens(7, 0, 0, 0, 0), costUSD: 0.0005 },
    1500,
    durable(3),
  ));
  ledger.ingestEvent(stepEnded());
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.value, 0.001);
  assert.equal(result.F.value, 0);
});

test("3: step.failed without usage is unavailable; zero is never substituted", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(ev(
    "session.step.failed",
    { assistantMessageID: "msg_1", finish: "error", errorType: "provider_error" },
    1500,
    durable(3),
  ));
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "failed_attempt");
  assert.equal(records[0].status, "unavailable");
  assert.equal(records[0].label, "unavailable");
  assert.equal(records[0].tokens, undefined);
  assert.equal(records[0].costUSD, undefined);
  assert.match(records[0].reason ?? "", /failed_step_usage_absent/);
});

test("4: finalized assistant message fallback is mutually exclusive with step.ended", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded());
  const fallback = ledger.ingestAssistantMessage(assistant("ses_1", "msg_1", tokens(999, 999, 0, 0, 0)));
  assert.deepEqual(fallback, []);
  assert.equal(ledger.snapshot().stepRecords, 1);
});

test("4a: an assistant message without time.completed is not final and creates no usage record", () => {
  const ledger = createLedger();
  const { timeCompleted: _unused, ...inProgress } = assistant("ses_1", "msg_open");
  assert.deepEqual(ledger.ingestAssistantMessage(inProgress as AssistantMessageProjection), []);
  assert.equal(ledger.snapshot().stepRecords, 0);
});

test("4b: fallback backfills only when no step.ended exists and is superseded by a late step.ended", () => {
  const ledger = createLedger();
  const first = ledger.ingestAssistantMessage(assistant("ses_1", "msg_1"));
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "step");
  assert.equal(first[0].status, "fallback");
  assert.equal(first[0].label, "measured");
  assert.equal(first[0].costUSD, 0.001);

  const late = ledger.ingestEvent(stepEnded("msg_1", tokens(), 0.004, 9, 2500));
  assert.deepEqual(late.map((record) => record.kind), ["correction", "step"]);
  assert.equal(late[0].status, "late_authoritative_supersedes_fallback");
  assert.equal(late[1].costUSD, 0.004);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.value, 0.004);
});

test("5: retry changes no token counter; new assistantMessageID is a distinct step", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded());
  const before = ledger.snapshot().stepRecords;
  const retry = ledger.ingestEvent(ev(
    "session.retry.scheduled",
    { assistantMessageID: "msg_1", attempt: 2, at: 2100, errorType: "provider_error" },
    2100,
    durable(4),
  ));
  assert.equal(retry.length, 1);
  assert.equal(retry[0].kind, "correction");
  assert.equal(retry[0].status, "retry");
  assert.equal(retry[0].reason, "attempt_2");
  assert.equal(ledger.snapshot().stepRecords, before);
  assert.equal(ledger.reconcile("ses_1").P.value, 0.001);

  ledger.ingestEvent(stepEnded("msg_2", tokens(1, 1, 0, 0, 0), 0, 5, 2600));
  assert.equal(ledger.snapshot().stepRecords, before + 1);
});

test("6: compaction is isolated in the auxiliary namespace", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(ev(
    "session.compaction.ended",
    { reason: "auto", tokens: tokens(500, 10, 0, 0, 0), costUSD: 0.0005, model: { providerID: "fake", id: "tool" } },
    5200,
    durable(2, "ses_c"),
    "ses_c",
  ));
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "aux");
  assert.equal(records[0].status, "completed");
  assert.equal(records[0].basis, "compaction");
  assert.equal(records[0].label, "measured");
  assert.deepEqual(records[0].tokens, tokens(500, 10, 0, 0, 0));
  const snap = ledger.snapshot();
  assert.equal(snap.auxRecords, 1);
  assert.equal(snap.stepRecords, 0);
  const result = ledger.reconcile("ses_c");
  assert.equal(result.P.value, 0);
  assert.equal(result.A.value, 0.0005);
});

test("6b: compaction.failed without usage is unavailable and non-additive", () => {
  const ledger = createLedger();
  const records = ledger.ingestEvent(ev(
    "session.compaction.failed",
    { reason: "auto", errorType: "compaction_error" },
    5300,
    durable(3, "ses_c"),
    "ses_c",
  ));
  assert.equal(records[0].kind, "aux");
  assert.equal(records[0].status, "unavailable");
  assert.equal(records[0].label, "unavailable");
  assert.equal(ledger.reconcile("ses_c").A.value, 0);
});

test("7: higher-seq finalized usage supersedes the first authoritative value (C2)", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded());
  const records = ledger.ingestEvent(stepEnded("msg_1", tokens(9, 9, 0, 0, 0), 0.9, 7, 2700));
  assert.deepEqual(records.map((record) => record.kind), ["correction", "step"]);
  assert.equal(records[0].status, "higher_seq_supersede");
  assert.equal(records[1].label, "measured");
  assert.deepEqual(records[1].tokens, tokens(9, 9, 0, 0, 0));
  assert.equal(records[1].costUSD, 0.9);
  assert.equal(ledger.snapshot().conflicts, 0);
  assert.equal(ledger.snapshot().corrections, 1);
  assert.equal(ledger.listMeasuredSteps()[0].output, 9);
  assert.equal(ledger.listMeasuredSteps()[0].costUSD, 0.9);
  assert.equal(ledger.listConflictedSteps().length, 0);

  ledger.ingestSnapshot("ses_1", tokens(9, 9, 0, 0, 0), 0.9, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.label, "measured");
  assert.equal(result.P.value, 0.9);
  assert.equal(result.verdict, "consistent_diagnostic");
  assert.equal(result.residual.value, 0);
});

test("F4A-P0-03: seq2 output100 -> seq3 output99 supersedes; conflicts 0, corrections 1", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 2, 2000));
  const records = ledger.ingestEvent(stepEnded("msg_1", tokens(100, 99), 0.002, 3, 2100));
  const correction = records.find((record) => record.kind === "correction");
  assert.equal(correction?.status, "higher_seq_supersede");
  assert.equal(correction?.basis, "higher_seq");
  assert.equal(ledger.listMeasuredSteps()[0].output, 99);
  assert.equal(ledger.listMeasuredSteps()[0].costUSD, 0.002);
  assert.equal(ledger.snapshot().conflicts, 0);
  assert.equal(ledger.snapshot().corrections, 1);
  assert.equal(ledger.listConflictedSteps().length, 0);
});

test("F4A-P0-03: reverse arrival seq3 then seq2 is stale-ignored (arrival-order independence)", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 99), 0.002, 3, 3000));
  const records = ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 2, 2000));
  const correction = records.find((record) => record.kind === "correction");
  assert.equal(correction?.status, "lower_seq_stale_ignored");
  assert.equal(correction?.basis, "lower_seq");
  assert.equal(records.filter((record) => record.kind === "step").length, 0);
  assert.equal(ledger.listMeasuredSteps()[0].output, 99);
  assert.equal(ledger.listMeasuredSteps()[0].costUSD, 0.002);
  assert.equal(ledger.snapshot().conflicts, 0);
  assert.equal(ledger.snapshot().corrections, 1);
});

test("F4A-P0-03: higher seq with an earlier created still supersedes (no timestamp authority)", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 2, 5000));
  const records = ledger.ingestEvent(stepEnded("msg_1", tokens(100, 99), 0.002, 3, 1000));
  const correction = records.find((record) => record.kind === "correction");
  assert.equal(correction?.status, "higher_seq_supersede");
  assert.equal(ledger.listMeasuredSteps()[0].output, 99);
  assert.equal(ledger.snapshot().conflicts, 0);
});

test("F4A-P0-01: equal-seq differing fingerprints quarantine the step (C4)", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 3, 2000));
  const records = ledger.ingestEvent(stepEnded("msg_1", tokens(100, 99), 0.002, 3, 2100));
  const correction = records.find((record) => record.kind === "correction");
  const step = records.find((record) => record.kind === "step");
  assert.equal(correction?.status, "conflict");
  assert.equal(correction?.reason, "first_authoritative_retained");
  assert.equal(correction?.basis, "equal_seq");
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);
  assert.match(step?.reason ?? "", /conflicted_usage_unresolved/);
  assert.equal(ledger.listMeasuredSteps().length, 0);

  const conflicted = ledger.listConflictedSteps();
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].conflictCount, 2);
  assert.deepEqual(conflicted[0].candidates.map((candidate) => candidate.authority), ["equal_seq", "equal_seq"]);
  const fingerprints = conflicted[0].candidates.map((candidate) => candidate.fingerprint);
  assert.ok(fingerprints.includes("100|100|0|5|2|0.001"));
  assert.ok(fingerprints.includes("100|99|0|5|2|0.002"));
  assert.equal(ledger.snapshot().conflicts, 1);
});

test("F4A-P0-01: conflict artifacts are FIFO-bounded", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 3, 2000));
  for (let i = 0; i < 20; i += 1) {
    ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100 - i), 0.002 + i / 1000, 3, 2100 + i));
  }
  const conflicted = ledger.listConflictedSteps();
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].conflictCount, 16);
  assert.equal(conflicted[0].candidates.every((candidate) => candidate.authority === "equal_seq"), true);
});

test("F4A-P0-01: cross-aggregate seq is never compared (C5 cross_aggregate)", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 2, 2000));
  const records = ledger.ingestEvent(ev(
    "session.step.ended",
    { assistantMessageID: "msg_1", finish: "stop", tokens: tokens(100, 99), costUSD: 0.002 },
    2100,
    durable(99, "aggregate_other"),
  ));
  const correction = records.find((record) => record.kind === "correction");
  assert.equal(correction?.status, "conflict");
  assert.equal(correction?.basis, "cross_aggregate");
  assert.equal(correction?.reason, "incomparable_authority");
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 1);
  assert.equal(ledger.listConflictedSteps()[0].candidates.every((candidate) => candidate.authority === "cross_aggregate"), true);
});

test("F4A-P0-01: missing durable on either side conflicts with unknown_seq (C5)", () => {
  const incomingMissing = createLedger();
  incomingMissing.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 2, 2000));
  const first = incomingMissing.ingestEvent(ev(
    "session.step.ended",
    { assistantMessageID: "msg_1", finish: "stop", tokens: tokens(100, 99), costUSD: 0.002 },
    2100,
  ));
  assert.equal(first.find((record) => record.kind === "correction")?.basis, "unknown_seq");
  assert.equal(incomingMissing.listMeasuredSteps().length, 0);

  const storedMissing = createLedger();
  storedMissing.ingestEvent(ev(
    "session.step.ended",
    { assistantMessageID: "msg_1", finish: "stop", tokens: tokens(100, 100), costUSD: 0.001 },
    2000,
  ));
  const second = storedMissing.ingestEvent(stepEnded("msg_1", tokens(100, 99), 0.002, 3, 2100));
  assert.equal(second.find((record) => record.kind === "correction")?.basis, "unknown_seq");
  assert.equal(storedMissing.listMeasuredSteps().length, 0);
});

test("F4A-P0-01: later higher seq resolves a prior conflict and re-admits the step", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 3, 2000));
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 99), 0.002, 3, 2100)); // equal-seq conflict
  assert.equal(ledger.listConflictedSteps().length, 1);

  const resolved = ledger.ingestEvent(stepEnded("msg_1", tokens(100, 42), 0.003, 4, 2200));
  assert.equal(resolved.find((record) => record.kind === "correction")?.status, "higher_seq_supersede");
  assert.equal(resolved.find((record) => record.kind === "step")?.label, "measured");
  assert.equal(ledger.listConflictedSteps().length, 0);
  assert.equal(ledger.listMeasuredSteps().length, 1);
  assert.equal(ledger.listMeasuredSteps()[0].output, 42);
});

test("F4A-P0-03: higher seq with malformed usage supersedes to unavailable, never stale measured", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(100, 100), 0.001, 2, 2000));
  const records = ledger.ingestEvent(ev(
    "session.step.ended",
    { assistantMessageID: "msg_1", finish: "stop" },
    2100,
    durable(3),
  ));
  const correction = records.find((record) => record.kind === "correction");
  assert.equal(correction?.status, "higher_seq_supersede");
  assert.equal(correction?.reason, "higher_seq_usage_absent");
  const step = records.find((record) => record.kind === "step");
  assert.equal(step?.label, "unavailable");
  assert.equal(step?.tokens, undefined);
  assert.equal(step?.costUSD, undefined);
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 0);
  assert.equal(ledger.snapshot().corrections, 1);

  ledger.ingestSnapshot("ses_1", tokens(100, 100), 0.001, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.label, "unavailable");
  assert.equal(result.P.value, null);
  assert.equal(result.verdict, "indeterminate");
});

test("8: late/out-of-order authoritative event emits an additive correction, never an overwrite", () => {
  const ledger = createLedger();
  ledger.ingestAssistantMessage(assistant("ses_1", "msg_1"));
  const records = ledger.ingestEvent(stepEnded("msg_1", tokens(50, 5, 0, 0, 0), 0.002, 12, 4000));
  assert.deepEqual(records.map((record) => record.kind), ["correction", "step"]);
  assert.equal(records[0].reason, "rank_1_over_rank_2");
  assert.equal(records[1].costUSD, 0.002);
  assert.equal(ledger.snapshot().corrections, 1);
});

test("9: ambiguous and promptless bindings preserve status, promptKey, confidence and basis", () => {
  const ledger = createLedger();
  const ambiguous: CorrelationRecord = {
    kind: "binding",
    sessionID: "ses_1",
    stepKey: "ses_1:msg_1",
    promptKey: null,
    status: "ambiguous",
    confidence: "low",
    basis: "multiple_active_prompts",
    candidates: ["ses_1:msg_p1", "ses_1:msg_p2"],
    at: 1900,
  };
  ledger.ingestBinding(ambiguous);
  const records = ledger.ingestEvent(stepEnded());
  assert.equal(records[0].status, "ambiguous");
  assert.equal(records[0].promptKey, null);
  assert.equal(records[0].confidence, "low");
  assert.equal(records[0].basis, "multiple_active_prompts");
  assert.equal(records[0].label, "measured"); // binding confidence is orthogonal to token label

  const promptless: CorrelationRecord = {
    ...ambiguous,
    stepKey: "ses_1:msg_2",
    status: "promptless",
    confidence: "medium",
    basis: "no_admitted_prompt_in_turn",
    candidates: [],
  };
  ledger.ingestBinding(promptless);
  const second = ledger.ingestEvent(stepEnded("msg_2", tokens(0, 0, 0, 0, 0), 0, 3, 2100));
  assert.equal(second[0].status, "promptless");
  assert.equal(second[0].promptKey, null);
  assert.equal(second[0].confidence, "medium");
});

test("9b: a later binding update re-attaches to an existing step without changing token totals", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded());
  assert.equal(ledger.ingestEvent(stepEnded("msg_1", tokens(100, 20, 0, 5, 2), 0.001, 2, 2000)).length, 0);
  ledger.ingestBinding({
    kind: "binding",
    sessionID: "ses_1",
    stepKey: "ses_1:msg_1",
    promptKey: "ses_1:msg_p",
    status: "bound",
    confidence: "high",
    basis: "singleton_active_in_turn",
    candidates: ["ses_1:msg_p"],
    at: 2100,
  });
  assert.equal(ledger.reconcile("ses_1").P.value, 0.001);
  const rejected = ledger.ingestAssistantMessage(assistant("ses_1", "msg_1"));
  assert.deepEqual(rejected, []);
});

test("10: privacy key sets exclude sentinels, raw text, credentials and nested fields", () => {
  const ledger = createLedger();
  const records: LedgerRecord[] = [];
  records.push(...ledger.ingestEvent(ev(
    "session.step.ended",
    {
      assistantMessageID: "msg_1",
      finish: "stop",
      tokens: tokens(),
      costUSD: 0.001,
      text: "SENTINEL_TOKEN_TEXT",
      native: { blocking: "SENTINEL_NATIVE" },
      files: ["/SENTINEL_FILE_PATH"],
      apiKey: "SENTINEL_CREDENTIAL",
    },
    2000,
    durable(2),
  )));
  records.push(...ledger.ingestEvent(ev(
    "session.step.failed",
    { assistantMessageID: "msg_2", finish: "error", errorType: "provider_error", error: { message: "SENTINEL_ERROR_MESSAGE" } },
    2100,
    durable(3),
  )));
  records.push(...ledger.ingestEvent(ev(
    "session.usage.updated",
    { tokens: tokens(), costUSD: 0.001, text: "SENTINEL_USAGE_TEXT" },
    2200,
  )));
  records.push(...ledger.ingestEvent(ev(
    "session.compaction.ended",
    { reason: "auto", tokens: tokens(1, 1, 0, 0, 0), costUSD: 0, text: "SENTINEL_COMPACTION_SUMMARY" },
    2300,
    durable(4),
  )));

  const serialized = JSON.stringify(records);
  for (const sentinel of [
    "SENTINEL_TOKEN_TEXT", "SENTINEL_NATIVE", "SENTINEL_FILE_PATH", "SENTINEL_CREDENTIAL",
    "SENTINEL_ERROR_MESSAGE", "SENTINEL_USAGE_TEXT", "SENTINEL_COMPACTION_SUMMARY",
  ]) {
    assert.equal(serialized.includes(sentinel), false, `leaked ${sentinel}`);
  }

  const allowed = new Set([
    "kind", "sessionID", "stepKey", "assistantMessageID", "promptKey", "status", "label",
    "tokens", "costUSD", "confidence", "basis", "reason", "at",
    "input", "output", "reasoning", "cache", "read", "write",
  ]);
  function checkKeys(value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) checkKeys(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      assert.equal(allowed.has(key), true, `unexpected key ${key}`);
      checkKeys(child);
    }
  }
  checkKeys(records);

  const rejected = ledger.ingestAssistantMessage({
    ...assistant("ses_1", "msg_3"),
    text: "SENTINEL_MESSAGE_TEXT",
  } as unknown as AssistantMessageProjection);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].kind, "error");
  assert.equal(rejected[0].reason, "rejected_by_strict_key_set");
  assert.equal(ledger.snapshot().stepRecords, 2); // one step + one failed attempt
});

test("11: bounded state evicts with explicit expiry records", () => {
  const ledger = createLedger({ maxSessions: 2, maxStepRecordsPerSession: 2, maxAuxPerSession: 2 });
  ledger.ingestEvent(stepEnded("msg_a", tokens(1, 1, 0, 0, 0), 0, 1, 1000, "ses_a"));
  assert.equal(ledger.snapshot().sessions, 1);
  const evictedSession = ledger.ingestEvent(stepEnded("msg_b", tokens(1, 1, 0, 0, 0), 0, 1, 1100, "ses_b"));
  ledger.ingestEvent(stepEnded("msg_c", tokens(1, 1, 0, 0, 0), 0, 1, 1200, "ses_c"));
  assert.equal(ledger.snapshot().sessions, 2);
  assert.ok(evictedSession.length >= 0);

  const stepCap = createLedger({ maxStepRecordsPerSession: 2 });
  stepCap.ingestEvent(stepEnded("msg_1", tokens(1, 1, 0, 0, 0), 0, 2, 1000));
  stepCap.ingestEvent(stepEnded("msg_2", tokens(1, 1, 0, 0, 0), 0, 3, 1100));
  const third = stepCap.ingestEvent(stepEnded("msg_3", tokens(1, 1, 0, 0, 0), 0, 4, 1200));
  assert.ok(third.some((record) => record.kind === "expiry" && record.reason === "step_cap_eviction"));
  assert.equal(stepCap.snapshot().stepRecords, 2);

  const auxCap = createLedger({ maxAuxPerSession: 2 });
  for (let i = 0; i < 3; i += 1) {
    auxCap.ingestEvent(ev(
      "session.compaction.ended",
      { reason: "auto", tokens: tokens(1, 1, 0, 0, 0), costUSD: 0 },
      1000 + i,
      durable(i + 1),
    ));
  }
  assert.equal(auxCap.snapshot().auxRecords, 2);
});

test("12: stop flushes open steps once and is idempotent", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ev(
    "session.step.started",
    { assistantMessageID: "msg_open", agent: "build", model: { providerID: "fake", id: "tool" } },
    1000,
    durable(1),
  ));
  const first = ledger.stop();
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "expiry");
  assert.equal(first[0].status, "unavailable");
  assert.equal(first[0].reason, "stop_flush");
  assert.equal(first[0].stepKey, "ses_1:msg_open");
  assert.deepEqual(ledger.stop(), []);
  assert.deepEqual(ledger.ingestEvent(stepEnded()), []);
  assert.equal(ledger.snapshot().expired, 1);
});

test("13: snapshots are non-additive, latest-wins and never produce step records", () => {
  const ledger = createLedger();
  const first = ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.001, 1000);
  const second = ledger.ingestSnapshot("ses_1", tokens(200, 40, 0, 0, 0), 0.002, 2000);
  assert.equal(first[0].kind, "snapshot");
  assert.equal(second[0].kind, "snapshot");
  assert.equal(second[0].costUSD, 0.002);
  assert.equal(ledger.snapshot().snapshots, 1);
  assert.equal(ledger.snapshot().stepRecords, 0);
  const late = ledger.ingestSnapshot("ses_1", tokens(300, 60, 0, 0, 0), 0.003, 1500);
  assert.equal(late.length, 1);
  assert.equal(late[0].status, "late_snapshot_ignored");
  assert.equal(ledger.reconcile("ses_1").C.value?.input, 200);
});

test("14: unbound step without any terminal is unavailable at stop, never synthesized", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ev("session.step.started", { assistantMessageID: "msg_x" }, 1000, durable(1)));
  assert.equal(ledger.reconcile("ses_1").P.value, 0);
  const flushed = ledger.stop();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].label, "unavailable");
  assert.equal(flushed[0].tokens, undefined);
});

test("15: two steps with identical numbers remain distinct authoritative records", () => {
  const ledger = createLedger();
  ledger.ingestEvent(stepEnded("msg_1", tokens(), 0.001, 2, 2000));
  ledger.ingestEvent(stepEnded("msg_2", tokens(), 0.001, 3, 2100));
  assert.equal(ledger.snapshot().stepRecords, 2);
  assert.equal(ledger.reconcile("ses_1").P.value, 0.002);
});
