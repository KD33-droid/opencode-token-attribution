import assert from "node:assert/strict";
import test from "node:test";
import { projectPromptHook as projectPromptHookFromIndex } from "../src/collect/index.ts";
import { projectPromptHook } from "../src/collect/prompt-hook.ts";

const KEYS = ["delivery", "messageID", "sessionID"];

test("valid steer and queue inputs project to exactly the identity triple", () => {
  for (const delivery of ["steer", "queue"] as const) {
    const input = {
      sessionID: "ses_1",
      messageID: "msg_1",
      delivery,
      prompt: "SENTINEL prompt text",
      metadata: { apiKey: "SENTINEL_KEY" },
      extra: "SENTINEL_EXTRA",
    };
    const projected = projectPromptHook(input);
    assert.deepEqual(projected, { sessionID: "ses_1", messageID: "msg_1", delivery });
    assert.deepEqual(Object.keys(projected!).sort(), KEYS);
    assert.ok(!JSON.stringify(projected).includes("SENTINEL"));
    assert.deepEqual(projectPromptHookFromIndex(input), projected);
  }
});

test("missing or invalid identifiers fail closed", () => {
  const valid = { sessionID: "ses_1", messageID: "msg_1", delivery: "steer" };
  const badIds: unknown[] = [undefined, null, 42, "", "bad id\n", "x".repeat(200), {}, [], true, Number.NaN];
  for (const bad of badIds) {
    assert.equal(projectPromptHook({ ...valid, sessionID: bad }), null);
    assert.equal(projectPromptHook({ ...valid, messageID: bad }), null);
  }
  assert.equal(projectPromptHook({ messageID: "msg_1", delivery: "steer" }), null);
  assert.equal(projectPromptHook({ sessionID: "ses_1", delivery: "steer" }), null);
});

test("invalid delivery values fail closed", () => {
  const valid = { sessionID: "ses_1", messageID: "msg_1" };
  const bad: unknown[] = [undefined, null, "", "Steer", "active", "steer ", 0, 1, true, {}, [], Number.NaN];
  for (const delivery of bad) {
    assert.equal(projectPromptHook({ ...valid, delivery }), null);
  }
});

test("prompt text and metadata never survive projection", () => {
  const input = {
    sessionID: "ses_secret",
    messageID: "msg_secret",
    delivery: "queue",
    prompt: "SENTINEL_PROMPT_TEXT",
    metadata: { nested: { apiKey: "SENTINEL_KEY", prompt: "SENTINEL_META" } },
    location: "/SENTINEL/path",
    apiKey: "SENTINEL_API_KEY",
  };
  const projected = projectPromptHook(input);
  assert.deepEqual(Object.keys(projected!).sort(), KEYS);
  assert.deepEqual(projected, { sessionID: "ses_secret", messageID: "msg_secret", delivery: "queue" });
  const serialized = JSON.stringify(projected);
  for (const forbidden of ["prompt", "metadata", "location", "apiKey", "SENTINEL"]) {
    assert.ok(!serialized.includes(forbidden), `forbidden field leaked: ${forbidden}`);
  }
});

test("projection never reads prompt or metadata", () => {
  const accessed: string[] = [];
  const target = { sessionID: "ses_1", messageID: "msg_1", delivery: "steer" as const };
  const proxy = new Proxy(target, {
    get(obj, key, receiver) {
      accessed.push(String(key));
      if (key === "prompt" || key === "metadata") throw new Error("forbidden read");
      return Reflect.get(obj, key, receiver);
    },
  });
  assert.deepEqual(projectPromptHook(proxy), { sessionID: "ses_1", messageID: "msg_1", delivery: "steer" });
  for (const allowed of KEYS) assert.ok(accessed.includes(allowed), `expected read of ${allowed}`);
  assert.ok(!accessed.includes("prompt"));
  assert.ok(!accessed.includes("metadata"));
});

test("non-object inputs fail closed", () => {
  const inputs: unknown[] = [undefined, null, 0, 1, Number.NaN, "ses_1", true, false, () => {}, Symbol("x"), [], [1, 2], new Date(0)];
  for (const input of inputs) {
    assert.equal(projectPromptHook(input), null);
  }
});

test("adversarial nested structures fail closed", () => {
  const nested = { toString: () => "ses_1", valueOf: () => "msg_1" };
  assert.equal(projectPromptHook({ sessionID: nested, messageID: "msg_1", delivery: "steer" }), null);
  assert.equal(projectPromptHook({ sessionID: "ses_1", messageID: nested, delivery: "queue" }), null);
  assert.equal(projectPromptHook({ sessionID: "ses_1", messageID: "msg_1", delivery: nested }), null);
  assert.equal(projectPromptHook({ sessionID: ["ses_1"], messageID: "msg_1", delivery: "steer" }), null);
  assert.equal(projectPromptHook({ sessionID: "ses_1", messageID: "msg_1", delivery: ["steer"] }), null);
  assert.equal(projectPromptHook({ sessionID: 10n, messageID: "msg_1", delivery: "steer" }), null);

  const throwing = Object.defineProperties({}, {
    sessionID: { get() { throw new Error("SENTINEL_THROW"); } },
    messageID: { get() { return "msg_1"; } },
    delivery: { get() { return "steer"; } },
  });
  assert.equal(projectPromptHook(throwing), null);

  const nullProto = Object.assign(Object.create(null), { sessionID: "ses_1", messageID: "msg_1", delivery: "queue" });
  assert.deepEqual(projectPromptHook(nullProto), { sessionID: "ses_1", messageID: "msg_1", delivery: "queue" });

  const polluted = Object.defineProperty({ sessionID: "ses_1", messageID: "msg_1", delivery: "steer" }, "__proto__", {
    value: { polluted: "SENTINEL" },
    enumerable: true,
  });
  const projected = projectPromptHook(polluted);
  assert.deepEqual(Object.keys(projected!).sort(), KEYS);
  assert.ok(!JSON.stringify(projected).includes("SENTINEL"));
});
