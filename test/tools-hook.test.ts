import assert from "node:assert/strict";
import test from "node:test";
import { projectAfterHook as afterFromIndex, projectBeforeHook as beforeFromIndex } from "../src/tools/index.ts";
import { projectAfterHook, projectBeforeHook } from "../src/tools/hook.ts";

const BEFORE_KEYS = ["assistantMessageID", "callID", "codemode", "ordinal", "phase", "sessionID", "toolName"];
const AFTER_KEYS = [...BEFORE_KEYS, "status"];

const base = {
  sessionID: "ses_1",
  messageID: "msg_1",
  id: "call_1",
  tool: "shell",
  agent: "build",
  codemode: false,
  info: { options: { namespace: "mcp_github" } },
};

function keys(value: unknown): string[] {
  return Object.keys(value as object).sort();
}

test("before projection keeps exactly the allowlisted identity fields", () => {
  const projected = projectBeforeHook(base, 7);
  assert.deepEqual(projected, {
    phase: "before",
    sessionID: "ses_1",
    assistantMessageID: "msg_1",
    callID: "call_1",
    toolName: "shell",
    agent: "build",
    codemode: false,
    namespaceRaw: "mcp_github",
    ordinal: 7,
  });
  assert.deepEqual(keys(projected), [...BEFORE_KEYS, "agent", "namespaceRaw"].sort());
  assert.deepEqual(beforeFromIndex(base, 7), projected);
});

test("after projection adds status only and still excludes input/result/error", () => {
  const projected = projectAfterHook({ ...base, status: "completed" }, 8);
  assert.deepEqual(projected, {
    phase: "after",
    sessionID: "ses_1",
    assistantMessageID: "msg_1",
    callID: "call_1",
    toolName: "shell",
    agent: "build",
    codemode: false,
    status: "completed",
    namespaceRaw: "mcp_github",
    ordinal: 8,
  });
  assert.deepEqual(keys(projected), [...AFTER_KEYS, "agent", "namespaceRaw"].sort());
  assert.equal(projectAfterHook({ ...base, status: "error" }, 9)?.status, "error");
  assert.deepEqual(afterFromIndex({ ...base, status: "completed" }, 8), projected);
});

test("optional agent/namespace are omitted when absent or unsafe", () => {
  const minimal = { sessionID: "ses_1", messageID: "msg_1", id: "call_1", tool: "shell", codemode: true };
  const projected = projectBeforeHook(minimal, 1);
  assert.deepEqual(keys(projected), BEFORE_KEYS);
  assert.equal(projected?.codemode, true);
  assert.equal(projected && "agent" in projected, false);
  assert.equal(projected && "namespaceRaw" in projected, false);

  const unsafe = projectBeforeHook({ ...minimal, agent: "bad agent\n", info: { options: { namespace: "ns/x y" } } }, 1);
  assert.deepEqual(keys(unsafe), BEFORE_KEYS);
  assert.equal(unsafe?.toolName, "shell");
  for (const info of [null, "x", 42, {}, { options: null }, { options: { namespace: 123n } }]) {
    assert.deepEqual(keys(projectBeforeHook({ ...minimal, info }, 1)), BEFORE_KEYS);
  }
});

test("missing or unsafe required identifiers fail closed", () => {
  const bad: unknown[] = [undefined, null, "", "bad id\n", "x".repeat(200), 42, {}, [], true, Number.NaN, 1n];
  for (const value of bad) {
    assert.equal(projectBeforeHook({ ...base, sessionID: value }, 1), null);
    assert.equal(projectBeforeHook({ ...base, messageID: value }, 1), null);
    assert.equal(projectBeforeHook({ ...base, id: value }, 1), null);
    assert.equal(projectAfterHook({ ...base, id: value, status: "completed" }, 1), null);
  }
  assert.equal(projectBeforeHook({ ...base, codemode: "false" }, 1), null);
  assert.equal(projectBeforeHook({ ...base, codemode: undefined }, 1), null);
  assert.equal(projectBeforeHook(base, Number.NaN), null);
  assert.equal(projectBeforeHook(base, 1.5), null);
  assert.equal(projectBeforeHook(base, -1), null);
  assert.equal(projectAfterHook(base, 1), null); // missing status
  for (const status of ["done", "", null, 1, {}, "COMPLETED"]) {
    assert.equal(projectAfterHook({ ...base, status }, 1), null);
  }
});

test("unsafe tool name becomes null identity rather than content", () => {
  for (const tool of ["SENTINEL tool", "", "x".repeat(200), 7, {}, null, undefined, 1n]) {
    const projected = projectBeforeHook({ ...base, tool }, 1);
    assert.ok(projected, "call remains attributable by native IDs");
    assert.equal(projected!.toolName, null);
  }
});

test("sentinels in input/result/error/native/metadata never survive projection", () => {
  const input = {
    ...base,
    status: "completed",
    input: { command: "SENTINEL_CMD", nested: { key: "SENTINEL_ARG" } },
    result: "SENTINEL_RESULT",
    error: { message: "SENTINEL_ERROR", type: "SENTINEL_TYPE" },
    native: { SENTINEL_NATIVE: true },
    metadata: { apiKey: "SENTINEL_KEY" },
    location: "/SENTINEL/path",
    resultBytes: 123,
  };
  for (const projected of [projectBeforeHook(input, 1), projectAfterHook(input, 2)]) {
    assert.ok(projected);
    const serialized = JSON.stringify(projected);
    for (const forbidden of ["SENTINEL", "input", "result", "error", "native", "metadata", "location", "command", "apiKey"]) {
      assert.ok(!serialized.includes(forbidden), `forbidden field leaked: ${forbidden}`);
    }
    assert.equal("bytes" in projected!, false);
  }
});

test("projectors read only the declared keys (proxy guard)", () => {
  const accessed: string[] = [];
  const forbidden = new Set(["input", "result", "error", "metadata", "native", "content", "info.execute"]);
  const payload = {
    ...base,
    status: "completed",
    input: { sentinel: true },
    result: { sentinel: true },
    error: { sentinel: true },
  };
  const proxy = new Proxy(payload, {
    get(target, key, receiver) {
      const name = String(key);
      accessed.push(name);
      if (forbidden.has(name)) throw new Error(`forbidden read: ${name}`);
      return Reflect.get(target, key, receiver);
    },
  });
  const before = projectBeforeHook(proxy, 3);
  const after = projectAfterHook(proxy, 4);
  assert.equal(before?.namespaceRaw, "mcp_github");
  assert.equal(after?.status, "completed");
  for (const allowed of ["sessionID", "messageID", "id", "tool", "agent", "codemode", "info", "status"]) {
    assert.ok(accessed.includes(allowed), `expected read of ${allowed}`);
  }
  for (const name of forbidden) assert.ok(!accessed.includes(name), `unexpected read of ${name}`);

  const infoReads: string[] = [];
  const infoProxy = new Proxy({ options: { namespace: "ns" } }, {
    get(target, key, receiver) {
      infoReads.push(String(key));
      if (key !== "options") throw new Error(`forbidden info read: ${String(key)}`);
      return Reflect.get(target, key, receiver);
    },
  });
  assert.equal(projectBeforeHook({ ...base, info: infoProxy }, 1)?.namespaceRaw, "ns");
  assert.deepEqual(infoReads, ["options"]);
});

test("non-object and adversarial inputs fail closed without leaking sentinels", () => {
  const inputs: unknown[] = [undefined, null, 0, 1, Number.NaN, "ses_1", true, false, Symbol("x"), [], [base], new Date(0)];
  for (const input of inputs) {
    assert.equal(projectBeforeHook(input, 1), null);
    assert.equal(projectAfterHook(input, 1), null);
  }
  const throwing = Object.defineProperties({}, {
    sessionID: { get() { throw new Error("SENTINEL_THROW"); } },
  });
  assert.equal(projectBeforeHook(throwing, 1), null);

  const nullProto = Object.assign(Object.create(null), {
    sessionID: "ses_1", messageID: "msg_1", id: "call_1", tool: "shell", codemode: true,
  });
  assert.deepEqual(projectBeforeHook(nullProto, 1), {
    phase: "before", sessionID: "ses_1", assistantMessageID: "msg_1", callID: "call_1",
    toolName: "shell", codemode: true, ordinal: 1,
  });
});
