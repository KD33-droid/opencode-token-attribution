import assert from "node:assert/strict";
import test from "node:test";
import type { EvictionRecord } from "../src/report/index.ts";
import {
  createEvictionRecordStore,
  createToolCorrelator,
  evictionFinalityReasons,
  type EvictionAttribution,
  type ToolHookPayload,
} from "../src/tools/index.ts";

const NO_COUNTERS = { evicted: 0, expired: 0 };

function hook(overrides: Partial<ToolHookPayload> = {}): ToolHookPayload {
  return {
    phase: "before",
    sessionID: "ses_1",
    assistantMessageID: "msg_1",
    callID: "call_done",
    toolName: "shell",
    codemode: false,
    ordinal: 1,
    created: 0,
    ...overrides,
  };
}

test("F4C-01-01: tool:capacity with zero retained IDs is a hard loss (reproduction)", () => {
  // Status mapping (incomplete/unavailable) belongs to main; this test owns
  // the eviction channel's reasons + overlapping flag only. No attribution
  // sets are supplied: a tool: record must be hard without any overlap.
  const result = evictionFinalityReasons(
    [{ sessionID: "ses_1", callID: "call_1", basis: "tool:capacity" }],
    NO_COUNTERS,
  );
  assert.equal(result.overlapping, true);
  assert.deepEqual(result.reasons, [{ code: "tool_call_capacity_eviction", sessions: ["ses_1"] }]);
});

test("F4C-01-02: tool:age maps to tool_call_age_expiry without overlap", () => {
  const result = evictionFinalityReasons(
    [{ sessionID: "ses_2", assistantMessageID: "msg_2", basis: "tool:age" }],
    NO_COUNTERS,
  );
  assert.equal(result.overlapping, true);
  assert.deepEqual(result.reasons, [{ code: "tool_call_age_expiry", sessions: ["ses_2"] }]);
});

test("F4C-01-03: counter backstop with no records emits hard empty-session reasons", () => {
  assert.deepEqual(evictionFinalityReasons([], { evicted: 1, expired: 0 }), {
    reasons: [{ code: "tool_call_capacity_eviction", sessions: [] }],
    overlapping: true,
  });
  assert.deepEqual(evictionFinalityReasons([], { evicted: 0, expired: 1 }), {
    reasons: [{ code: "tool_call_age_expiry", sessions: [] }],
    overlapping: true,
  });
  assert.deepEqual(evictionFinalityReasons([], { evicted: 2, expired: 3 }), {
    reasons: [
      { code: "tool_call_age_expiry", sessions: [] },
      { code: "tool_call_capacity_eviction", sessions: [] },
    ],
    overlapping: true,
  });
});

test("F4C-01-04: ledger:stop_flush is always benign, even with matching IDs", () => {
  const attribution: EvictionAttribution = {
    sessionIDs: new Set(["ses_1"]),
    callIDs: new Set(["call_1"]),
    stepKeys: new Set(["step_1"]),
  };
  const result = evictionFinalityReasons(
    [{ sessionID: "ses_1", callID: "call_1", stepKey: "step_1", basis: "ledger:stop_flush" }],
    NO_COUNTERS,
    attribution,
    ["ses_1"],
  );
  assert.deepEqual(result, { reasons: [], overlapping: false });
});

test("F4C-01-05: ledger:step_cap_eviction with matching attribution is hard", () => {
  const attribution: EvictionAttribution = {
    sessionIDs: new Set(["ses_1"]),
    callIDs: new Set<string>(),
    stepKeys: new Set(["step_1"]),
  };
  const result = evictionFinalityReasons(
    [{ sessionID: "ses_1", stepKey: "step_1", basis: "ledger:step_cap_eviction" }],
    NO_COUNTERS,
    attribution,
  );
  assert.deepEqual(result, {
    reasons: [{ code: "ledger_step_eviction_overlap", sessions: ["ses_1"] }],
    overlapping: true,
  });
});

test("F4C-01-06: ten identical records dedupe to one", () => {
  const store = createEvictionRecordStore();
  const record: EvictionRecord = { sessionID: "ses_1", callID: "call_1", basis: "tool:capacity" };
  for (let index = 0; index < 10; index += 1) store.add({ ...record });
  assert.equal(store.records().length, 1);
  assert.deepEqual(store.records()[0], record);
  assert.equal(store.truncated(), false);
});

test("F4C-01-07: 64/session and 4096/global caps trim FIFO; backstop stays hard", () => {
  const perSession = createEvictionRecordStore();
  for (let index = 0; index < 64; index += 1) {
    perSession.add({ sessionID: "ses_1", callID: `call_${index}`, basis: "tool:capacity" });
  }
  assert.equal(perSession.records().length, 64);
  assert.equal(perSession.truncated(), false);
  perSession.add({ sessionID: "ses_1", callID: "call_64", basis: "tool:capacity" });
  assert.equal(perSession.records().length, 64);
  assert.equal(perSession.truncated(), true);
  assert.equal(perSession.records().some((item) => item.callID === "call_0"), false);
  assert.equal(perSession.records().some((item) => item.callID === "call_64"), true);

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
  assert.equal(global.records().some((item) => item.callID === "call_0_0"), false);
  assert.equal(global.records().some((item) => item.callID === "call_extra"), true);

  const classified = evictionFinalityReasons(global.records(), { evicted: 1, expired: 1 });
  assert.equal(classified.overlapping, true);
  assert.ok(classified.reasons.some((item) => item.code === "tool_call_capacity_eviction" && item.sessions.length === 0));
  assert.ok(classified.reasons.some((item) => item.code === "tool_call_age_expiry" && item.sessions.length === 0));
});

test("F4C-01-08: shuffled records and reasons are byte-identical", () => {
  const records: EvictionRecord[] = [
    { sessionID: "ses_b", callID: "b1", basis: "tool:capacity" },
    { sessionID: "ses_a", callID: "a1", basis: "tool:age" },
    { sessionID: "ses_c", stepKey: "c1", basis: "ledger:step_cap_eviction" },
    { sessionID: "ses_a", callID: "a2", basis: "tool:capacity" },
    { sessionID: "ses_d", basis: "unknown:basis" },
    { sessionID: "ses_e", basis: "ledger:stop_flush" },
  ];
  const attribution: EvictionAttribution = {
    sessionIDs: new Set(["ses_c"]),
    callIDs: new Set<string>(),
    stepKeys: new Set(["c1"]),
  };
  const canonical = JSON.stringify(evictionFinalityReasons(records, { evicted: 1, expired: 1 }, attribution));
  const reversed = JSON.stringify(
    evictionFinalityReasons([...records].reverse(), { evicted: 1, expired: 1 }, attribution),
  );
  const shuffled = JSON.stringify(
    evictionFinalityReasons(
      [records[3], records[5], records[0], records[4], records[2], records[1]],
      { evicted: 1, expired: 1 },
      attribution,
    ),
  );
  assert.equal(reversed, canonical);
  assert.equal(shuffled, canonical);
});

test("F4C-01-09: unsafe basis/IDs are normalized; no raw content retained", () => {
  const store = createEvictionRecordStore();
  store.add({
    sessionID: "ses_1 /etc/passwd SECRET",
    assistantMessageID: "msg with arguments",
    callID: "call_1\nSENTINEL",
    stepKey: "step /tmp/token",
    basis: "tool:capacity arg=SECRET /etc/passwd",
  });
  // Safe-scalar unknown basis is preserved (never dropped) but fails closed.
  store.add({ sessionID: "ses_2", callID: "call_2", basis: "custom:unknown_basis" });

  const serialized = JSON.stringify(store.records());
  for (const forbidden of ["SECRET", "/etc/passwd", "/tmp/", "arguments", "SENTINEL", "arg=", "\\n"]) {
    assert.equal(serialized.includes(forbidden), false, `leaked ${forbidden}`);
  }
  assert.deepEqual(store.records()[0], { basis: "unknown:basis" });
  assert.deepEqual(Object.keys(store.records()[0]).sort(), ["basis"]);
  assert.equal(store.records()[1].basis, "custom:unknown_basis");
  assert.deepEqual(Object.keys(store.records()[1]).sort(), ["basis", "callID", "sessionID"]);

  const result = evictionFinalityReasons(store.records(), NO_COUNTERS);
  assert.equal(result.overlapping, true);
  assert.ok(result.reasons.some((item) => item.code === "ephemeral_eviction_overlap"));
});

test("F4C-01-10: real tool correlator capacity eviction feeds the loss channel", () => {
  const correlator = createToolCorrelator({ maxCalls: 2 });
  correlator.ingestHook(hook({ callID: "call_done", ordinal: 1 }));
  correlator.ingestHook(hook({ callID: "call_done", phase: "after", status: "completed", ordinal: 2 }));
  correlator.ingestHook(hook({ callID: "call_other", ordinal: 3 }));
  const changed = correlator.ingestHook(hook({ callID: "call_third", ordinal: 4 }));

  const evicted = changed.find((item) => item.callID === "call_done");
  assert.ok(evicted, "capacity eviction record must be emitted");
  assert.equal(evicted.evicted, true);
  const snapshot = correlator.snapshot();
  assert.equal(snapshot.evicted, 1);
  assert.equal(snapshot.expired, 0);
  assert.equal(correlator.listCalls().some((item) => item.callID === "call_done"), false);

  const store = createEvictionRecordStore();
  store.add({
    sessionID: evicted.sessionID,
    assistantMessageID: evicted.assistantMessageID,
    callID: evicted.callID,
    basis: "tool:capacity",
  });
  const result = evictionFinalityReasons(store.records(), {
    evicted: snapshot.evicted,
    expired: snapshot.expired,
  });
  assert.equal(result.overlapping, true);
  assert.ok(result.reasons.some(
    (item) => item.code === "tool_call_capacity_eviction" && item.sessions.includes("ses_1"),
  ));
});

test("F4C-01-11: ledger whole-session cap loss is hard when seen but unretained", () => {
  const attribution: EvictionAttribution = {
    sessionIDs: new Set<string>(),
    callIDs: new Set<string>(),
    stepKeys: new Set<string>(),
  };
  const record: EvictionRecord = { sessionID: "ses_1", basis: "ledger:session_cap_eviction" };
  const hard = evictionFinalityReasons([record], NO_COUNTERS, attribution, ["ses_1", "ses_other"]);
  assert.deepEqual(hard, {
    reasons: [{ code: "ledger_step_eviction_overlap", sessions: ["ses_1"] }],
    overlapping: true,
  });
  // Without a seen-session view, rule (b) is opt-in and does not fire.
  const withoutView = evictionFinalityReasons([record], NO_COUNTERS, attribution);
  assert.deepEqual(withoutView, { reasons: [], overlapping: false });
  // A session absent from the seen view is not claimed as a retained overlap.
  const unseen = evictionFinalityReasons([record], NO_COUNTERS, attribution, ["ses_other"]);
  assert.deepEqual(unseen, { reasons: [], overlapping: false });
});

test("F4C-01-12: non-overlapping ledger record stays benign", () => {
  const attribution: EvictionAttribution = {
    sessionIDs: new Set(["ses_1"]),
    callIDs: new Set(["call_1"]),
    stepKeys: new Set(["step_1"]),
  };
  const result = evictionFinalityReasons(
    [{ sessionID: "ses_other", callID: "call_other", basis: "ledger:aux_cap_eviction" }],
    NO_COUNTERS,
    attribution,
  );
  assert.deepEqual(result, { reasons: [], overlapping: false });
});
