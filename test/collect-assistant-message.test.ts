import assert from "node:assert/strict";
import test from "node:test";
import { projectAssistantMessage as projectFromIndex } from "../src/collect/index.ts";
import { projectAssistantMessage } from "../src/collect/assistant-message.ts";

const ALL_KEYS = [
  "assistantMessageID",
  "timeCompleted",
  "costUSD",
  "finish",
  "model",
  "retryAttempt",
  "sessionID",
  "tokens",
].sort();

const BASE_KEYS = ["assistantMessageID", "costUSD", "sessionID", "tokens"].sort();

function label(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "symbol") return value.toString();
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

const TOKENS_STEP1 = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
const TOKENS_STEP2 = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

/** Shape observed in docs/usage-probe-report.md §6 (all five buckets + cost 0). */
function observedStep(finish: "tool-calls" | "stop", tokens: typeof TOKENS_STEP1, id: string, completed: number) {
  return {
    id,
    sessionID: "ses_ta_usage_probe",
    tokens,
    cost: 0,
    finish,
    time: { completed },
    model: { providerID: "fake", id: "tool", variant: "default" },
  };
}

const FULL = {
  ...observedStep("tool-calls", TOKENS_STEP1, "msg_211fc2398001wcOC31dhSfRbWw", 1795598066761),
  retry: { attempt: 2 },
};

test("finalized message projects to the exact approved key set and values", () => {
  const input = {
    ...FULL,
    prompt: "SENTINEL_PROMPT",
    content: [{ type: "text", text: "SENTINEL_CONTENT" }],
    text: "SENTINEL_TEXT",
    error: { message: "SENTINEL_ERROR", type: "SENTINEL_TYPE" },
    native: { raw: "SENTINEL_NATIVE" },
    files: ["SENTINEL_FILE"],
    rawFinish: "SENTINEL_RAW_FINISH",
    metadata: { apiKey: "SENTINEL_METADATA" },
    apiKey: "SENTINEL_KEY",
    location: "/SENTINEL/path",
    extra: "SENTINEL_EXTRA",
  };
  const projected = projectAssistantMessage(input);
  assert.deepEqual(projected, {
    assistantMessageID: "msg_211fc2398001wcOC31dhSfRbWw",
    sessionID: "ses_ta_usage_probe",
    tokens: TOKENS_STEP1,
    costUSD: 0,
    finish: "tool-calls",
    timeCompleted: 1795598066761,
    model: { providerID: "fake", id: "tool", variant: "default" },
    retryAttempt: 2,
  });
  assert.deepEqual(Object.keys(projected!).sort(), ALL_KEYS);
  const serialized = JSON.stringify(projected);
  for (const forbidden of [
    "prompt",
    "content",
    "text",
    "error",
    "native",
    "files",
    "rawFinish",
    "metadata",
    "apiKey",
    "location",
    "extra",
    "SENTINEL",
  ]) {
    assert.ok(!serialized.includes(forbidden), `forbidden field leaked: ${forbidden}`);
  }
  assert.deepEqual(projectFromIndex(input), projected);
});

test("assistantMessageID alias is accepted and absent optional fields are omitted", () => {
  const input = {
    assistantMessageID: "msg_alias_1",
    sessionID: "ses_alias_1",
    tokens: TOKENS_STEP2,
    cost: 0,
  };
  const projected = projectAssistantMessage(input);
  assert.deepEqual(projected, {
    assistantMessageID: "msg_alias_1",
    sessionID: "ses_alias_1",
    tokens: TOKENS_STEP2,
    costUSD: 0,
  });
  assert.deepEqual(Object.keys(projected!).sort(), BASE_KEYS);
});

test("id takes precedence over assistantMessageID and is read once", () => {
  let idReads = 0;
  const target = { ...FULL, assistantMessageID: "msg_should_not_win" };
  const proxy = new Proxy(target, {
    get(obj, key, receiver) {
      if (key === "id") idReads += 1;
      return Reflect.get(obj, key, receiver);
    },
  });
  assert.equal(projectAssistantMessage(proxy)?.assistantMessageID, "msg_211fc2398001wcOC31dhSfRbWw");
  assert.equal(idReads, 1, "id must be read exactly once");
});

test("in-progress messages without time.completed still project, but missing tokens fail closed", () => {
  const inProgress = {
    id: "msg_in_progress",
    sessionID: "ses_1",
    tokens: TOKENS_STEP1,
    cost: 0,
    time: {},
    retry: {},
  };
  const projected = projectAssistantMessage(inProgress);
  assert.ok(projected, "in-progress message with valid tokens must still project");
  assert.equal(projected.timeCompleted, undefined);
  assert.equal(projected.retryAttempt, undefined);
  assert.deepEqual(Object.keys(projected).sort(), BASE_KEYS);

  assert.equal(projectAssistantMessage({ ...inProgress, tokens: undefined }), null);
  assert.equal(projectAssistantMessage({ ...inProgress, time: undefined, tokens: undefined }), null);
});

test("malformed tokens fail closed without zero-filling", () => {
  const base = { id: "msg_1", sessionID: "ses_1", cost: 0 };
  const badTokens: unknown[] = [
    undefined,
    null,
    0,
    "tokens",
    [],
    {},
    { input: 100, output: 20, reasoning: 0 },
    { input: 100, output: 20, reasoning: 0, cache: {} },
    { input: 100, output: 20, reasoning: 0, cache: null },
    { input: 100, output: 20, reasoning: 0, cache: [] },
    { input: 100, output: 20, reasoning: 0, cache: { read: 0 } },
    { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: "0" } },
    { input: Number.NaN, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    { input: Number.POSITIVE_INFINITY, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    { input: 100n, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    { input: 100, output: 20, reasoning: 0, cache: { read: 0n, write: 0 } },
  ];
  for (const tokens of badTokens) {
    assert.equal(projectAssistantMessage({ ...base, tokens }), null, `tokens=${label(tokens)}`);
  }
});

test("malformed model, time and retry structures fail closed", () => {
  const base = { id: "msg_1", sessionID: "ses_1", tokens: TOKENS_STEP1, cost: 0 };
  const badModels: unknown[] = [
    null,
    0,
    [],
    {},
    { providerID: "fake" },
    { id: "tool" },
    { providerID: "fake", id: "tool", variant: null },
    { providerID: "fake", id: "tool", variant: 42 },
    { providerID: "fake", id: "bad id\n" },
    { providerID: "fake", id: "x".repeat(200) },
    { providerID: 10n, id: "tool" },
  ];
  for (const model of badModels) {
    assert.equal(projectAssistantMessage({ ...base, model }), null, `model=${label(model)}`);
  }
  for (const time of [null, 0, [], "now", { completed: Number.NaN }, { completed: "123" }, { completed: 1n }]) {
    assert.equal(projectAssistantMessage({ ...base, time }), null, `time=${label(time)}`);
  }
  for (const retry of [
    null,
    0,
    [],
    "retry",
    { attempt: Number.NaN },
    { attempt: "1" },
    { attempt: 2n },
    { attempt: 1.5 },
  ]) {
    assert.equal(projectAssistantMessage({ ...base, retry }), null, `retry=${label(retry)}`);
  }
});

test("invalid finish values fail closed while the pinned enum survives", () => {
  const base = { id: "msg_1", sessionID: "ses_1", tokens: TOKENS_STEP1, cost: 0 };
  for (const finish of ["active", "Steer", "tool-calls ", "", 0, 1, true, null, {}, [], "SENTINEL_FINISH"]) {
    assert.equal(projectAssistantMessage({ ...base, finish }), null, `finish=${label(finish)}`);
  }
  for (const finish of ["stop", "length", "tool-calls", "content-filter", "error", "unknown"]) {
    assert.equal(projectAssistantMessage({ ...base, finish })?.finish, finish);
  }
});

test("non-object inputs and invalid identities fail closed", () => {
  const inputs: unknown[] = [
    undefined,
    null,
    0,
    1,
    Number.NaN,
    "msg_1",
    true,
    false,
    () => {},
    Symbol("x"),
    10n,
    [],
    [FULL],
    new Date(0),
  ];
  for (const input of inputs) assert.equal(projectAssistantMessage(input), null);

  const base = { sessionID: "ses_1", tokens: TOKENS_STEP1, cost: 0 };
  const badIDs: unknown[] = [undefined, null, "", 42, 10n, "bad id\n", "x".repeat(200), {}, [], true, Number.NaN];
  for (const bad of badIDs) {
    assert.equal(projectAssistantMessage({ ...base, id: bad }), null);
    assert.equal(projectAssistantMessage({ ...base, assistantMessageID: bad }), null);
    assert.equal(projectAssistantMessage({ id: "msg_1", tokens: TOKENS_STEP1, cost: 0, sessionID: bad }), null);
  }
});

test("cost must be a finite number: zero is measured, missing/NaN/bigint fail closed", () => {
  const base = { id: "msg_1", sessionID: "ses_1", tokens: TOKENS_STEP1 };
  assert.equal(projectAssistantMessage({ ...base, cost: 0 })?.costUSD, 0);
  assert.equal(projectAssistantMessage({ ...base, cost: 12.5 })?.costUSD, 12.5);
  for (const cost of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, "0", 0n, {}, []]) {
    assert.equal(projectAssistantMessage({ ...base, cost }), null, `cost=${label(cost)}`);
  }
});

test("adversarial getters never touch forbidden fields and throwing getters fail closed", () => {
  const accessed: string[] = [];
  const forbidden = new Set(["prompt", "content", "text", "error", "native", "files", "rawFinish", "metadata"]);
  const proxy = new Proxy(FULL, {
    get(obj, key, receiver) {
      accessed.push(String(key));
      if (forbidden.has(String(key))) throw new Error("forbidden read");
      return Reflect.get(obj, key, receiver);
    },
  });
  const projected = projectAssistantMessage(proxy);
  assert.deepEqual(Object.keys(projected!).sort(), ALL_KEYS);
  for (const key of forbidden) assert.ok(!accessed.includes(key), `forbidden field read: ${key}`);
  for (const key of ["id", "sessionID", "tokens", "cost", "finish", "time", "model", "retry"]) {
    assert.ok(accessed.includes(key), `expected read of ${key}`);
  }

  for (const key of ["id", "sessionID", "tokens", "cost", "finish", "time", "model", "retry"]) {
    const throwing = Object.defineProperties({}, {
      [key]: { get() { throw new Error("SENTINEL_THROW"); }, enumerable: true },
    });
    assert.equal(projectAssistantMessage(throwing), null, `throwing getter on ${key}`);
  }
});

test("null-prototype and polluted inputs cannot smuggle fields into the projection", () => {
  const nullProto = Object.assign(Object.create(null), FULL);
  assert.deepEqual(projectAssistantMessage(nullProto), projectAssistantMessage(FULL));

  const polluted = Object.defineProperty({ ...FULL }, "__proto__", {
    value: { injected: "SENTINEL" },
    enumerable: true,
  });
  const projected = projectAssistantMessage(polluted);
  assert.deepEqual(Object.keys(projected!).sort(), ALL_KEYS);
  assert.ok(!JSON.stringify(projected).includes("SENTINEL"));
});

test("parity with docs/usage-probe-report.md observed fixture values", () => {
  const step1 = projectAssistantMessage(
    observedStep("tool-calls", TOKENS_STEP1, "msg_211fc2398001wcOC31dhSfRbWw", 1795598066761),
  );
  const step2 = projectAssistantMessage(
    observedStep("stop", TOKENS_STEP2, "msg_211fc2457001CdNfUqyP5bGK1l", 1795598066808),
  );
  assert.deepEqual(step1, {
    assistantMessageID: "msg_211fc2398001wcOC31dhSfRbWw",
    sessionID: "ses_ta_usage_probe",
    tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: 0,
    finish: "tool-calls",
    timeCompleted: 1795598066761,
    model: { providerID: "fake", id: "tool", variant: "default" },
  });
  assert.deepEqual(step2, {
    assistantMessageID: "msg_211fc2457001CdNfUqyP5bGK1l",
    sessionID: "ses_ta_usage_probe",
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: 0,
    finish: "stop",
    timeCompleted: 1795598066808,
    model: { providerID: "fake", id: "tool", variant: "default" },
  });
  // Snapshot numbers must never be conflated with the per-message second step.
  assert.notDeepEqual(step1!.tokens, step2!.tokens);
  for (const projected of [step1, step2]) {
    assert.deepEqual(Object.keys(projected!).sort(), [
      "assistantMessageID",
      "timeCompleted",
      "costUSD",
      "finish",
      "model",
      "sessionID",
      "tokens",
    ].sort());
  }
});
