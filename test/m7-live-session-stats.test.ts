/**
 * M7 live-session /ta-stats tests. No live OpenCode process, credentials or
 * network. Records mirror the correlator's content-free JSONL conventions.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildLiveSnapshot } from "../src/report/live-snapshot.ts";
import { buildStatsText } from "../src/report/stats-command.ts";

const SESSION = "ses_live";
const OTHER = "ses_other";

function tokens(input: number): Record<string, unknown> {
  return { input, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
}

function step(sessionID = SESSION, messageID = "msg_1", input = 100, key = "step_1"): Record<string, unknown> {
  return {
    kind: "step", sessionID, stepKey: key, assistantMessageID: messageID,
    label: "measured", status: "final", tokens: tokens(input), costUSD: 0, at: 1,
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

function registry(): { toolList: unknown[]; mcpList: Record<string, unknown> } {
  return { toolList: [], mcpList: { data: [{ name: "context7", status: { status: "connected" } }] } };
}

function render(ledger: unknown[], tools: unknown[], sessionID = SESSION): string {
  const snapshot = buildLiveSnapshot(ledger, tools, registry(), sessionID);
  const result = buildStatsText(
    { attributionPath: "/unused", readFile: () => "", liveSnapshot: snapshot },
    { sessionID },
  );
  return result.text;
}

test("LIVE-01: no completed prompts in an active session", () => {
  assert.equal(buildLiveSnapshot([], [], registry(), SESSION), undefined);
  const result = buildStatsText(
    { attributionPath: "/unused", readFile: () => "" },
    { sessionID: SESSION },
  );
  assert.equal(result.outcome, "no_snapshot");
  assert.match(result.text, /no completed snapshot available yet/);
});

test("LIVE-02: one completed prompt is displayed with native input", () => {
  const out = render([step()], []);
  assert.match(out, /^Token Usage\n\nPrompt 1 — 100 tokens/);
  assert.match(out, /Tools: None/);
  assert.match(out, /MCP: None/);
});

test("LIVE-03: multiple prompts and deltas are rendered", () => {
  const out = render([step(SESSION, "msg_1", 100), step(SESSION, "msg_2", 140, "step_2")], []);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.match(out, /Prompt 2 — 140 tokens \(\+40\)/);
});

test("LIVE-04: local tool estimates are displayed with ~", () => {
  const snapshot = buildLiveSnapshot([step()], [tool()], registry(), SESSION);
  const calls = (snapshot as { measuredSteps: Array<{ toolCalls: Array<{ allocation: { classification: string } }> }> })
    .measuredSteps[0].toolCalls;
  assert.equal(calls[0].allocation.classification, "estimated");
  assert.match(render([step()], [tool()]), /Tools: shell ~20/);
});

test("LIVE-05: MCP estimates are displayed separately", () => {
  const mcpTool = tool({ namespaceRaw: "context7", toolName: "context7_query-docs", callID: "call_mcp" });
  const out = render([step()], [mcpTool]);
  assert.match(out, /MCP: .*~20/);
  assert.equal(out.includes("query-docs"), false);
});

test("LIVE-06: session isolation excludes other sessions", () => {
  const out = render([step(OTHER, "msg_other", 9999), step()], [tool({ sessionID: OTHER, assistantMessageID: "msg_other" })]);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.equal(out.includes("9999"), false);
  assert.equal(out.includes(OTHER), false);
});

test("LIVE-07: completed prompts without eligible attribution remain honest", () => {
  const ineligible = tool({ codemodeConfirmed: false, weight: undefined });
  const out = render([step()], [ineligible]);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.match(out, /Tools: None/);
});

test("LIVE-08: finalized records are not added to live data", () => {
  const finalized = {
    kind: "attribution_snapshot", schemaVersion: 2, status: "final",
    measuredSteps: [{ ...step(), measuredOutput: 9999 }],
  };
  const out = render([step()], [tool({ ...finalized })]);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.equal(out.includes("9999"), false);
  assert.equal(out.split("Prompt ").length - 1, 1);
});

test("LIVE-09: finalized snapshot fallback still works", () => {
  const finalized = {
    kind: "attribution_snapshot", schemaVersion: 2, status: "final",
    measuredSteps: [{
      ...step(), nativeUsage: tokens(500),
    }],
  };
  const result = buildStatsText(
    { attributionPath: "/unused", readFile: () => JSON.stringify(finalized) },
    { sessionID: SESSION },
  );
  assert.match(result.text, /Prompt 1 — 500 tokens/);
});

test("LIVE-10: cross-channel tool records are reconciled once", () => {
  const durable = tool({ assistantMessageID: "msg_durable", codemodeConfirmed: false, weight: undefined });
  const hook = tool({ assistantMessageID: "msg_1", codemodeConfirmed: true, weight: { ok: true, bytes: 20 } });
  const out = render([step()], [durable, hook]);
  assert.match(out, /Tools: shell ~20/);
  assert.equal(out.split("shell ~20").length - 1, 1);
});

test("LIVE-11: privacy sentinels are not displayed", () => {
  const bad = tool({ note: "RAW_PROMPT_SENTINEL", path: "/private/path", result: "TOOL_RESULT_SENTINEL" });
  const out = render([step()], [bad]);
  for (const needle of ["RAW_PROMPT_SENTINEL", "TOOL_RESULT_SENTINEL", "/private/path"]) {
    assert.equal(out.includes(needle), false);
  }
});
