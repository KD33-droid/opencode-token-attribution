/**
 * Regression tests for live local-tool and native-MCP attribution.
 * Records mirror the correlator's real JSONL shapes, including durable refs
 * and emit-time identity. No fabricated rendered output.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildLiveSnapshot } from "../src/report/live-snapshot.ts";
import { buildStatsText } from "../src/report/stats-command.ts";

const SESSION = "ses_live_both";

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

function registry(): { toolList: unknown[]; mcpList: { data: unknown[] } | null } {
  return { toolList: [], mcpList: { data: [{ name: "semgrep", status: { status: "connected" } }] } };
}

function snapshotOf(tools: unknown[], ledger: unknown[] = [step()]) {
  const snapshot = buildLiveSnapshot(ledger, tools, registry(), SESSION);
  assert.ok(snapshot, "live snapshot expected");
  return snapshot as {
    measuredSteps: Array<{
      measuredOutput: number;
      nativeUsage?: { input: number };
      toolCalls: Array<{
        callID: string;
        toolName: string;
        identity: { sourceClass: string; serverKey?: string | null };
        allocation: { classification: string; row: { allocated: number } | null };
      }>;
    }>;
  };
}

function textOf(snapshot: unknown): string {
  return buildStatsText(
    { attributionPath: "/unused", readFile: () => "", liveSnapshot: snapshot },
    { sessionID: SESSION },
  ).text;
}

test('LT-MCP-01: durable cross-channel record is preserved and reconciled live', () => {
  const durable = tool({
    assistantMessageID: "msg_durable",
    callID: "call_x",
    codemodeConfirmed: false,
    weight: undefined,
    durable: { aggregateID: "msg_durable", seq: 10, version: 1 },
    identity: { sourceClass: "native", serverKey: null },
  });
  const hook = tool({ assistantMessageID: "msg_1", callID: "call_x" });
  const snapshot = snapshotOf([durable, hook], [step("msg_durable")]);
  const calls = snapshot.measuredSteps[0].toolCalls;
  assert.equal(calls.length, 1, "duplicate call must be reconciled to one estimated row");
  assert.equal(calls[0].allocation.classification, "estimated");
  assert.ok(calls[0].allocation.row && calls[0].allocation.row.allocated > 0);
});

test('LT-MCP-02: emit-time MCP identity is consumed without a TUI tool registry', () => {
  const mcp = tool({
    callID: "call_mcp",
    toolName: "semgrep_scan",
    identity: { sourceClass: "mcp_probable", serverKey: "semgrep" },
  });
  const snapshot = snapshotOf([mcp]);
  const call = snapshot.measuredSteps[0].toolCalls[0];
  assert.equal(call.identity.sourceClass, "mcp_probable");
  assert.equal(call.identity.serverKey, "semgrep");
  assert.match(textOf(snapshot), /MCP: semgrep ~\d+/);
});

test('LT-MCP-03: stored native identity prevents MCP misclassification', () => {
  const local = tool({
    toolName: "read_file",
    identity: { sourceClass: "native", serverKey: null },
  });
  const snapshot = snapshotOf([local]);
  const call = snapshot.measuredSteps[0].toolCalls[0];
  assert.equal(call.identity.sourceClass, "native");
  assert.match(textOf(snapshot), /Tools: read_file ~\d+/);
  assert.match(textOf(snapshot), /MCP: None/);
});

test('LT-MCP-04: local and MCP estimates coexist in one session', () => {
  const local = tool({ callID: "call_local", toolName: "shell", identity: { sourceClass: "native", serverKey: null } });
  const mcp = tool({
    callID: "call_mcp",
    toolName: "semgrep_scan",
    identity: { sourceClass: "mcp_probable", serverKey: "semgrep" },
  });
  const snapshot = snapshotOf([local, mcp]);
  const text = textOf(snapshot);
  assert.match(text, /Prompt 1 — \d+ tokens/);
  assert.match(text, /Tools: shell ~\d+/);
  assert.match(text, /MCP: semgrep ~\d+/);
  assert.equal(snapshot.measuredSteps[0].toolCalls.length, 2);
});

test('LT-MCP-05: multiple tools and multiple MCP calls are handled', () => {
  const calls = [
    tool({ callID: "a", toolName: "read", identity: { sourceClass: "native", serverKey: null } }),
    tool({ callID: "b", toolName: "grep", identity: { sourceClass: "native", serverKey: null } }),
    tool({ callID: "c", toolName: "alpha", identity: { sourceClass: "mcp_probable", serverKey: "srv_a" } }),
    tool({ callID: "d", toolName: "beta", identity: { sourceClass: "mcp_probable", serverKey: "srv_b" } }),
  ];
  const text = textOf(snapshotOf(calls));
  assert.match(text, /Tools: grep ~\d+ \(allocation share\) · read ~\d+ \(allocation share\)/);
  assert.match(text, /MCP: srv_a ~\d+ \(allocation share\) · srv_b ~\d+ \(allocation share\)/);
});

test('LT-MCP-06: ambiguous MCP identity remains conservative', () => {
  const ambiguous = tool({
    toolName: "weird_tool",
    namespaceRaw: undefined,
    identity: { sourceClass: "mcp_unresolved", serverKey: null },
  });
  const snapshot = snapshotOf([ambiguous]);
  assert.equal(snapshot.measuredSteps[0].toolCalls[0].allocation.classification, "unavailable");
  const text = textOf(snapshot);
  assert.equal(text.includes("weird_tool"), false, "unresolved identity must not be asserted as attribution");
});

test('LT-MCP-07: finalized records are never added to live attribution', () => {
  const finalized = {
    kind: "attribution_snapshot", schemaVersion: 2, status: "final",
    measuredSteps: [{ ...step(), measuredOutput: 9999, nativeUsage: tokens(9999) }],
  };
  const snapshot = snapshotOf([tool({ ...finalized })]);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, 20);
  assert.equal(snapshot.measuredSteps[0].nativeUsage?.input, 100);
  assert.equal(textOf(snapshot).includes("9999"), false);
});

test('LT-MCP-08: privacy sentinels in identity fields are not displayed', () => {
  const mcp = tool({
    callID: "call_mcp",
    toolName: "semgrep_scan",
    identity: {
      sourceClass: "mcp_probable",
      serverKey: "semgrep",
      note: "RAW_PROMPT_SENTINEL",
      path: "/private/path",
    },
  });
  const text = textOf(snapshotOf([mcp]));
  for (const needle of ["RAW_PROMPT_SENTINEL", "/private/path"]) {
    assert.equal(text.includes(needle), false);
  }
});

test('LT-MCP-09: prompt input and delta remain unchanged with both categories', () => {
  const local = tool({ callID: "a", toolName: "shell", identity: { sourceClass: "native", serverKey: null } });
  const mcp = tool({ callID: "b", toolName: "semgrep_scan", identity: { sourceClass: "mcp_probable", serverKey: "semgrep" } });
  const snapshot = buildLiveSnapshot(
    [step("msg_1", 100), step("msg_2", 140)],
    [local, { ...mcp, assistantMessageID: "msg_2" }],
    registry(),
    SESSION,
  );
  const text = textOf(snapshot);
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.match(text, /Prompt 2 — 140 tokens \(\+40\)/);
});
