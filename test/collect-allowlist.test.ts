import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isSupportedEventType, projectEvent } from "../src/collect/allowlist.ts";
import { safeScalar } from "../src/privacy/scalars.ts";
import { redactValue } from "../plugins/token-attribution/index.ts";

function fixture(name: string): Record<string, unknown>[] {
  const file = new URL(`./fixtures/events/${name}`, import.meta.url);
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { events: Record<string, unknown>[] };
  return parsed.events;
}

test("every supported adversarial event projects without forbidden sentinels", () => {
  const events = fixture("adversarial.json");
  assert.ok(events.length >= 22);
  for (const event of events) {
    assert.equal(isSupportedEventType(event.type), true);
    const projected = projectEvent(event);
    assert.ok(projected, `expected ${String(event.type)} to project`);
    const serialized = JSON.stringify(projected);
    assert.ok(!serialized.includes("SENTINEL"), `sentinel leaked from ${String(event.type)}: ${serialized}`);
    assert.ok(!serialized.includes("/SENTINEL"), `path leaked from ${String(event.type)}`);
  }
});

test("durable step projection keeps validated usage, zeros and model ref only", () => {
  const [started, ended] = fixture("step-durable.json");
  const projectedStarted = projectEvent(started)!;
  const projectedEnded = projectEvent(ended)!;

  assert.equal(projectedStarted.eventType, "session.step.started");
  assert.equal(projectedStarted.eventID, "evt_step_1");
  assert.equal(projectedStarted.created, 1000);
  assert.deepEqual(projectedStarted.durable, { aggregateID: "ses_a", seq: 1, version: 1 });
  assert.equal(projectedStarted.data.agent, "build");
  assert.deepEqual(projectedStarted.data.model, { providerID: "opencode", id: "hy4-flash-free", variant: "default" });

  assert.equal(projectedEnded.data.finish, "stop");
  assert.deepEqual(projectedEnded.data.tokens, {
    input: 100, output: 20, reasoning: 0, cache: { read: 5, write: 2 },
  });
  assert.equal(projectedEnded.data.costUSD, 0.001);
});

test("tool and inbox projections retain only allowlisted correlation fields", () => {
  const toolEvents = fixture("tool-durable.json");
  const [inputStarted, called, success] = toolEvents.map((event) => projectEvent(event)!);

  assert.equal(inputStarted.data.callID, "call_smoke_1");
  assert.equal(inputStarted.data.toolName, "shell");
  assert.equal(called.data.executed, false);
  assert.equal(success.data.callID, "call_smoke_1");
  for (const projected of [inputStarted, called, success]) {
    const serialized = JSON.stringify(projected);
    assert.ok(!serialized.includes("command"));
    assert.ok(!serialized.includes("SENTINEL"));
  }

  const [enqueued, delivered] = fixture("inbox-steer.json").slice(0, 2).map((event) => projectEvent(event)!);
  assert.equal(enqueued.data.itemType, "user");
  assert.equal(enqueued.data.delivery, "steer");
  assert.equal(delivered.data.inboxID, "msg_user_1");
});

test("retry and compaction projections keep enums and usage, drop error text", () => {
  const events = fixture("retry-compaction.json");
  const [retry, compaction, usage] = events.map((event) => projectEvent(event)!);

  assert.equal(retry.data.attempt, 2);
  assert.equal(retry.data.at, 5100);
  assert.equal(retry.data.errorType, "provider_error");
  assert.equal(compaction.data.reason, "auto");
  assert.equal(compaction.data.tokens?.input, 500);
  assert.equal(compaction.data.costUSD, 0.0005);
  assert.equal(usage.data.costUSD, 0.0015);
  assert.ok(!JSON.stringify(retry).includes("SENTINEL"));
  assert.ok(!JSON.stringify(compaction).includes("SENTINEL"));
});

test("non-finite and malformed numeric/nested values fail closed", () => {
  const base = {
    id: "evt_bad",
    created: 1,
    type: "session.step.ended",
    durable: { aggregateID: "ses_bad", seq: 1, version: 1 },
    data: {
      sessionID: "ses_bad",
      assistantMessageID: "msg_bad",
      finish: "stop",
      tokens: { input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0,
    },
  };

  assert.equal(projectEvent({ ...base, created: "not-a-number" }), null);
  assert.equal(projectEvent({ ...base, data: { ...base.data, cost: Number.POSITIVE_INFINITY } }), null);
  assert.equal(projectEvent({ ...base, data: { ...base.data, tokens: { ...base.data.tokens, input: Number.NaN } } }), null);
  assert.equal(projectEvent({ ...base, data: { ...base.data, tokens: "not-an-object" } }), null);
  assert.equal(projectEvent({ ...base, durable: { aggregateID: "ses_bad", seq: "x", version: 1 } }), null);
  assert.equal(projectEvent({
    ...base,
    type: "session.step.started",
    data: { sessionID: "ses_bad", assistantMessageID: "msg_bad", agent: "build", model: { providerID: "opencode" } },
  }), null);
  assert.equal(projectEvent({
    ...base,
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_bad", inboxID: "msg_1", item: "SENTINEL_ITEM" },
  }), null);
  assert.equal(projectEvent({
    ...base,
    type: "session.forked",
    data: { sessionID: "ses_bad", parentID: "ses_p", boundary: 42 },
  }), null);
  assert.equal(projectEvent({ ...base, type: "unknown.event" }), null);
  assert.equal(isSupportedEventType("unknown.event"), false);
  assert.equal(projectEvent(null), null);
  assert.equal(projectEvent(42), null);
});

test("session.inbox.delivery.changed projects exactly three allowlisted fields", () => {
  const event = {
    id: "evt_delivery_changed",
    created: 42,
    type: "session.inbox.delivery.changed",
    durable: { aggregateID: "ses_dc", seq: 1, version: 1 },
    data: {
      sessionID: "ses_dc",
      inboxID: "msg_dc",
      delivery: "steer",
      text: "SENTINEL prompt text",
      metadata: { apiKey: "SENTINEL_KEY" },
      item: { type: "user", delivery: "queue", text: "SENTINEL_ITEM" },
      location: "/SENTINEL/path",
      apiKey: "SENTINEL_API_KEY",
    },
  };

  assert.equal(isSupportedEventType("session.inbox.delivery.changed"), true);
  const projected = projectEvent(event);
  assert.ok(projected, "expected delivery.changed to project");
  assert.equal(projected.eventType, "session.inbox.delivery.changed");
  assert.deepEqual(Object.keys(projected.data).sort(), ["delivery", "inboxID", "sessionID"]);
  assert.deepEqual(projected.data, { sessionID: "ses_dc", inboxID: "msg_dc", delivery: "steer" });

  const serialized = JSON.stringify(projected);
  for (const forbidden of ["text", "metadata", "item", "location", "apiKey", "SENTINEL"]) {
    assert.ok(!serialized.includes(forbidden), `forbidden field leaked: ${forbidden}`);
  }
});

test("session.inbox.delivery.changed fails closed on malformed fields", () => {
  const base = {
    id: "evt_dc",
    created: 1,
    type: "session.inbox.delivery.changed",
    data: { sessionID: "ses_dc", inboxID: "msg_dc", delivery: "steer" },
  };
  assert.equal(projectEvent({ ...base, data: { ...base.data, sessionID: 42 } }), null);
  assert.equal(projectEvent({ ...base, data: { ...base.data, inboxID: null } }), null);
  assert.equal(projectEvent({ ...base, data: { ...base.data, delivery: { value: "steer" } } }), null);
  assert.equal(projectEvent({ ...base, data: "not-an-object" }), null);
  assert.equal(projectEvent({ ...base, created: Number.POSITIVE_INFINITY }), null);
  assert.equal(projectEvent({ ...base, durable: { aggregateID: "ses_dc", seq: "x", version: 1 } }), null);
});

test("scalar filter matches observer redactValue for representative values", () => {
  const samples: unknown[] = [
    "ses_ok_1", "session.step.ended", "call_1", "shell", "completed",
    "x".repeat(500), "echo secret", "/home/kd/secret", "home/kd/.env", "line\nbreak",
    0, 42, -1, Number.POSITIVE_INFINITY, Number.NaN, true, false, null, undefined, {}, [],
  ];
  for (const sample of samples) {
    assert.equal(safeScalar(sample), redactValue(sample), `parity mismatch for ${String(sample)}`);
  }
});
