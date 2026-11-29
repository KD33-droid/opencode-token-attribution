/** M8 token-footprint estimator and integration tests. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildToolFootprint,
  estimateFootprintPart,
  FOOTPRINT_METHOD,
} from "../src/estimation/index.ts";
import { buildLiveSnapshot } from "../src/report/live-snapshot.ts";
import { buildStatsText } from "../src/report/stats-command.ts";

const SESSION = "ses_m8";

function tokens(input: number): Record<string, unknown> {
  return { input, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
}

function step(messageID = "msg_1", input = 100): Record<string, unknown> {
  return {
    kind: "step", sessionID: SESSION, stepKey: `step_${messageID}`,
    assistantMessageID: messageID, label: "measured", status: "final",
    tokens: tokens(input), costUSD: 0, at: 1,
  };
}

function tool(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "tool", sessionID: SESSION, assistantMessageID: "msg_1", callID: "call_1",
    toolName: "shell", codemode: false, codemodeConfirmed: true,
    lifecycle: "COMPLETED_LIFECYCLE", semanticOutcome: "lifecycle_completed_unknown",
    startedOrdinal: 1, evidence: [], corrections: 0,
    weight: { ok: true, bytes: 20 },
    ...overrides,
  };
}

function registry(): { toolList: unknown[]; mcpList: { data: unknown[] } } {
  return { toolList: [], mcpList: { data: [{ name: "semgrep", status: { status: "connected" } }] } };
}

function render(tools: unknown[]): string {
  const snapshot = buildLiveSnapshot([step()], tools, registry(), SESSION);
  assert.ok(snapshot);
  return buildStatsText(
    { attributionPath: "/unused", readFile: () => "", liveSnapshot: snapshot },
    { sessionID: SESSION },
  ).text;
}

test("EST-01: estimator is deterministic and content-free", () => {
  const value = { command: "echo hello", path: "/tmp/opencode/example" };
  const a = estimateFootprintPart("shell", value, "argument_missing", "argument_serialization_failed");
  const b = estimateFootprintPart("shell", value, "argument_missing", "argument_serialization_failed");
  assert.deepEqual(a, b);
  assert.equal(a.ok, true);
  if (a.ok) {
    assert.ok(a.estimatedTokens > 0);
    assert.ok(a.structuralBytes > 0);
    assert.equal("command" in a, false);
    assert.equal("path" in a, false);
  }
});

test("EST-02: unicode, multilingual, large and empty payloads", () => {
  const samples = ["", "héllo 世界 🚀", "x".repeat(200000)];
  for (const sample of samples) {
    const estimate = estimateFootprintPart("shell", { text: sample }, "argument_missing", "argument_serialization_failed");
    assert.equal(estimate.ok, true);
  }
  const empty = estimateFootprintPart("shell", { text: "" }, "argument_missing", "argument_serialization_failed");
  assert.equal(empty.ok, true);
});

test("EST-03: missing and invalid payloads fail closed", () => {
  const missing = estimateFootprintPart("shell", undefined, "argument_missing", "argument_serialization_failed");
  assert.deepEqual(missing, { ok: false, reason: "argument_missing" });
  const getter = Object.defineProperty({}, "bad", { get() { throw new Error("no getters"); }, enumerable: true });
  const invalid = estimateFootprintPart("shell", getter, "argument_missing", "argument_serialization_failed");
  assert.equal(invalid.ok, false);
});

test("EST-04: combined footprint is additive and labelled estimated", () => {
  const arg = estimateFootprintPart("shell", { command: "echo hi" }, "argument_missing", "argument_serialization_failed");
  const result = estimateFootprintPart("shell", { output: "ok" }, "result_missing", "result_serialization_failed");
  const footprint = buildToolFootprint(arg, result);
  assert.equal(footprint.method, FOOTPRINT_METHOD);
  assert.equal(footprint.classification, "estimated");
  assert.equal(footprint.combinedTokens, (arg.ok ? arg.estimatedTokens : 0) + (result.ok ? result.estimatedTokens : 0));
});

test("EST-05: missing part makes footprint unavailable", () => {
  const footprint = buildToolFootprint({ ok: false, reason: "result_missing" }, undefined);
  assert.equal(footprint.classification, "unavailable");
  assert.equal(footprint.combinedTokens, undefined);
});

test("EST-06: live snapshot forwards footprint fields", () => {
  const arg = estimateFootprintPart("shell", { command: "echo hi" }, "argument_missing", "argument_serialization_failed");
  const result = estimateFootprintPart("shell", { output: "ok" }, "result_missing", "result_serialization_failed");
  const footprint = buildToolFootprint(arg, result);
  const snapshot = buildLiveSnapshot([step()], [tool({ footprint })], registry(), SESSION) as {
    measuredSteps: Array<{ toolCalls: Array<{ footprint?: typeof footprint }> }>;
  };
  assert.deepEqual(snapshot.measuredSteps[0].toolCalls[0].footprint, footprint);
});

test("EST-07: /ta-stats displays footprint estimate with ~", () => {
  const arg = estimateFootprintPart("shell", { command: "echo hi" }, "argument_missing", "argument_serialization_failed");
  const result = estimateFootprintPart("shell", { output: "ok" }, "result_missing", "result_serialization_failed");
  const footprint = buildToolFootprint(arg, result);
  const text = render([tool({ footprint })]);
  assert.ok(footprint.combinedTokens !== undefined);
  assert.match(text, new RegExp(`Tools: shell ~${footprint.combinedTokens}\\b`));
  assert.match(text, /Prompt 1 — 100 tokens/);
});

test("EST-08: old records without footprint remain readable", () => {
  const text = render([tool()]);
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.match(text, /Tools: shell ~\d+/);
});

test("EST-09: MCP footprint displayed under MCP, not Tools", () => {
  const arg = estimateFootprintPart("semgrep", { pattern: "x" }, "argument_missing", "argument_serialization_failed");
  const result = estimateFootprintPart("semgrep", { findings: [1, 2, 3] }, "result_missing", "result_serialization_failed");
  const footprint = buildToolFootprint(arg, result);
  const text = render([tool({
    callID: "call_mcp",
    toolName: "semgrep_scan",
    identity: { sourceClass: "mcp_resolved", serverKey: "semgrep" },
    footprint,
  })]);
  assert.match(text, /MCP: semgrep ~\d+/);
  assert.match(text, /Tools: None/);
});

test("EST-10: footprint never changes native input/delta or conservation", () => {
  const arg = estimateFootprintPart("shell", { command: "echo hi" }, "argument_missing", "argument_serialization_failed");
  const footprint = buildToolFootprint(arg, undefined);
  const snapshot = buildLiveSnapshot(
    [step("msg_1", 100), step("msg_2", 140)],
    [tool({ footprint }), tool({ assistantMessageID: "msg_2", callID: "call_2", footprint })],
    registry(),
    SESSION,
  ) as { measuredSteps: Array<{ nativeUsage: { input: number }; conservation: { equalsOutput: boolean } }> };
  assert.equal(snapshot.measuredSteps[0].nativeUsage.input, 100);
  assert.equal(snapshot.measuredSteps[1].nativeUsage.input, 140);
  assert.equal(snapshot.measuredSteps.every((s) => s.conservation.equalsOutput), true);
  const text = buildStatsText(
    { attributionPath: "/unused", readFile: () => "", liveSnapshot: snapshot },
    { sessionID: SESSION },
  ).text;
  assert.match(text, /Prompt 2 — 140 tokens \(\+40\)/);
});

test("EST-11: privacy sentinels in footprint metadata are not displayed", () => {
  const text = render([tool({
    footprint: {
      method: FOOTPRINT_METHOD,
      classification: "estimated",
      combinedTokens: 123,
      prompt: "RAW_PROMPT_SENTINEL",
      path: "/private/path",
    },
  })]);
  assert.equal(text.includes("RAW_PROMPT_SENTINEL"), false);
  assert.equal(text.includes("/private/path"), false);
  assert.match(text, /Tools: shell ~123/);
});

test("EST-12: footprint on a later record survives duplicate callID records", () => {
  const arg = estimateFootprintPart("shell", { command: "echo hi" }, "argument_missing", "argument_serialization_failed");
  const result = estimateFootprintPart("shell", { output: "ok" }, "result_missing", "result_serialization_failed");
  const footprint = buildToolFootprint(arg, result);
  const durable = tool({
    codemodeConfirmed: false,
    weight: undefined,
    lifecycle: "BEFORE_ONLY",
    durable: { aggregateID: "msg_1", seq: 1, version: 1 },
  });
  const hook = tool({ footprint });
  const text = render([durable, hook]);
  assert.ok(footprint.combinedTokens !== undefined);
  assert.match(text, new RegExp(`Tools: shell ~${footprint.combinedTokens}\\b`));
});

test("EST-13: finalization carries footprint onto snapshot tool rows", () => {
  const source = readFileSync(
    new URL("../plugins/token-attribution-correlator/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /footprintFor\(call\.sessionID, call\.callID\)/);
  assert.match(source, /call\.footprint !== undefined \? \{ footprint: call\.footprint \}/);
});
