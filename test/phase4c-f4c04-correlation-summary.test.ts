import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEvent } from "../src/collect/index.ts";
import {
  applyCorrelationConfidenceFloor,
  correlationFinalityReasons,
  createCorrelator,
  type CorrelationInput,
  type CorrelationSummary,
  type CorrelatorCallLike,
  type Correlator,
} from "../src/correlation/index.ts";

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
  sessionID = "ses_1",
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

function step(assistantMessageID: string, created: number, sessionID = "ses_1"): CorrelationInput {
  return ev("session.step.started", { assistantMessageID }, created, sessionID);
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

const EXPIRY_KEYS = [
  "session_cap_eviction",
  "age_cap",
  "prompt_cap_eviction",
  "queue_cap_eviction",
  "binding_cap_eviction",
  "stop_flush",
];

test("F4C-04-01: bound/high then collector.conflict yields summary, reason and confidence floor", () => {
  const c = createCorrelator();
  const admitted = c.ingest(prompt("ses_at", "msg_p", "steer", 10));
  assert.equal(admitted[0].confidence, "high");
  const bound = c.ingest(step("msg_1", 11, "ses_at"));
  assert.equal(bound[0].status, "bound");
  assert.equal(bound[0].confidence, "high");

  assert.deepEqual(c.ingest(ev("collector.conflict", {}, 12, "ses_at")), []);
  const summary = summaryOf(c);
  const entry = sessionOf(summary, "ses_at");
  assert.equal(entry.conflictSignals, 1);
  assert.equal(entry.degraded, true);
  assert.deepEqual(entry.affectedStepKeys, ["ses_at:msg_1"]);

  assert.deepEqual(correlationFinalityReasons(summary, ["ses_at"]), [
    { code: "correlation_degraded", sessions: ["ses_at"], detail: "collector_conflict" },
  ]);

  const calls: CorrelatorCallLike[] = [{
    sessionID: "ses_at",
    stepKey: "ses_at:msg_1",
    promptConfidence: "high",
    promptBasis: "singleton_active_in_turn",
  }];
  applyCorrelationConfidenceFloor(calls, summary);
  assert.equal(calls[0].promptConfidence, "low");
  assert.equal(calls[0].promptBasis, "correlation_degraded");
});

test("F4C-04-02: derived signal before binding stays ambiguous/low with one reason", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_before", "msg_p", "steer", 10));
  assert.deepEqual(c.ingest(ev("collector.out_of_order", {}, 11, "ses_before")), []);

  const binding = c.ingest(step("msg_1", 12, "ses_before"));
  assert.equal(binding[0].status, "ambiguous");
  assert.equal(binding[0].confidence, "low");
  assert.equal(binding[0].basis, "degraded_ordering");

  const summary = summaryOf(c);
  assert.equal(sessionOf(summary, "ses_before").outOfOrderSignals, 1);
  assert.deepEqual(correlationFinalityReasons(summary, ["ses_before"]), [
    { code: "correlation_degraded", sessions: ["ses_before"], detail: "collector_out_of_order" },
  ]);
});

test("F4C-04-03: expiry with bound step is hard; stop_flush without bound step is benign", () => {
  const aged = createCorrelator({ maxAgeMs: 100 });
  aged.ingest(prompt("ses_bound", "msg_p", "steer", 10));
  assert.equal(aged.ingest(step("msg_1", 20, "ses_bound"))[0].status, "bound");
  const expired = aged.ingest(ev("session.step.ended", {}, 200, "ses_bound"));
  assert.ok(expired.some((record) => record.kind === "expiry" && record.basis === "age_cap"));
  const hard = summaryOf(aged);
  assert.equal(sessionOf(hard, "ses_bound").expiredWithStep, 1);
  assert.equal(hard.expiryBasisCounts.age_cap, 1);
  assert.deepEqual(correlationFinalityReasons(hard, ["ses_bound"]), [
    { code: "allocation_incomplete", sessions: ["ses_bound"] },
  ]);

  const flushed = createCorrelator();
  flushed.ingest(prompt("ses_nostep", "msg_p", "steer", 10));
  flushed.stop();
  const soft = summaryOf(flushed);
  assert.equal(soft.expiryBasisCounts.stop_flush, 1);
  assert.ok(soft.sessions.every((session) => session.expiredWithStep === 0));
  assert.deepEqual(correlationFinalityReasons(soft, ["ses_nostep"]), []);
});

test("F4C-04-04: cancellation, corrections and terminal downgrade are attributed only", () => {
  const c = createCorrelator();

  c.ingest(prompt("ses_cancel", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_cancel"));
  c.ingest(ev("session.inbox.cancelled", { inboxID: "msg_p" }, 3, "ses_cancel"));

  c.ingest(prompt("ses_delivery", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_delivery"));
  c.ingest(ev("session.inbox.delivery.changed", { inboxID: "msg_p", delivery: "queue" }, 3, "ses_delivery"));

  c.ingest(prompt("ses_late", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_late"));
  c.ingest(ev("session.idle", {}, 3, "ses_late"));
  c.ingest(step("msg_late", 4, "ses_late"));

  c.ingest(prompt("ses_failed", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_failed"));
  c.ingest(ev("session.execution.failed", {}, 3, "ses_failed"));

  // Rank-1-covered but not attributed: diagnostics only.
  c.ingest(prompt("ses_other", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_other"));
  c.ingest(ev("collector.conflict", {}, 3, "ses_other"));

  const summary = summaryOf(c);
  assert.equal(sessionOf(summary, "ses_cancel").cancelledWithStep, 1);
  assert.equal(sessionOf(summary, "ses_delivery").correctionsWithStep, 1);
  assert.equal(sessionOf(summary, "ses_late").correctionsWithStep, 1);
  assert.equal(sessionOf(summary, "ses_failed").correctionsWithStep, 1);
  assert.equal(sessionOf(summary, "ses_other").conflictSignals, 1);

  assert.deepEqual(
    correlationFinalityReasons(summary, ["ses_cancel", "ses_delivery", "ses_late", "ses_failed"]),
    [{ code: "allocation_incomplete", sessions: ["ses_cancel", "ses_delivery", "ses_failed", "ses_late"] }],
  );
  assert.ok(!JSON.stringify(correlationFinalityReasons(summary, ["ses_cancel"])).includes("ses_other"));
});

test("F4C-04-05: gap increments only the diagnostic, never a finality reason", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_gap", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_gap"));
  assert.deepEqual(c.ingest(ev("collector.gap", {}, 3, "ses_gap")), []);

  const summary = summaryOf(c);
  assert.equal(summary.gapSignals, 1);
  assert.ok(summary.sessions.every((session) => session.conflictSignals === 0
    && session.outOfOrderSignals === 0 && !session.degraded));
  assert.deepEqual(correlationFinalityReasons(summary, ["ses_gap"]), []);

  // Overlay behavior is unchanged: a later step is still degraded_ordering.
  assert.equal(c.ingest(step("msg_2", 4, "ses_gap"))[0].basis, "degraded_ordering");
});

test("F4C-04-06: caps, saturation flags and deterministic sorted output", () => {
  const keys = createCorrelator();
  keys.ingest(prompt("ses_keys", "msg_p", "steer", 1));
  for (let i = 0; i < 40; i += 1) keys.ingest(step(`msg_${i}`, i + 2, "ses_keys"));
  keys.ingest(ev("collector.conflict", {}, 100, "ses_keys"));
  const keyEntry = sessionOf(summaryOf(keys), "ses_keys");
  assert.equal(keyEntry.affectedStepKeys.length, 32);
  assert.equal(keyEntry.truncated, true);
  assert.deepEqual(keyEntry.affectedStepKeys, [...keyEntry.affectedStepKeys].sort());

  const sessions = createCorrelator();
  for (let i = 0; i < 257; i += 1) {
    const id = `ses_${String(i).padStart(3, "0")}`;
    sessions.ingest(prompt(id, "msg_p", "steer", i));
    sessions.ingest(ev("collector.conflict", {}, i + 1, id));
  }
  const multi = summaryOf(sessions);
  assert.equal(multi.sessions.length, 256);
  assert.equal(multi.sessionsTruncated, true);
  const ids = multi.sessions.map((session) => session.sessionID);
  assert.equal(new Set(ids).size, 256);
  assert.deepEqual(ids, [...ids].sort());

  const saturated = createCorrelator();
  saturated.ingest(prompt("ses_sat", "msg_p", "steer", 1));
  for (let i = 0; i < 1026; i += 1) saturated.ingest(ev("collector.conflict", {}, i + 2, "ses_sat"));
  for (let i = 0; i < 1026; i += 1) saturated.ingest(ev("collector.gap", {}, i + 2000, "ses_sat"));
  const sat = summaryOf(saturated);
  const satEntry = sessionOf(sat, "ses_sat");
  assert.equal(satEntry.conflictSignals, 1024);
  assert.equal(satEntry.saturated, true);
  assert.equal(sat.gapSignals, 1024);
  assert.deepEqual(Object.keys(sat.expiryBasisCounts).sort(), [...EXPIRY_KEYS].sort());
  assert.ok(Object.values(sat.expiryBasisCounts).every((value) => value === 0));
});

test("F4C-04-07: confidence floor is field-limited and deterministic under shuffled input", () => {
  interface TestCall extends CorrelatorCallLike {
    promptKey: string | null;
    tokens: { input: number; output: number };
    allocation: { allocated: number; unallocated: number };
    conservation: { equalsOutput: boolean };
  }

  const baseSummary: CorrelationSummary = {
    sessions: [
      {
        sessionID: "S2", degraded: true, conflictSignals: 1, outOfOrderSignals: 0,
        expiredWithStep: 0, cancelledWithStep: 0, correctionsWithStep: 0,
        affectedStepKeys: ["S2:step_b"], truncated: false, saturated: false,
      },
      {
        sessionID: "S1", degraded: false, conflictSignals: 0, outOfOrderSignals: 0,
        expiredWithStep: 1, cancelledWithStep: 0, correctionsWithStep: 0,
        affectedStepKeys: ["S1:step_a"], truncated: false, saturated: false,
      },
    ],
    gapSignals: 3,
    expiryBasisCounts: {
      session_cap_eviction: 0, age_cap: 1, prompt_cap_eviction: 0,
      queue_cap_eviction: 0, binding_cap_eviction: 0, stop_flush: 0,
    },
    sessionsTruncated: false,
  };
  const shuffled: CorrelationSummary = {
    ...baseSummary,
    sessions: [
      { ...baseSummary.sessions[1], affectedStepKeys: ["S1:step_a"] },
      { ...baseSummary.sessions[0], affectedStepKeys: ["S2:step_b"] },
    ],
  };
  const makeCalls = (): TestCall[] => [
    {
      sessionID: "S1", stepKey: "S1:step_a", promptConfidence: "high", promptBasis: "singleton_active_in_turn",
      promptKey: "S1:prompt", tokens: { input: 3, output: 7 },
      allocation: { allocated: 4, unallocated: 3 }, conservation: { equalsOutput: true },
    },
    {
      sessionID: "S2", stepKey: "S2:step_b", promptConfidence: "medium", promptBasis: "ambiguous",
      promptKey: null, tokens: { input: 0, output: 5 },
      allocation: { allocated: 0, unallocated: 5 }, conservation: { equalsOutput: true },
    },
    {
      sessionID: "S2", stepKey: "S2:step_b", promptConfidence: "low", promptBasis: "already_low",
      promptKey: null, tokens: { input: 1, output: 2 },
      allocation: { allocated: 1, unallocated: 1 }, conservation: { equalsOutput: true },
    },
    {
      sessionID: "S3", stepKey: "S3:step_x", promptConfidence: "high", promptBasis: "other",
      promptKey: "S3:prompt", tokens: { input: 1, output: 1 },
      allocation: { allocated: 1, unallocated: 0 }, conservation: { equalsOutput: true },
    },
  ];

  const first = makeCalls();
  const untouched = first.map((call) => ({
    promptKey: call.promptKey, tokens: call.tokens, allocation: call.allocation, conservation: call.conservation,
  }));
  applyCorrelationConfidenceFloor(first, baseSummary);

  assert.equal(first[0].promptConfidence, "low");
  assert.equal(first[0].promptBasis, "correlation_degraded");
  assert.equal(first[1].promptConfidence, "low");
  assert.equal(first[1].promptBasis, "correlation_degraded");
  assert.equal(first[2].promptConfidence, "low"); // never upgraded nor re-labelled
  assert.equal(first[2].promptBasis, "already_low");
  assert.equal(first[3].promptConfidence, "high"); // unsummarized session untouched
  assert.deepEqual(first.map((call) => ({
    promptKey: call.promptKey, tokens: call.tokens, allocation: call.allocation, conservation: call.conservation,
  })), untouched);

  const second = makeCalls();
  applyCorrelationConfidenceFloor(second, shuffled);
  assert.deepEqual(first, second);
  assert.deepEqual(
    correlationFinalityReasons(baseSummary, ["S1", "S2"]),
    [
      { code: "allocation_incomplete", sessions: ["S1"] },
      { code: "correlation_degraded", sessions: ["S2"], detail: "collector_conflict" },
    ],
  );
  assert.deepEqual(
    correlationFinalityReasons(baseSummary, ["S1", "S2"]),
    correlationFinalityReasons(shuffled, ["S2", "S1"]),
  );
});

test("F4C-04-08: no prompt text, event payload, path or credential in summary or helper output", () => {
  const sentinel = "TOP_SECRET_PROMPT_TEXT_9f3c";
  const path = "/home/kd/private/secret.key";
  const c = createCorrelator();
  c.ingest(prompt("ses_priv", "msg_p", "steer", 1));
  c.ingest(step("msg_1", 2, "ses_priv"));
  c.ingest(ev("collector.conflict", {
    text: sentinel, path, credential: "password=abc", payload: { raw: sentinel },
  }, 3, "ses_priv"));
  c.ingest(ev("session.inbox.cancelled", {
    inboxID: "msg_p", reason: sentinel, error: { message: sentinel },
  }, 4, "ses_priv"));

  const summary = summaryOf(c);
  const reasons = correlationFinalityReasons(summary, ["ses_priv"]);
  const calls: CorrelatorCallLike[] = [{
    sessionID: "ses_priv", stepKey: "ses_priv:msg_1", promptConfidence: "high", promptBasis: "before",
  }];
  applyCorrelationConfidenceFloor(calls, summary);
  const serialized = JSON.stringify([summary, reasons, calls]);
  for (const forbidden of [sentinel, path, "password=abc", "payload", "reason", "error"]) {
    assert.ok(!serialized.includes(forbidden), `leaked ${forbidden}`);
  }
});

test("F4C-04-09: existing correlation record contract remains unchanged", () => {
  const c = createCorrelator();
  const admitted = c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0].kind, "prompt");
  assert.equal(admitted[0].status, "ACTIVE");
  assert.equal(admitted[0].promptKey, "ses_1:msg_p");
  assert.equal(admitted[0].confidence, "high");
  assert.equal(admitted[0].at, 10);

  const bound = c.ingest(step("msg_1", 11));
  assert.deepEqual(bound[0], {
    kind: "binding",
    sessionID: "ses_1",
    stepKey: "ses_1:msg_1",
    promptKey: "ses_1:msg_p",
    status: "bound",
    confidence: "high",
    basis: "singleton_active_in_turn",
    candidates: ["ses_1:msg_p"],
    at: 11,
  });

  assert.deepEqual(c.ingest(ev("collector.gap", {}, 12)), []);
  assert.equal(c.ingest(step("msg_2", 13))[0].basis, "degraded_ordering");
  assert.equal(c.snapshot().degraded, 1);
  assert.equal(c.snapshot().expired, 0);
  const flushed = c.stop();
  assert.deepEqual(flushed.map((record) => record.basis), ["stop_flush"]);
  assert.deepEqual(c.stop(), []);
});
