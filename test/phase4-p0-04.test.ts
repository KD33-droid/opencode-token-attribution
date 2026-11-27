import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import { createToolCorrelator, type ToolCallRecord, type ToolHookPayload } from "../src/tools/index.ts";

function hook(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    phase: "before",
    sessionID: "ses_1",
    assistantMessageID: "msg_1",
    callID: "call_done",
    toolName: "shell",
    codemode: false,
    ordinal: 1,
    ...overrides,
  };
}

interface EventOptions {
  seq?: number;
  id?: string;
  created?: number;
  aggregateID?: string;
}

function event(eventType: string, data: Record<string, unknown> = {}, options: EventOptions = {}): NormalizedEvent {
  const sessionID = typeof data.sessionID === "string" ? data.sessionID : "ses_1";
  return {
    eventType,
    eventID: options.id ?? `evt_${eventType}_${options.seq ?? options.created ?? "x"}`,
    created: options.created ?? 0,
    ...(options.seq === undefined ? {} : {
      durable: {
        aggregateID: options.aggregateID ?? "agg_1",
        seq: options.seq,
        version: 2,
      },
    }),
    sessionID,
    data: { sessionID, assistantMessageID: "msg_1", callID: "call_1", ...data } as unknown as SafeEventData,
  };
}

function unrelatedLater(seq: number, created = 1000): NormalizedEvent {
  return event("session.tool.called", {
    sessionID: "ses_1",
    assistantMessageID: "msg_2",
    callID: "call_open",
    executed: true,
  }, { seq, created });
}

function byCall(records: ToolCallRecord[], callID: string): ToolCallRecord {
  const record = records.find((item) => item.callID === callID);
  assert.ok(record, `missing record for ${callID}`);
  return record;
}

test("F4A-P0-04-1: completed call survives an unrelated later created (original repro)", () => {
  const c = createToolCorrelator({ maxAgeMs: 100 });
  c.ingestHook(hook({ ordinal: 1, created: 0 }));
  const [done] = c.ingestHook(hook({ phase: "after", status: "completed", ordinal: 2, created: 0 }));
  assert.equal(done.lifecycle, "COMPLETED_LIFECYCLE");

  c.ingestEvent(unrelatedLater(1));

  const retained = byCall(c.listCalls(), "call_done");
  assert.equal(retained.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(retained.semanticOutcome, "lifecycle_completed_unknown");
  assert.ok(!retained.reason?.includes("EXPIRED"));
  assert.ok(!retained.evidence.includes("expired"));
  assert.equal(c.snapshot().expired, 0);
  assert.equal(c.snapshot().calls, 2);

  const flushed = c.finalize();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].callID, "call_open");
  assert.equal(flushed[0].lifecycle, "MISSING_AFTER");
  assert.equal(byCall(c.listCalls(), "call_done").lifecycle, "COMPLETED_LIFECYCLE");
});

test("F4A-P0-04-2: failed, unknown-tool-failed and interrupted calls are retained", () => {
  const failed = createToolCorrelator({ maxAgeMs: 100 });
  failed.ingestHook(hook({ ordinal: 1, created: 0 }));
  failed.ingestHook(hook({ phase: "after", status: "error", ordinal: 2, created: 0 }));
  failed.ingestEvent(unrelatedLater(1));
  assert.equal(byCall(failed.listCalls(), "call_done").lifecycle, "FAILED_LIFECYCLE");
  assert.equal(failed.snapshot().expired, 0);

  const unknown = createToolCorrelator({ maxAgeMs: 100 });
  unknown.ingestHook(hook({ ordinal: 1, created: 0 }));
  const [unknownFailed] = unknown.ingestEvent(event("session.tool.failed", {
    callID: "call_done",
    executed: false,
    error: { type: "unknown_tool" },
  }, { seq: 1, created: 0 }));
  assert.equal(unknownFailed.lifecycle, "UNKNOWN_TOOL_FAILED");
  unknown.ingestEvent(unrelatedLater(2));
  assert.equal(byCall(unknown.listCalls(), "call_done").lifecycle, "UNKNOWN_TOOL_FAILED");
  assert.equal(unknown.snapshot().expired, 0);

  const interrupted = createToolCorrelator({ maxAgeMs: 100 });
  interrupted.ingestHook(hook({ ordinal: 1, created: 0 }));
  const [interruptedRecord] = interrupted.ingestEvent(event(
    "session.execution.interrupted", { reason: "user" }, { seq: 1, created: 0 },
  ));
  assert.equal(interruptedRecord.lifecycle, "INTERRUPTED");
  interrupted.ingestEvent(unrelatedLater(2));
  assert.equal(byCall(interrupted.listCalls(), "call_done").lifecycle, "INTERRUPTED");
  assert.equal(interrupted.snapshot().expired, 0);
});

test("F4A-P0-04-3: age reference is per session, not global", () => {
  const c = createToolCorrelator({ maxAgeMs: 100 });
  c.ingestEvent(event("session.tool.called", {
    sessionID: "ses_a", assistantMessageID: "msg_a", callID: "call_a", executed: true,
  }, { seq: 1, created: 0 }));
  c.ingestEvent(event("session.tool.called", {
    sessionID: "ses_b", assistantMessageID: "msg_b", callID: "call_b", executed: true,
  }, { seq: 2, created: 1000 }));

  assert.equal(byCall(c.listCalls(), "call_a").lifecycle, "RUNNING");
  assert.equal(c.snapshot().expired, 0);
  assert.equal(c.snapshot().calls, 2);
});

test("F4A-P0-04-4: same-session open call still ages out with strict boundary", () => {
  const c = createToolCorrelator({ maxAgeMs: 100 });
  c.ingestEvent(event("session.tool.called", {
    sessionID: "ses_1", assistantMessageID: "msg_1", callID: "call_1", executed: true,
  }, { seq: 1, created: 0 }));
  const records = c.ingestEvent(event("session.tool.called", {
    sessionID: "ses_1", assistantMessageID: "msg_2", callID: "call_2", executed: true,
  }, { seq: 2, created: 1000 }));

  const expiredRecord = byCall(records, "call_1");
  assert.equal(expiredRecord.lifecycle, "MISSING_AFTER");
  assert.equal(expiredRecord.reason, "EXPIRED:age_cap");
  assert.equal(c.snapshot().expired, 1);
  assert.equal(c.snapshot().evicted, 0);
  assert.ok(!c.listCalls().some((item) => item.callID === "call_1"));

  // Exact boundary (1000 - 900 === 100) must not expire.
  const boundary = createToolCorrelator({ maxAgeMs: 100 });
  boundary.ingestEvent(event("session.tool.called", {
    sessionID: "ses_1", assistantMessageID: "msg_1", callID: "call_1", executed: true,
  }, { seq: 1, created: 900 }));
  boundary.ingestEvent(unrelatedLater(2, 1000));
  assert.equal(boundary.snapshot().expired, 0);
});

test("F4A-P0-04-5: capacity eviction preserves lifecycle and uses a separate counter", () => {
  const c = createToolCorrelator({ maxCalls: 2 });
  c.ingestHook(hook({ callID: "call_done", ordinal: 1, created: 0 }));
  c.ingestHook(hook({ callID: "call_done", phase: "after", status: "completed", ordinal: 2, created: 0 }));
  c.ingestHook(hook({ callID: "call_other", ordinal: 3, created: 0 }));
  const records = c.ingestHook(hook({ callID: "call_third", ordinal: 4, created: 0 }));

  const evictedRecord = byCall(records, "call_done");
  assert.equal(evictedRecord.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(evictedRecord.semanticOutcome, "lifecycle_completed_unknown");
  assert.equal(evictedRecord.evicted, true);
  assert.ok(evictedRecord.reason?.includes("EVICTED:call_cap_eviction"));
  assert.ok(!evictedRecord.reason?.includes("EXPIRED"));
  assert.ok(evictedRecord.evidence.includes("evicted"));
  assert.ok(evictedRecord.evidence.includes("call_cap_eviction"));
  assert.equal(c.snapshot().evicted, 1);
  assert.equal(c.snapshot().expired, 0);
  assert.equal(c.snapshot().calls, 2);
  assert.ok(!c.listCalls().some((item) => item.callID === "call_done"));
});

test("F4A-P0-04-6: terminal retention is independent of unrelated event arrival order", () => {
  function retainedAfter(order: number[]): ToolCallRecord {
    const c = createToolCorrelator({ maxAgeMs: 100 });
    c.ingestHook(hook({ ordinal: 1, created: 0 }));
    c.ingestHook(hook({ phase: "after", status: "completed", ordinal: 2, created: 0 }));
    for (const created of order) {
      // Out-of-scope events advance only the per-session age reference.
      c.ingestEvent(event("session.idle", { sessionID: "ses_1" }, { id: `idle_${created}`, created }));
    }
    // Triggers checkAge with the final reference of 1000.
    c.ingestEvent(unrelatedLater(1, 1000));
    assert.equal(c.snapshot().expired, 0);
    assert.equal(c.snapshot().calls, 2);
    return byCall(c.listCalls(), "call_done");
  }

  assert.deepEqual(retainedAfter([100, 500, 1000]), retainedAfter([1000, 500, 100]));
});
