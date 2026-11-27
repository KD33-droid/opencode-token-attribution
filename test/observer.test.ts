import assert from "node:assert/strict";
import test from "node:test";
import {
  formatRecord,
  redactValue,
  resolveLogPath,
  safeTimestamp,
} from "../plugins/token-attribution/index.ts";

test("redactValue only keeps identifier-like scalars", () => {
  assert.equal(redactValue("ses_smoke_1"), "ses_smoke_1");
  assert.equal(redactValue("session.step.ended"), "session.step.ended");
  assert.equal(redactValue("x".repeat(500)), null);
  assert.equal(redactValue("echo SMOKE_SECRET"), null);
  assert.equal(redactValue("/home/kd/secret"), null);
  assert.equal(redactValue("home/kd/.env"), null);
  assert.equal(redactValue("line\nbreak"), null);
  assert.equal(redactValue(42), 42);
  assert.equal(redactValue(true), true);
  assert.equal(redactValue(null), null);
  assert.equal(redactValue({ secret: "no" }), null);
  assert.equal(redactValue(["no"]), null);
});

test("safeTimestamp is deterministic and tolerates malformed input", () => {
  const epoch = Date.UTC(2026, 0, 2, 3, 4, 5);
  assert.equal(safeTimestamp(epoch), "2026-01-02T03:04:05.000Z");
  assert.match(safeTimestamp(undefined), /^\d{4}-\d{2}-\d{2}T/);
});

test("resolveLogPath prefers explicit environment override", () => {
  const path = resolveLogPath(
    { logPath: "./from-option.jsonl" },
    { OPENCODE_TOKEN_ATTRIBUTION_LOG: "./from-env.jsonl" },
    "/tmp/smoke",
  );
  assert.equal(path, "/tmp/smoke/from-env.jsonl");
});

test("resolveLogPath falls back to a local relative path", () => {
  assert.equal(
    resolveLogPath({}, {}, "/tmp/smoke"),
    "/tmp/smoke/.smoke/observer.jsonl",
  );
  assert.equal(
    resolveLogPath({ logPath: "./custom.jsonl" }, {}, "/tmp/smoke"),
    "/tmp/smoke/custom.jsonl",
  );
});

test("formatRecord emits an ordered, allowlisted marker (unit only)", () => {
  const at = "2026-11-25T00:00:00.000Z";
  const before = JSON.parse(formatRecord(1, "tool.before", {
    sessionID: "ses_smoke",
    callID: "call_1",
    tool: "shell",
  }, at));
  const after = JSON.parse(formatRecord(2, "tool.after", {
    sessionID: "ses_smoke",
    callID: "call_1",
    tool: "shell",
    status: "completed",
  }, at));

  assert.equal(before.seq, 1);
  assert.equal(after.seq, 2);
  assert.ok(before.seq < after.seq);
  assert.deepEqual(Object.keys(before).sort(), ["at", "callID", "kind", "seq", "sessionID", "tool"]);
  for (const marker of [before, after]) {
    const serialized = JSON.stringify(marker);
    assert.ok(!serialized.includes("input"));
    assert.ok(!serialized.includes("result"));
    assert.ok(!serialized.includes("error"));
    assert.ok(!serialized.includes("prompt"));
  }
});
