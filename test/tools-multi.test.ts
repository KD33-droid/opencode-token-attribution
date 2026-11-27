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

/** Planned main-integration eligibility guard for Code Mode nested calls. */
function eligibleOf(call: ToolCallRecord): boolean {
  return call.codemodeConfirmed ? !call.codemode : false;
}

test("MT-01/03/14: distinct native IDs survive interleaved arrival with identical tool names", () => {
  const definitions = [
    { id: "call_a", ordinal: 1, name: "shell" },
    { id: "call_b", ordinal: 2, name: "shell" },
    { id: "call_c", ordinal: 3, name: "shell" },
  ];
  const run = (order: typeof definitions) => {
    const c = createToolCorrelator();
    for (const item of order) {
      c.ingestHook(before({ callID: item.id, ordinal: item.ordinal, toolName: item.name }));
    }
    for (const item of [...order].reverse()) {
      c.ingestEvent(ev("session.tool.called", { callID: item.id }, { seq: item.ordinal }));
    }
    for (const item of order) {
      c.ingestEvent(ev("session.tool.success", { callID: item.id }, { seq: item.ordinal + 10 }));
    }
    const rows = c.listCalls().map((record) => ({
      callID: record.callID,
      toolName: record.toolName,
      lifecycle: record.lifecycle,
      semanticOutcome: record.semanticOutcome,
    }));
    rows.sort((a, b) => a.callID.localeCompare(b.callID));
    assert.equal(c.snapshot().calls, 3);
    assert.deepEqual(c.finalize(), []);
    return rows;
  };
  const forward = run(definitions);
  const reversed = run([...definitions].reverse());
  assert.deepEqual(forward, reversed);
  assert.deepEqual(forward.map((row) => row.callID), ["call_a", "call_b", "call_c"]);
  for (const row of forward) {
    assert.equal(row.toolName, "shell");
    assert.equal(row.lifecycle, "COMPLETED_LIFECYCLE");
  }
});

test("MT-05: duplicate callID canonical is the lowest startedOrdinal, not arrival order", () => {
  const run = (order: Array<[number, string]>) => {
    const c = createToolCorrelator();
    for (const [ordinal, toolName] of order) {
      c.ingestHook(before({ callID: "call_dup", ordinal, toolName }));
    }
    return c;
  };
  const lateFirst = run([[10, "shell"], [5, "glob"]]);
  const earlyFirst = run([[5, "glob"], [10, "shell"]]);
  for (const c of [lateFirst, earlyFirst]) {
    const calls = c.listCalls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].startedOrdinal, 5);
    assert.equal(calls[0].toolName, "glob");
    assert.equal(calls[0].key.split("\u0000")[2], "call_dup"); // native identity preserved
    assert.ok(calls[0].evidence.includes("conflict:duplicate_call_id_conflict"));
    assert.ok(calls[0].reason?.includes("duplicate_call_id_conflict"));
    assert.equal(c.snapshot().calls, 1);
    assert.ok(c.snapshot().conflicts >= 1);
  }
});

test("MT-05b: a second durable input.started is an explicit duplicate-callID conflict", () => {
  const c = createToolCorrelator();
  const [first] = c.ingestEvent(ev("session.tool.input.started", {
    callID: "call_dup", name: "shell",
  }, { seq: 1 }));
  assert.equal(first.toolName, "shell");
  const [second] = c.ingestEvent(ev("session.tool.input.started", {
    callID: "call_dup", name: "glob",
  }, { seq: 2 }));
  assert.equal(second.toolName, "shell"); // canonical stays deterministic
  assert.ok(second.evidence.includes("conflict:duplicate_call_id_conflict"));
  assert.ok(second.reason?.includes("duplicate_call_id_conflict"));
  assert.equal(c.snapshot().calls, 1);
  assert.ok(c.snapshot().conflicts >= 1);
});

test("MT-07: a late terminal for an earlier call survives another call's higher seq", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ callID: "call_a", ordinal: 1 }));
  c.ingestEvent(ev("session.tool.called", { callID: "call_a" }, { seq: 2 }));
  c.ingestHook(before({ callID: "call_b", ordinal: 3 }));
  c.ingestEvent(ev("session.tool.called", { callID: "call_b" }, { seq: 4 }));
  const [bDone] = c.ingestEvent(ev("session.tool.success", { callID: "call_b" }, { seq: 5 }));
  assert.equal(bDone.lifecycle, "COMPLETED_LIFECYCLE");

  // seq 3 is lower than call_b's seq 5, but higher than call_a's own seq 2.
  // The old session-wide aggregateMax guard silently suppressed this record.
  const [aDone] = c.ingestEvent(ev("session.tool.success", { callID: "call_a" }, { seq: 3 }));
  assert.equal(aDone.callID, "call_a");
  assert.equal(aDone.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(aDone.semanticOutcome, "lifecycle_completed_unknown");
  assert.deepEqual(aDone.durable, { aggregateID: "agg_1", seq: 3, version: 2 });
  assert.equal(aDone.corrections, 0); // not stale relative to its own call

  const calls = c.listCalls();
  assert.equal(calls.length, 2);
  assert.equal(byCall(calls, "call_a").lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(byCall(calls, "call_b").lifecycle, "COMPLETED_LIFECYCLE");
  assert.deepEqual(c.finalize(), []);
});

test("MT-07b: lower unseen seq emits a correction and upgrades only higher-precedence terminals", () => {
  const upgrade = createToolCorrelator();
  upgrade.ingestEvent(ev("session.tool.called", { callID: "call_a" }, { seq: 1 }));
  upgrade.ingestEvent(ev("session.tool.success", { callID: "call_a" }, { seq: 10 }));
  const [lateFailed] = upgrade.ingestEvent(ev("session.tool.failed", { callID: "call_a" }, { seq: 7 }));
  assert.equal(lateFailed.lifecycle, "FAILED_LIFECYCLE");
  assert.equal(lateFailed.semanticOutcome, "durable_failed");
  assert.ok(lateFailed.evidence.some((item) => item.startsWith("correction:out_of_order")));
  assert.deepEqual(lateFailed.durable, { aggregateID: "agg_1", seq: 10, version: 2 });

  const noDowngrade = createToolCorrelator();
  noDowngrade.ingestEvent(ev("session.tool.called", { callID: "call_b" }, { seq: 1 }));
  noDowngrade.ingestEvent(ev("session.tool.failed", { callID: "call_b" }, { seq: 9 }));
  const [lateSuccess] = noDowngrade.ingestEvent(ev("session.tool.success", { callID: "call_b" }, { seq: 4 }));
  assert.equal(lateSuccess.lifecycle, "FAILED_LIFECYCLE");
  assert.deepEqual(lateSuccess.durable, { aggregateID: "agg_1", seq: 9, version: 2 });
  assert.ok(lateSuccess.evidence.some((item) => item.startsWith("correction:out_of_order")));
});

test("MT-06: duplicate (aggregateID,seq,type) durable records are deduplicated", () => {
  const c = createToolCorrelator();
  const event = ev("session.tool.success", { callID: "call_x" }, { seq: 1 });
  assert.equal(c.ingestEvent(event).length, 1);
  assert.deepEqual(c.ingestEvent({ ...event, eventID: "evt_other" }), []);
  assert.deepEqual(c.ingestEvent(event), []);
  assert.equal(c.snapshot().calls, 1);
  assert.equal(c.snapshot().corrections, 0);
});

test("CM-05: codemodeConfirmed is set only by a valid hook payload", () => {
  const c = createToolCorrelator();
  const [durableFirst] = c.ingestEvent(ev("session.tool.called", { callID: "call_nested" }, { seq: 1 }));
  assert.equal(durableFirst.codemode, false);
  assert.equal(durableFirst.codemodeConfirmed, false);
  assert.equal(eligibleOf(durableFirst), false);

  const invalid = {
    ...before({ callID: "call_nested", ordinal: 2 }),
    codemode: "false",
  } as unknown as ToolHookPayload;
  assert.deepEqual(c.ingestHook(invalid), []);
  assert.equal(byCall(c.listCalls(), "call_nested").codemodeConfirmed, false);

  const [confirmed] = c.ingestHook(before({ callID: "call_nested", ordinal: 3, codemode: false }));
  assert.equal(confirmed.codemodeConfirmed, true);
  assert.equal(eligibleOf(confirmed), true);

  const [nested] = c.ingestHook(before({ callID: "call_inner", ordinal: 4, codemode: true }));
  assert.equal(nested.codemodeConfirmed, true);
  assert.equal(eligibleOf(nested), false);
});

test("CM-05b: a durable-first call with a dropped hook stays ineligible after terminal", () => {
  const c = createToolCorrelator();
  const [terminal] = c.ingestEvent(ev("session.tool.success", { callID: "call_no_hook" }, { seq: 1 }));
  assert.equal(terminal.lifecycle, "COMPLETED_LIFECYCLE");
  assert.equal(terminal.codemodeConfirmed, false);
  assert.equal(eligibleOf(byCall(c.listCalls(), "call_no_hook")), false);
});

test("MT-15: multi-call records retain only structural facts, never content", () => {
  const c = createToolCorrelator();
  c.ingestHook(before({ callID: "call_a", toolName: "shell", namespaceRaw: "mcp_srv" }));
  c.ingestEvent(ev("session.tool.failed", {
    callID: "call_b",
    input: { command: "SENTINEL_CMD" },
    error: { type: "tool_error", message: "SENTINEL_ERR", stack: "SENTINEL_STACK" },
    metadata: { apiKey: "SENTINEL_KEY" },
  }, { seq: 1 }));
  const serialized = JSON.stringify(c.listCalls());
  for (const forbidden of ["SENTINEL", "command", "apiKey", "stack", "message"]) {
    assert.ok(!serialized.includes(forbidden), `forbidden content leaked: ${forbidden}`);
  }
  assert.equal(c.snapshot().calls, 2);
});
