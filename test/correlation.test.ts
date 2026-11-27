import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEvent } from "../src/collect/index.ts";
import { createCorrelator, type CorrelationInput, type CorrelationRecord } from "../src/correlation/index.ts";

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

function statuses(records: CorrelationRecord[]): string[] {
  return records.map((record) => record.status);
}

test("1: single steer prompt binds one step and completes confirmed", () => {
  const c = createCorrelator();
  const admitted = c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0].kind, "prompt");
  assert.equal(admitted[0].status, "ACTIVE");
  assert.equal(admitted[0].promptKey, "ses_1:msg_p");
  assert.equal(admitted[0].at, 10);

  const bound = c.ingest(step("msg_1", 11));
  assert.equal(bound.length, 1);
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

  const completed = c.ingest(ev("session.execution.succeeded", {}, 12));
  assert.deepEqual(statuses(completed), ["COMPLETED"]);
  assert.equal(completed[0].basis, "execution_succeeded_confirmed");
  assert.deepEqual(c.ingest(ev("session.execution.succeeded", {}, 13)), []);
});

test("2: one prompt owns multiple step bindings", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  const first = c.ingest(step("msg_1", 11));
  const second = c.ingest(step("msg_2", 12));
  assert.equal(first[0].promptKey, "ses_1:msg_p");
  assert.equal(second[0].promptKey, "ses_1:msg_p");
  assert.equal(c.snapshot().bindings, 2);
  assert.equal(c.snapshot().prompts, 1);
});

test("4: queued prompts are FIFO and never bind to the turn they waited through", () => {
  const c = createCorrelator();
  assert.equal(c.ingest(prompt("ses_1", "msg_a", "queue", 10))[0].status, "QUEUED");
  assert.equal(c.ingest(prompt("ses_1", "msg_b", "queue", 11))[0].status, "QUEUED");
  assert.equal(c.snapshot().queued, 2);

  const early = c.ingest(step("msg_0", 12));
  assert.equal(early[0].status, "promptless");

  const firstPromotion = c.ingest(ev("session.execution.started", {}, 13));
  assert.equal(firstPromotion[0].promptKey, "ses_1:msg_a");
  assert.equal(firstPromotion[0].basis, "queue_head_unverified_identity");
  assert.equal(firstPromotion[0].confidence, "medium");
  assert.equal(c.ingest(step("msg_1", 14))[0].promptKey, "ses_1:msg_a");

  c.ingest(ev("session.execution.succeeded", {}, 15));
  c.ingest(ev("session.idle", {}, 16));
  const secondPromotion = c.ingest(ev("session.execution.started", {}, 17));
  assert.equal(secondPromotion[0].promptKey, "ses_1:msg_b");
  assert.equal(c.ingest(step("msg_2", 18))[0].promptKey, "ses_1:msg_b");
});

test("5: steering joins the open turn and yields multi-candidate ambiguity", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p1", "steer", 10));
  assert.equal(c.ingest(step("msg_1", 11))[0].status, "bound");
  const joined = c.ingest(prompt("ses_1", "msg_p2", "steer", 12));
  assert.equal(joined[0].status, "ACTIVE");

  const ambiguous = c.ingest(step("msg_2", 13));
  assert.equal(ambiguous[0].status, "ambiguous");
  assert.equal(ambiguous[0].promptKey, null);
  assert.equal(ambiguous[0].confidence, "low");
  assert.equal(ambiguous[0].basis, "multiple_active_prompts");
  assert.deepEqual(ambiguous[0].candidates, ["ses_1:msg_p1", "ses_1:msg_p2"]);
});

test("6: literal cancellation closes the prompt and no later step auto-binds", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  c.ingest(step("msg_1", 11));
  const cancelled = c.ingest(ev("session.inbox.cancelled", { inboxID: "msg_p" }, 12));
  assert.equal(cancelled[0].status, "CANCELLED");
  assert.equal(cancelled[0].promptKey, "ses_1:msg_p");
  assert.equal(c.ingest(step("msg_2", 13))[0].status, "promptless");
});

test("7: retry copies the step binding; attempt is metadata only", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  c.ingest(step("msg_1", 11));
  assert.equal(c.snapshot().bindings, 1);

  const retry = c.ingest(ev("session.retry.scheduled", { assistantMessageID: "msg_1", attempt: 2 }, 12));
  assert.equal(retry.length, 1);
  assert.equal(retry[0].kind, "binding");
  assert.equal(retry[0].status, "bound");
  assert.equal(retry[0].confidence, "high");
  assert.equal(retry[0].promptKey, "ses_1:msg_p");
  assert.equal(retry[0].basis, "retry_copies_step_binding");
  assert.equal(c.snapshot().bindings, 1);
  assert.equal(c.snapshot().prompts, 1);
});

test("8: failed step fails the prompt without emitting token numbers", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  c.ingest(step("msg_1", 11));
  const failed = c.ingest(ev("session.step.failed", { assistantMessageID: "msg_1" }, 12));
  assert.deepEqual(statuses(failed), ["FAILED"]);
  assert.equal(failed[0].promptKey, "ses_1:msg_p");
  const text = JSON.stringify([...failed]);
  assert.ok(!text.includes("tokens"));
  assert.ok(!text.includes("costUSD"));
});

test("9: step without an admitted prompt is explicitly promptless", () => {
  const c = createCorrelator();
  const records = c.ingest(step("msg_1", 10));
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "binding");
  assert.equal(records[0].status, "promptless");
  assert.equal(records[0].promptKey, null);
  assert.equal(records[0].basis, "no_admitted_prompt_in_turn");
});

test("10: forked child is a separate session; boundary is a reference only", () => {
  const c = createCorrelator();
  const all: CorrelationRecord[] = [];
  all.push(...c.ingest(ev("session.forked", { parentID: "ses_parent", boundaryMessageID: "msg_boundary" }, 10, "ses_child")));
  assert.equal(c.snapshot().prompts, 0);
  all.push(...c.ingest(step("msg_1", 11, "ses_child")));
  assert.equal(all[all.length - 1].status, "promptless");

  all.push(...c.ingest(prompt("ses_parent", "msg_p", "steer", 12)));
  all.push(...c.ingest(step("msg_2", 13, "ses_parent")));
  assert.equal(all[all.length - 1].promptKey, "ses_parent:msg_p");
  assert.ok(!JSON.stringify(all).includes("msg_boundary"));
});

test("11: gap signal degrades confidence without synthesizing a prompt", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  const derived = c.ingest(ev("collector.gap", { signal: "gap" }, 11));
  assert.deepEqual(derived, []);
  assert.equal(c.snapshot().prompts, 1);

  const binding = c.ingest(step("msg_1", 12));
  assert.equal(binding[0].status, "ambiguous");
  assert.equal(binding[0].confidence, "low");
  assert.equal(binding[0].basis, "degraded_ordering");
  assert.equal(c.snapshot().degraded, 1);
});

test("12: late step after a closed turn is an additive correction, never an overwrite", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  c.ingest(step("msg_1", 11));
  const idle = c.ingest(ev("session.idle", {}, 12));
  assert.equal(idle[0].basis, "idle_unconfirmed");

  const late = c.ingest(step("msg_2", 13));
  assert.equal(late[0].kind, "correction");
  assert.equal(late[0].status, "ambiguous");
  assert.equal(late[0].basis, "late_step_after_closed_turn");
  assert.deepEqual(c.ingest(step("msg_2", 13)), []); // duplicate late step is a no-op
  assert.equal(c.snapshot().bindings, 1);

  const retry = c.ingest(ev("session.retry.scheduled", { assistantMessageID: "msg_1", attempt: 2 }, 14));
  assert.equal(retry[0].promptKey, "ses_1:msg_p");
  assert.equal(retry[0].status, "bound");
});

test("13: duplicate admission and duplicate step are no-ops", () => {
  const c = createCorrelator();
  const first = c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  assert.equal(first.length, 1);
  assert.deepEqual(c.ingest(prompt("ses_1", "msg_p", "steer", 10)), []);
  assert.equal(c.snapshot().prompts, 1);

  c.ingest(step("msg_1", 11));
  const before = c.snapshot();
  assert.deepEqual(c.ingest(step("msg_1", 11)), []);
  assert.deepEqual(c.snapshot(), before);
});

test("14: ambiguous binding exposes candidates and never forces a pick", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p1", "steer", 10));
  c.ingest(prompt("ses_1", "msg_p2", "steer", 11));
  const binding = c.ingest(step("msg_1", 12));
  assert.equal(binding[0].status, "ambiguous");
  assert.equal(binding[0].promptKey, null);
  assert.deepEqual(binding[0].candidates, ["ses_1:msg_p1", "ses_1:msg_p2"]);
  assert.equal(binding[0].candidatesTruncated, undefined);
});

test("15: stop flushes open prompts as EXPIRED and is idempotent", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_a", "steer", 10));
  c.ingest(prompt("ses_1", "msg_b", "queue", 11));
  const flushed = c.stop();
  assert.deepEqual(flushed.map((record) => record.kind), ["expiry", "expiry"]);
  assert.deepEqual(statuses(flushed), ["EXPIRED", "EXPIRED"]);
  assert.equal(c.snapshot().expired, 2);
  assert.deepEqual(c.stop(), []);
  assert.deepEqual(c.ingest(prompt("ses_1", "msg_new", "steer", 12)), []);
});

test("literal ID mismatch: no assumed inboxID==messageID binding; queue-head fallback is medium", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "queue", 10));
  assert.deepEqual(c.ingest(ev("session.inbox.delivered", { inboxID: "inbox_other" }, 11)), []);

  const early = c.ingest(step("msg_1", 12));
  assert.equal(early[0].status, "promptless");

  const promoted = c.ingest(ev("session.execution.started", {}, 13));
  assert.equal(promoted[0].promptKey, "ses_1:msg_p");
  assert.equal(promoted[0].confidence, "medium");
  assert.equal(promoted[0].basis, "queue_head_unverified_identity");

  const binding = c.ingest(step("msg_2", 14));
  assert.equal(binding[0].status, "bound");
  assert.equal(binding[0].promptKey, "ses_1:msg_p");
  assert.ok(!JSON.stringify([...early, ...promoted, ...binding]).includes("assumed"));
});

test("literal ID match: inbox.delivered promotes QUEUED to DELIVERED", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "queue", 10));
  const delivered = c.ingest(ev("session.inbox.delivered", { inboxID: "msg_p" }, 11));
  assert.equal(delivered[0].status, "DELIVERED");
  assert.equal(delivered[0].basis, "inbox_literal_match");

  const promoted = c.ingest(ev("session.execution.started", {}, 12));
  assert.equal(promoted[0].basis, "delivered_promotion");
  assert.equal(promoted[0].confidence, "high");
  assert.equal(c.ingest(step("msg_1", 13))[0].promptKey, "ses_1:msg_p");
});

test("delivery.changed after steps emits correction and never retroactively re-keys", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  c.ingest(step("msg_1", 11));
  const changed = c.ingest(ev("session.inbox.delivery.changed", { inboxID: "msg_p", delivery: "queue" }, 12));
  assert.ok(statuses(changed).includes("AMBIGUOUS"));
  const correction = changed.find((record) => record.kind === "correction");
  assert.equal(correction?.status, "ambiguous");
  assert.equal(correction?.basis, "delivery_changed_no_retroactive_rekey");
  assert.deepEqual(correction?.candidates, ["ses_1:msg_1"]);
  assert.equal(c.ingest(step("msg_2", 13))[0].status, "promptless");

  const retry = c.ingest(ev("session.retry.scheduled", { assistantMessageID: "msg_1", attempt: 2 }, 14));
  assert.equal(retry[0].promptKey, "ses_1:msg_p");
});

test("derived-signal isolation: no prompt, no record and no lifecycle advance", () => {
  const c = createCorrelator();
  assert.deepEqual(c.ingest(ev("collector.conflict", { signal: "conflict" }, 1)), []);
  assert.equal(c.snapshot().prompts, 0);

  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  assert.deepEqual(c.ingest(ev("collector.out_of_order", { signal: "out_of_order" }, 11)), []);
  assert.equal(c.snapshot().prompts, 1);

  const binding = c.ingest(step("msg_1", 12));
  assert.equal(binding[0].status, "ambiguous");
  assert.equal(binding[0].confidence, "low");
  assert.equal(binding[0].basis, "degraded_ordering");
  assert.equal(binding[0].promptKey, "ses_1:msg_p");
});

test("interruption does not close the turn; only idle does", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p1", "steer", 10));
  c.ingest(step("msg_1", 11));
  const interrupted = c.ingest(ev("session.execution.interrupted", { reason: "user" }, 12));
  assert.equal(interrupted[0].status, "INTERRUPTED");
  assert.equal(interrupted[0].basis, "execution_interrupted:user");

  const steered = c.ingest(prompt("ses_1", "msg_p2", "steer", 13));
  assert.equal(steered[0].status, "ACTIVE");
  const binding = c.ingest(step("msg_2", 14));
  assert.equal(binding[0].status, "bound");
  assert.equal(binding[0].promptKey, "ses_1:msg_p2");

  const idle = c.ingest(ev("session.idle", {}, 15));
  assert.deepEqual(statuses(idle), ["COMPLETED"]);
  assert.equal(idle[0].basis, "idle_unconfirmed");
  assert.equal(idle[0].confidence, "medium");
});

test("idle preserves queued prompts for the next turn", () => {
  const c = createCorrelator();
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  c.ingest(prompt("ses_1", "msg_q", "queue", 11));
  c.ingest(ev("session.idle", {}, 12));
  assert.equal(c.snapshot().queued, 1);
  const promoted = c.ingest(ev("session.execution.started", {}, 13));
  assert.equal(promoted[0].promptKey, "ses_1:msg_q");
});

test("age cap is computed from created values and emits explicit EXPIRED", () => {
  const c = createCorrelator({ maxAgeMs: 100 });
  c.ingest(prompt("ses_1", "msg_p", "steer", 10));
  assert.equal(c.ingest(step("msg_1", 20))[0].status, "bound");
  const expired = c.ingest(ev("session.step.ended", { assistantMessageID: "msg_1" }, 200));
  assert.equal(expired[0].kind, "expiry");
  assert.equal(expired[0].status, "EXPIRED");
  assert.equal(expired[0].basis, "age_cap");
  assert.equal(c.snapshot().expired, 1);
});

test("candidate arrays are capped with an explicit truncation marker", () => {
  const c = createCorrelator({ maxCandidates: 2 });
  c.ingest(prompt("ses_1", "msg_p1", "steer", 10));
  c.ingest(prompt("ses_1", "msg_p2", "steer", 11));
  c.ingest(prompt("ses_1", "msg_p3", "steer", 12));
  const binding = c.ingest(step("msg_1", 13));
  assert.deepEqual(binding[0].candidates, ["ses_1:msg_p1", "ses_1:msg_p2"]);
  assert.equal(binding[0].candidatesTruncated, true);
  assert.equal(binding[0].promptKey, null);
});

test("bounded state emits EXPIRED instead of silently discarding", () => {
  const sessions = createCorrelator({ maxSessions: 1 });
  sessions.ingest(prompt("ses_1", "msg_a", "steer", 10));
  const evicted = sessions.ingest(prompt("ses_2", "msg_b", "steer", 11));
  assert.ok(evicted.some((record) => record.kind === "expiry" && record.basis === "session_cap_eviction"));
  assert.equal(sessions.snapshot().sessions, 1);

  const prompts = createCorrelator({ maxPromptsPerSession: 1 });
  prompts.ingest(prompt("ses_1", "msg_a", "steer", 10));
  const promptEvicted = prompts.ingest(prompt("ses_1", "msg_b", "steer", 11));
  assert.ok(promptEvicted.some((record) => record.basis === "prompt_cap_eviction"));

  const queue = createCorrelator({ maxQueuePerSession: 1 });
  queue.ingest(prompt("ses_1", "msg_a", "queue", 10));
  const queueEvicted = queue.ingest(prompt("ses_1", "msg_b", "queue", 11));
  assert.ok(queueEvicted.some((record) => record.basis === "queue_cap_eviction"));
  assert.equal(queue.snapshot().queued, 1);

  const bindings = createCorrelator({ maxBindingsPerSession: 1 });
  bindings.ingest(prompt("ses_1", "msg_p", "steer", 10));
  bindings.ingest(step("msg_1", 11));
  const bindingEvicted = bindings.ingest(step("msg_2", 12));
  assert.ok(bindingEvicted.some((record) => record.basis === "binding_cap_eviction"));
  assert.equal(bindings.snapshot().bindings, 1);
});
