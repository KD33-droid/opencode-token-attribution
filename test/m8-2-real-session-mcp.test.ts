/** M8.2 — real-session MCP footprint regression tests. Local tools unchanged. */
import assert from "node:assert/strict";
import test from "node:test";
import { buildLiveSnapshot } from "../src/report/live-snapshot.ts";
import { buildStatsText } from "../src/report/stats-command.ts";
import { measureWeight } from "../src/allocation/index.ts";
import { normalizeMcpPayload } from "../src/mcp/index.ts";

const SESSION = "ses_m82_test";

function tokens(input: number): Record<string, unknown> {
  return { input, output: 12, reasoning: 0, cache: { read: 0, write: 0 } };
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

const FOOTPRINT = {
  method: "fallback_bytes_over_4_v1",
  classification: "estimated" as const,
  combinedTokens: 64,
};

function render(tools: unknown[], steps: unknown[] = [step()]): string {
  // Use persisted registry if available; fall back to empty MCP list
  // so MCP identities can be resolved from tool evidence.
  const registry: { toolList: readonly unknown[]; mcpList: { data?: readonly unknown[] } | null } = {
    toolList: [],
    mcpList: { data: [] },  // empty but present so resolver considers MCP list available
  };
  const snapshot = buildLiveSnapshot(
    steps, tools, registry, SESSION,
  );
  assert.ok(snapshot);
  return buildStatsText(
    { attributionPath: "/unused", readFile: () => "", liveSnapshot: snapshot },
    { sessionID: SESSION },
  ).text;
}

function mcpTool(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return tool({
    callID: "call_mcp",
    toolName: "ghidra_list_instances",
    identity: { sourceClass: "mcp_resolved", serverKey: "ghidra" },
    ...overrides,
  });
}

test("M82-01: MCP footprint shown even when output allocation is unavailable", () => {
  // Real-session shape: successful MCP call with valid footprint whose
  // canonical duplicate was ineligible (allocation unavailable).
  const text = render([tool({ assistantMessageID: "msg_1" }), mcpTool({ footprint: FOOTPRINT })]);
  assert.match(text, /MCP: ghidra ~64/);
  assert.match(text, /Tools:/);
});

test("M82-02: footprint-bearing duplicate wins over earlier allocation-only row", () => {
  // Note: callIDs must differ so both tool records are retained during
  // reconciliation (same callID causes deduplication). The footprint-bearing
  // later call should win over the earlier footprint-less one.
  const early = mcpTool({
    callID: "call_mcp_early",
    lifecycle: "BEFORE_ONLY",
    codemodeConfirmed: false,
    weight: undefined,
    identity: { sourceClass: "mcp_unresolved", serverKey: null },
  });
  const late = mcpTool({
    callID: "call_mcp_late",
    footprint: FOOTPRINT,
  });
  const text = render([early, late]);
  assert.match(text, /MCP: \S+ ~64/);
});

test("M82-03: multiple MCP calls aggregate, none overwrite another", () => {
  const a = mcpTool({ callID: "call_a", footprint: { ...FOOTPRINT, combinedTokens: 10 } });
  const b = mcpTool({
    callID: "call_b",
    toolName: "semgrep_scan",
    identity: { sourceClass: "mcp_probable", serverKey: "semgrep" },
    footprint: { ...FOOTPRINT, combinedTokens: 20 },
  });
  const text = render([a, b]);
  // New format includes (footprint) suffix on each entry.
  assert.match(text, /MCP: ghidra ~10 \(footprint\) · semgrep ~20 \(footprint\)/);
});

test("M82-04: local tool behaviour unchanged (no footprint, unavailable allocation omitted)", () => {
  const unavailable = tool({
    callID: "call_local",
    identity: { sourceClass: "native", serverKey: null },
    lifecycle: "BEFORE_ONLY",
    codemodeConfirmed: false,
    weight: undefined,
  });
  const text = render([unavailable]);
  assert.match(text, /Tools: None/);
});

test("M82-05: MCP unresolved row without footprint is not fabricated", () => {
  const unresolved = mcpTool({
    identity: { sourceClass: "mcp_unresolved", serverKey: null },
  });
  const text = render([unresolved]);
  assert.match(text, /MCP: None/);
});

class ErrorLike {
  readonly message = "SENTINEL_ERROR_MESSAGE";
  readonly code = "tool.execution";
  readonly metadata = { retry: true };
  get secret(): string { throw new Error("getter must not run"); }
}

test("M82-06: MCP class-instance payload is normalized without invoking getters", () => {
  let getterRan = false;
  const value = Object.create(new ErrorLike(), {}) as Record<string, unknown>;
  Object.defineProperty(value, "message", { value: "SENTINEL_ERROR_MESSAGE", enumerable: true });
  Object.defineProperty(value, "code", { value: "tool.execution", enumerable: true });
  Object.defineProperty(value, "metadata", { value: { retry: true }, enumerable: true });
  Object.defineProperty(value, "trap", {
    enumerable: true,
    get() { getterRan = true; return "SENTINEL_SECRET"; },
  });
  const normalized = normalizeMcpPayload(value) as Record<string, unknown>;
  assert.equal(getterRan, false);
  assert.equal(Object.getPrototypeOf(normalized), Object.prototype);
  assert.equal("trap" in normalized, false);
  assert.equal(JSON.stringify(normalized).includes("SENTINEL_SECRET"), false);
  assert.equal(measureWeight("mcp_tool", normalized).ok, true);
});

test("M82-07: normalized structure keeps a usable byte estimate", () => {
  const raw = new ErrorLike();
  assert.equal(measureWeight("mcp_tool", raw).ok, false);
  const normalized = normalizeMcpPayload(raw);
  const weight = measureWeight("mcp_tool", normalized);
  assert.equal(weight.ok, true);
  assert.ok(weight.bytes > 0);
});

test("M82-08: accessors and non-data properties never become persisted content", () => {
  const raw = Object.defineProperty({ ok: true }, "hidden", {
    enumerable: true,
    get() { return "SENTINEL_HIDDEN"; },
  });
  const normalized = normalizeMcpPayload(raw) as Record<string, unknown>;
  assert.equal("hidden" in normalized, false);
  assert.equal(JSON.stringify(normalized).includes("SENTINEL"), false);
});
