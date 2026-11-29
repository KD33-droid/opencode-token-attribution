import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import { createToolCorrelator, type ToolCallRecord, type ToolHookPayload } from "../src/tools/index.ts";

function before(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    phase: "before",
    sessionID: "ses_1",
    assistantMessageID: "msg_1",
    callID: "call_1",
    toolName: "shell",
    codemode: false,
    ordinal: 1,
    ...overrides,
  };
}

function after(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    ...before({ ordinal: 3 }),
    phase: "after",
    status: "completed",
    ...overrides,
  };
}

interface EventOptions {
  seq?: number;
  aggregateID?: string;
  id?: string;
  created?: number;
  version?: number;
}

function ev(eventType: string, data: Record<string, unknown> = {}, options: EventOptions = {}): NormalizedEvent {
  const sessionID = typeof data.sessionID === "string" ? data.sessionID : "ses_1";
  return {
    eventType,
    eventID: options.id ?? `evt_${eventType}_${options.seq ?? "x"}`,
    created: options.created ?? 1,
    ...(options.seq === undefined ? {} : {
      durable: {
        aggregateID: options.aggregateID ?? "agg_1",
        seq: options.seq,
        version: options.version ?? 2,
      },
    }),
    sessionID,
    data: { sessionID, assistantMessageID: "msg_1", callID: "call_1", ...data } as unknown as SafeEventData,
  };
}

function byCall(records: ToolCallRecord[], callID: string): ToolCallRecord {
  const record = records.find((item) => item.callID === callID);
  assert.ok(record, `missing record for ${callID}`);
  return record;
}

test("1: successful lifecycle merges hook and durable channels", () => {
  const c = createToolCorrelator();
  const [started] = c.ingestHook(before({ ordinal: 1 }));
  assert.equal(started.lifecycle, "BEFORE_ONLY");
  assert.equal(started.semanticOutcome, "unavailable");
  assert.equal(started.startedOrdinal, 1);
  assert.deepEqual(started.key.split("\u0000"), ["ses_1", "msg_1", "call_1"]);

  const [running] = c.ingestEvent(ev("session.tool.called", { executed: true }, { seq: 1 }));
  assert.equal(running.lifecycle, "RUNNING");
  assert.equal(running.semanticOutcome, "unavailable");
  assert.ok(running.evidence.includes("durable.called"));

  const [hookDone] = c.ingestHook(after({ status: "completed", ordinal: 3 }));
  assert.equal(hookDone.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(hookDone.semanticOutcome, "lifecycle_completed_unknown");
  assert.equal(hookDone.endedOrdinal, 3);

  const [durableDone] = c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 2 }));
  assert.equal(durableDone.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(durableDone.semanticOutcome, "lifecycle_completed_unknown");
  assert.equal(durableDone.confidence, "high");
  assert.deepEqual(durableDone.durable, { aggregateID: "agg_1", seq: 2, version: 2 });
  assert.ok(durableDone.evidence.includes("durable.success"));
  assert.deepEqual(c.snapshot(), {
    calls: 1, completed: 1, failed: 0, beforeOnly: 0,
    corrections: 0, conflicts: 0, expired: 0, evicted: 0,
  });
  assert.deepEqual(c.finalize(), []);
});

test("2: non-zero exit compatibility stays lifecycle-completed with unknown semantics", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  const [hookDone] = c.ingestHook(after({ status: "completed", ordinal: 2 }));
  const [durableDone] = c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 1 }));
  for (const record of [hookDone, durableDone]) {
    assert.equal(record.lifecycle, "COMPLETED_LIFECYCLE");
    assert.equal(record.semanticOutcome, "lifecycle_completed_unknown");
    assert.ok(!JSON.stringify(record).includes("durable_failed"));
    assert.ok(!JSON.stringify(record).includes("hook_error"));
  }
});

test("2b: executed:false on a completed call does not assert a failure", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  const [called] = c.ingestEvent(ev("session.tool.called", { executed: false }, { seq: 1 }));
  assert.ok(called.evidence.includes("durable.called.executed_false"));
  assert.equal(called.lifecycle, "RUNNING");
  const [done] = c.ingestHook(after({ status: "completed", ordinal: 2 }));
  assert.equal(done.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(done.semanticOutcome, "lifecycle_completed_unknown");
  assert.ok(!JSON.stringify(done).includes("hook_error"));
  assert.ok(!JSON.stringify(done).includes("durable_failed"));
});

test("3: before-only plus durable failure is UNKNOWN_TOOL_FAILED", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  const [failed] = c.ingestEvent(ev("session.tool.failed", {
    executed: false,
    error: { type: "unknown_tool", message: "SENTINEL_ERR" },
  }, { seq: 1 }));
  assert.equal(failed.lifecycle, "UNKNOWN_TOOL_FAILED");
  assert.equal(failed.semanticOutcome, "durable_failed");
  assert.ok(failed.reason?.includes("before_only_durable_failed"));
  assert.ok(!JSON.stringify(failed).includes("SENTINEL"));
  assert.equal(c.snapshot().failed, 1);
});

test("4: missing after is explicit at finalize and upgradable by a late durable event", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  c.ingestEvent(ev("session.tool.called", { executed: true }, { seq: 1 }));
  const flushed = c.finalize();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].lifecycle, "MISSING_AFTER");
  assert.equal(flushed[0].semanticOutcome, "unavailable");
  assert.ok(flushed[0].evidence.includes("finalize"));
  assert.equal(flushed[0].reason, "finalize_flush_no_terminal");
  assert.deepEqual(c.finalize(), []); // idempotent

  const [late] = c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 2 }));
  assert.equal(late.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(late.corrections, 1);
  assert.equal(c.snapshot().corrections, 1);
  assert.deepEqual(c.finalize(), []);
});

test("5: durable failed outranks after completed and records a conflict", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  c.ingestHook(after({ status: "completed", ordinal: 2 }));
  const [failed] = c.ingestEvent(ev("session.tool.failed", { executed: false }, { seq: 1 }));
  assert.equal(failed.lifecycle, "FAILED_LIFECYCLE");
  assert.equal(failed.semanticOutcome, "durable_failed");
  assert.ok(failed.evidence.includes("conflict:hook_durable_disagree"));
  assert.equal(failed.confidence, "low");
  assert.equal(c.snapshot().conflicts, 1);
});

test("5b: after error outranks durable success and carries hook_error semantics", () => {
  const c = createToolCorrelator();
  c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 1 }));
  const [errored] = c.ingestHook(after({ status: "error", ordinal: 2 }));
  assert.equal(errored.lifecycle, "FAILED_LIFECYCLE");
  assert.equal(errored.semanticOutcome, "hook_error");
  assert.equal(c.snapshot().conflicts, 1);
});

test("6: duplicate hook and durable observations are no-ops", () => {
  const c = createToolCorrelator();
  assert.equal(c.ingestHook(before()).length, 1);
  assert.deepEqual(c.ingestHook(before()), []);

  const event = ev("session.tool.called", { executed: true }, { seq: 1 });
  assert.equal(c.ingestEvent(event).length, 1);
  assert.deepEqual(c.ingestEvent(event), []);
  assert.deepEqual(c.ingestEvent({ ...event, eventID: "evt_other" }), []);

  assert.equal(c.ingestHook(after({ status: "completed", ordinal: 4 })).length, 1);
  assert.deepEqual(c.ingestHook(after({ status: "completed", ordinal: 4 })), []);
  assert.deepEqual(c.snapshot(), {
    calls: 1, completed: 1, failed: 0, beforeOnly: 0,
    corrections: 0, conflicts: 0, expired: 0, evicted: 0,
  });
});

test("6b: changed after status is an additive conflict; first status stays authoritative", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  c.ingestHook(after({ status: "completed", ordinal: 2 }));
  const [changed] = c.ingestHook(after({ status: "error", ordinal: 3 }));
  assert.equal(changed.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(changed.semanticOutcome, "lifecycle_completed_unknown");
  assert.ok(changed.evidence.includes("conflict:hook_status_change"));
  assert.equal(c.snapshot().conflicts, 1);
});

test("7: a second start under one callID is an explicit duplicate-ID conflict", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ toolName: "shell", namespaceRaw: "ns_a" }));
  const [conflicted] = c.ingestHook(before({ toolName: "other", namespaceRaw: "ns_b", ordinal: 2 }));
  assert.equal(conflicted.toolName, "shell"); // canonical keeps the lowest ordinal
  assert.equal(conflicted.namespaceRaw, "ns_a");
  assert.ok(conflicted.evidence.includes("conflict:duplicate_call_id_conflict"));
  assert.ok(conflicted.reason?.includes("duplicate_call_id_conflict"));
  assert.ok(conflicted.evidence.includes("conflict:tool_name_change"));
  assert.ok(conflicted.evidence.includes("conflict:namespace_change"));
  assert.equal(c.snapshot().calls, 1);
  assert.equal(c.snapshot().conflicts, 3);

  const d = createToolCorrelator();
  d.ingestEvent(ev("session.tool.input.started", { name: "shell" }, { seq: 1 }));
  const [fromHook] = d.ingestHook(before({ toolName: "renamed" }));
  assert.equal(fromHook.toolName, "shell");
  assert.equal(d.snapshot().conflicts, 1);
});

test("8: lower unseen durable seq is a correction and can upgrade this call's terminal", () => {
  const c = createToolCorrelator();
  c.ingestEvent(ev("session.tool.called", { executed: true }, { seq: 1 }));
  const [success] = c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 5 }));
  assert.equal(success.lifecycle, "COMPLETED_LIFECYCLE");
  const [late] = c.ingestEvent(ev("session.tool.failed", { executed: false }, { seq: 3 }));
  assert.equal(late.lifecycle, "FAILED_LIFECYCLE");
  assert.equal(late.semanticOutcome, "durable_failed");
  assert.deepEqual(late.durable, { aggregateID: "agg_1", seq: 5, version: 2 }); // highest-seq marker
  assert.ok(late.evidence.some((item) => item.startsWith("correction:out_of_order")));
  assert.equal(c.snapshot().corrections, 2); // supersede correction + out-of-order correction
  assert.equal(c.snapshot().conflicts, 0);
});

test("8b: stale lower-seq terminal cannot downgrade an accepted higher-precedence terminal", () => {
  const c = createToolCorrelator();
  c.ingestEvent(ev("session.tool.called", { executed: true }, { seq: 1 }));
  c.ingestEvent(ev("session.tool.failed", { executed: false }, { seq: 9 }));
  const [late] = c.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 4 }));
  assert.equal(late.lifecycle, "FAILED_LIFECYCLE");
  assert.equal(late.semanticOutcome, "durable_failed");
  assert.deepEqual(late.durable, { aggregateID: "agg_1", seq: 9, version: 2 });
  assert.ok(late.evidence.some((item) => item.startsWith("correction:out_of_order")));
});

test("9: retry with reused assistantMessageID adds attempt metadata only", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  const retry = () => ev("session.retry.scheduled", {
    assistantMessageID: "msg_1", attempt: 2, at: 100,
    error: { type: "tool_error", message: "SENTINEL_RETRY" },
  }, { seq: 4 });
  const [first] = c.ingestEvent(retry());
  assert.equal(first.attempt, 2);
  assert.equal(first.lifecycle, "BEFORE_ONLY");
  assert.ok(first.evidence.includes("retry.scheduled"));
  assert.ok(!JSON.stringify(first).includes("SENTINEL"));
  assert.deepEqual(c.ingestEvent(retry()), []); // duplicate retry
  assert.equal(c.snapshot().calls, 1);

  const [higher] = c.ingestEvent(ev("session.retry.scheduled", { attempt: 3 }, { seq: 5 }));
  assert.equal(higher.attempt, 3);
  const [lower] = c.ingestEvent(ev("session.retry.scheduled", { attempt: 4 }, { seq: 2 }));
  assert.equal(lower.attempt, 3); // stale attempt cannot overwrite
  assert.ok(lower.evidence.includes("correction:out_of_order:retry"));
  assert.equal(c.snapshot().calls, 1);
});

test("10: bounded call cap evicts explicitly while preserving lifecycle", () => {
  const c = createToolCorrelator({ maxCalls: 2 });
  c.ingestHook(before({ callID: "call_1", ordinal: 1 }));
  c.ingestHook(before({ callID: "call_2", ordinal: 2 }));
  const records = c.ingestHook(before({ callID: "call_3", ordinal: 3 }));
  assert.equal(records.length, 2);
  const evicted = byCall(records, "call_1");
  assert.equal(evicted.lifecycle, "BEFORE_ONLY"); // no downgrade to MISSING_AFTER
  assert.equal(evicted.semanticOutcome, "unavailable");
  assert.equal(evicted.evicted, true);
  assert.ok(evicted.reason?.includes("EVICTED:call_cap_eviction"));
  assert.ok(!evicted.reason?.includes("EXPIRED"));
  assert.ok(evicted.evidence.includes("evicted"));
  assert.ok(evicted.evidence.includes("call_cap_eviction"));
  assert.equal(byCall(records, "call_3").callID, "call_3");
  assert.equal(c.snapshot().calls, 2);
  assert.equal(c.snapshot().expired, 0);
  assert.equal(c.snapshot().evicted, 1);
  assert.equal(c.snapshot().corrections, 1);
  assert.ok(!c.listCalls().some((item) => item.callID === "call_1"));
});

test("10b: age cap uses projected created values only", () => {
  const c = createToolCorrelator({ maxAgeMs: 100 });
  c.ingestEvent(ev("session.tool.called", { callID: "call_1" }, { seq: 1, created: 0 }));
  const records = c.ingestEvent(ev("session.tool.called", { callID: "call_2" }, { seq: 2, created: 1000 }));
  const expired = byCall(records, "call_1");
  assert.equal(expired.reason, "EXPIRED:age_cap");
  assert.equal(expired.lifecycle, "MISSING_AFTER");
  assert.equal(c.snapshot().expired, 1);
  assert.equal(c.snapshot().calls, 1);
});

test("11: interruption marks only open calls and finalize stays idempotent", () => {
  const c = createToolCorrelator();
  c.ingestHook(before());
  const [interrupted] = c.ingestEvent(ev("session.execution.interrupted", { reason: "user" }, { seq: 1 }));
  assert.equal(interrupted.lifecycle, "INTERRUPTED");
  assert.equal(interrupted.semanticOutcome, "interrupted");
  assert.ok(interrupted.evidence.includes("execution.interrupted:user"));
  assert.deepEqual(c.ingestEvent(ev("session.execution.interrupted", { reason: "user" }, { seq: 1 })), []);
  assert.deepEqual(c.finalize(), []);

  const d = createToolCorrelator();
  d.ingestEvent(ev("session.tool.success", { executed: true }, { seq: 1 }));
  const [afterTerminal] = d.ingestEvent(ev("session.execution.interrupted", { reason: "shutdown" }, { seq: 2 }));
  assert.equal(afterTerminal.lifecycle, "COMPLETED_LIFECYCLE");

  // INTERRUPTED is terminal: a later per-session reference never ages it out.
  const e = createToolCorrelator({ maxAgeMs: 100 });
  e.ingestHook(before({ created: 0 }));
  const [interruptedLater] = e.ingestEvent(ev("session.execution.interrupted", { reason: "user" }, { seq: 1, created: 1000 }));
  assert.equal(interruptedLater.lifecycle, "INTERRUPTED");
  assert.equal(byCall(e.listCalls(), "call_1").lifecycle, "INTERRUPTED");
  assert.equal(e.snapshot().expired, 0);
});

test("12: records never retain raw arguments, results, errors, metadata or content", () => {
  const c = createToolCorrelator();
  const [record] = c.ingestEvent(ev("session.tool.failed", {
    executed: false,
    input: { command: "SENTINEL_CMD" },
    error: { type: "tool_error", message: "SENTINEL_ERR", stack: "SENTINEL_STACK" },
    content: [{ type: "text", text: "SENTINEL_TEXT" }],
    metadata: { apiKey: "SENTINEL_KEY" },
    native: { payload: "SENTINEL_NATIVE" },
  }, { seq: 1 }));
  const serialized = JSON.stringify(record);
  for (const forbidden of ["SENTINEL", "command", "stack", "text", "apiKey", "payload", "message"]) {
    assert.ok(!serialized.includes(forbidden), `forbidden content leaked: ${forbidden}`);
  }
  assert.ok(record.evidence.includes("durable.failed.error_type:tool_error"));
});

test("13: independent native tuples never merge by tool name or callID alone", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ sessionID: "ses_1", assistantMessageID: "msg_1", callID: "call_1", ordinal: 1 }));
  c.ingestHook(before({ sessionID: "ses_1", assistantMessageID: "msg_2", callID: "call_1", ordinal: 2 }));
  c.ingestHook(before({ sessionID: "ses_2", assistantMessageID: "msg_1", callID: "call_1", ordinal: 3 }));
  assert.equal(c.snapshot().calls, 3);
  assert.equal(c.snapshot().beforeOnly, 3);
  const flushed = c.finalize();
  assert.equal(flushed.length, 3);
  assert.equal(new Set(flushed.map((item) => item.key)).size, 3);
});
