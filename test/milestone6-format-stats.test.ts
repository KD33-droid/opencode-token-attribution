/**
 * Milestone 6/7 — `/ta-stats` compact formatter tests.
 *
 * The user-facing view contains only per-prompt native totals and estimated
 * tool/MCP usage. Engine accounting is covered by dedicated engine tests.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { formatStats } from "../src/report/format-snapshot.ts";

type Obj = Record<string, unknown>;
const CURRENT = "ses_cur_7f3a";
const OTHER = "ses_other_91c2";

function native(input = 100, output = 20, reasoning = 0, read = 0, write = 0): Obj {
  return { input, output, reasoning, cache: { read, write } };
}

function call(callID: string, toolName: string, allocated: number, mcp: boolean): Obj {
  const row: Obj = { callID, allocated, eligible: true, weight: 10, allocationClass: "estimated" };
  return {
    callID,
    sessionID: CURRENT,
    assistantMessageID: `${callID}_msg`,
    stepKey: "step_current_1",
    toolName,
    identity: mcp
      ? { sourceClass: "mcp_resolved", serverKey: "srv_alpha" }
      : { sourceClass: "native", serverKey: null },
    allocation: { classification: "estimated", row },
  };
}

function step(options: Obj = {}): Obj {
  const stepKey = String(options.stepKey ?? "step_current_1");
  const sessionID = String(options.sessionID ?? CURRENT);
  return {
    stepKey,
    sessionID,
    assistantMessageID: `${stepKey}_msg`,
    measuredOutput: 20,
    nativeUsage: options.nativeUsage === null ? undefined : options.nativeUsage ?? native(),
    allocation: { allocated: 20, unallocated: 0, status: "incomplete" },
    toolCalls: options.toolCalls ?? [],
    conservation: { allocated: 20, unallocated: 0, equalsOutput: true, status: "incomplete" },
  };
}

function snapshot(overrides: Obj = {}): Obj {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [{ code: "allocation_incomplete", sessions: [CURRENT], detail: "RAW_DETAIL_SENTINEL" }],
    diagnostics: {},
    measuredSteps: [step()],
    unavailableSteps: [],
    unattributedOutput: 77,
    mcpRollups: [{ serverKey: "srv_alpha", sourceClass: "mcp_resolved", allocated: 30, calls: 1, minConfidence: "high" }],
    correctionCount: 1111,
    conflictCount: 2222,
    expiryCount: 3333,
    evictionCount: 4444,
    limitations: ["verbose limitation paragraph"],
    ...overrides,
  };
}

function forbiddenSections(out: string): void {
  for (const needle of [
    CURRENT, "schema", "2.4.1", "INCOMPLETE", "Why:", "conservation", "unallocated",
    "run-wide", "status", "limitation", "Native cost", "eligible", "reason code",
    "DIAGNOSTICS", "CLASSIFICATION", "ATTRIBUTION", "ACCOUNTING",
  ]) {
    assert.equal(out.includes(needle), false, `removed section leaked: ${needle}\n${out}`);
  }
}

test("M6-09 formatStats current-session priority: other sessions are never displayed", () => {
  const out = formatStats(snapshot({
    measuredSteps: [step({ stepKey: "step_current_1" }), step({ stepKey: "step_other_1", sessionID: OTHER, nativeUsage: native(5000, 5000, 5000, 5000, 5000) })],
  }), CURRENT);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.equal(out.includes(OTHER), false);
  assert.equal(out.includes("Prompt 2"), false);
  assert.equal(out.includes("25,000"), false);
  forbiddenSections(out);
});

test("M6-10 formatStats estimated tool/MCP handling uses ~ and never says measured", () => {
  const out = formatStats(snapshot({
    measuredSteps: [step({
      toolCalls: [call("call_tool", "Grep", 210, false), call("call_mcp", "context7", 120, true)],
    })],
  }), CURRENT);
  assert.match(out, /Tools: Grep ~210/);
  assert.match(out, /MCP: srv_alpha ~120/);
  assert.doesNotMatch(out, /\(measured\)/);
  assert.doesNotMatch(out, /measured/i);
  forbiddenSections(out);
});

test("M6-11 formatStats missing native usage is unavailable, never inferred or zero", () => {
  const out = formatStats(snapshot({ measuredSteps: [step({ nativeUsage: null })] }), CURRENT);
  assert.match(out, /Prompt 1 — token usage unavailable/);
  assert.doesNotMatch(out, /Prompt 1 — 0 tokens/);
  forbiddenSections(out);
});

test("M6-12 formatStats unavailable tool rows are omitted without reason codes", () => {
  const unavailable: Obj = {
    callID: "call_unavailable",
    toolName: "hidden_tool",
    identity: { sourceClass: "native", serverKey: null },
    allocation: { classification: "unavailable", row: null, reason: "nested_codemode_not_model_emitted" },
  };
  const out = formatStats(snapshot({ measuredSteps: [step({ toolCalls: [unavailable] })] }), CURRENT);
  assert.match(out, /Tools: None/);
  assert.equal(out.includes("hidden_tool"), false);
  assert.equal(out.includes("nested_codemode"), false);
  forbiddenSections(out);
});

test("M6-13 formatStats omits conservation warnings entirely", () => {
  const out = formatStats(snapshot(), CURRENT);
  assert.equal(out.includes("conservation"), false);
  assert.equal(out.includes("warning"), false);
  forbiddenSections(out);
});

test("M6-14 formatStats MCP estimate is not added to native prompt total", () => {
  const out = formatStats(snapshot({
    measuredSteps: [step({ toolCalls: [call("call_mcp", "context7", 20, true)] })],
  }), CURRENT);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.match(out, /MCP: srv_alpha ~20/);
  assert.equal(out.includes("140 tokens"), false);
  assert.equal(out.includes("mcp_resolved"), false);
  forbiddenSections(out);
});

test("M6-15 formatStats omits status and finality reasons", () => {
  const out = formatStats(snapshot(), CURRENT);
  assert.equal(out.includes("allocation_incomplete"), false);
  assert.equal(out.includes("RAW_DETAIL_SENTINEL"), false);
  forbiddenSections(out);
});

test("M6-16 formatStats historical v1 shows no figures or version details", () => {
  const out = formatStats(snapshot({ schemaVersion: 1, measuredSteps: [step()] }), CURRENT);
  assert.match(out, /No completed prompts for this session yet/);
  assert.equal(out.includes("120"), false);
  assert.equal(out.includes("v1"), false);
  forbiddenSections(out);
});

test("M6-17 formatStats privacy: no sentinel, path or credential appears", () => {
  const sentinels = ["RAW_PROMPT", "TOOL_ARG", "CREDENTIAL", "/home/kd/", "Bearer ", "sk-", "eyJ"];
  const out = formatStats(snapshot({
    finalityReasons: [{ code: "allocation_incomplete", sessions: [CURRENT], detail: "RAW_PROMPT" }],
    mcpRollups: [{ serverKey: "srv_alpha", note: "TOOL_ARG" }],
    limitations: ["CREDENTIAL"],
  }), CURRENT);
  for (const bad of sentinels) assert.equal(out.includes(bad), false);
  forbiddenSections(out);
});

test("M6-18 formatStats determinism: shuffled arrays produce byte-identical output", () => {
  const a = step({ stepKey: "step_a", toolCalls: [call("c2", "Zebra", 5, false), call("c1", "Alpha", 7, false)] });
  const b = step({ stepKey: "step_b", toolCalls: [call("c3", "context7", 9, true)] });
  assert.equal(
    formatStats(snapshot({ measuredSteps: [a, b] }), CURRENT),
    formatStats(snapshot({ measuredSteps: [b, a] }), CURRENT),
  );
});
