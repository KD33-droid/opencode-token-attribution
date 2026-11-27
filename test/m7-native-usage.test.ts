/**
 * M7 supplementary native usage: preservation, derived total, formatting and
 * accounting-boundary tests. No live OpenCode, credentials, network or writes.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import tuiPlugin from "../plugins/token-attribution-correlator/tui/index.ts";
import { buildAttributionSnapshot, type SnapshotInput } from "../src/report/index.ts";
import { formatStats } from "../src/report/format-snapshot.ts";

const SESSION = "ses_native_7f3a";
const OTHER = "ses_other_91c2";

function tokens(input = 100, output = 20, reasoning = 5, read = 80, write = 10) {
  return { input, output, reasoning, cache: { read, write } };
}

function step(sessionID = SESSION, usage: unknown = tokens(), costUSD: unknown = 0.001, output = 20) {
  return {
    stepKey: `${sessionID}:msg_1`,
    sessionID,
    assistantMessageID: "msg_1",
    output,
    tokens: usage,
    costUSD,
    rank: 1 as const,
  };
}

function allocation(output = 20, allocated = 12) {
  const row = { callID: "call_1", allocated, eligible: true, weight: 10, allocationClass: "estimated" };
  return {
    stepKey: `${SESSION}:msg_1`,
    output,
    rows: [row],
    allocated,
    unallocated: output - allocated,
    status: "incomplete" as const,
    method: "output_weight_largest_remainder_v1" as const,
    reasons: [],
  };
}

function snapshotInput(overrides: Record<string, unknown> = {}): SnapshotInput {
  return {
    steps: [step()],
    calls: [],
    allocationResults: [allocation()],
    registry: { toolList: [], mcpList: null },
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
    ledgerSnapshot: { sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0 },
    reconciliation: [],
    unavailableSteps: [],
    terminalEvidenceSessions: [SESSION],
    evictionRecords: [],
    diagnostics: {
      collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural", partialConsumption: false },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: { consistent_diagnostic: 1, indeterminate: 0, negative_residual: 0, missing_snapshot: 0, invalid_inputs: 0 },
        negativeResidualSessions: [], indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    },
    ...overrides,
  } as unknown as SnapshotInput;
}

function reportSnapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "attribution_snapshot",
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION] }],
    diagnostics: {
      collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural" },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: { verdicts: { consistent_diagnostic: 1 }, negativeResidualSessions: [], indeterminateSessions: [] },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
      unavailableSteps: { total: 0, emitted: 0, truncated: false },
    },
    measuredSteps: [{
      stepKey: "step_1",
      sessionID: SESSION,
      assistantMessageID: "msg_1",
      measuredOutput: 20,
      nativeUsage: tokens(),
      nativeCostUSD: 0.001,
      allocation: { allocated: 12, unallocated: 8, status: "incomplete" },
      toolCalls: [],
      conservation: { allocated: 12, unallocated: 8, equalsOutput: true, status: "incomplete" },
    }],
    unavailableSteps: [],
    unattributedOutput: 0,
    mcpRollups: [],
    correctionCount: 0,
    conflictCount: 0,
    expiryCount: 0,
    evictionCount: 0,
    limitations: [
      "Tool/MCP token values are estimated, never measured",
      "input, reasoning and cache buckets remain unattributed at tool level",
    ],
    ...overrides,
  };
}

test("M7-01: all five native buckets and native cost survive snapshot finalization", () => {
  const snapshot = buildAttributionSnapshot(snapshotInput());
  const s = snapshot.measuredSteps[0];
  assert.deepEqual(s.nativeUsage, tokens());
  assert.equal(s.nativeCostUSD, 0.001);
  assert.equal(s.measuredOutput, 20);
  assert.deepEqual(s.conservation, { allocated: 12, unallocated: 8, equalsOutput: true, status: "incomplete" });
  assert.equal(s.allocation.allocated, 12);
});

test("M7-02: missing or malformed native fields stay absent, never zero-filled", () => {
  const missing = buildAttributionSnapshot(snapshotInput({ steps: [step(SESSION, tokens(), null)] }));
  assert.equal(missing.measuredSteps[0].nativeUsage !== undefined, true);
  assert.equal("nativeCostUSD" in missing.measuredSteps[0], false);

  const malformed = buildAttributionSnapshot(snapshotInput({
    steps: [step(SESSION, { input: 100, output: 20, reasoning: 5, cache: { read: "bad", write: 10 } }, null)],
  }));
  assert.equal("nativeUsage" in malformed.measuredSteps[0], false);
  assert.equal("nativeCostUSD" in malformed.measuredSteps[0], false);

  const divergent = buildAttributionSnapshot(snapshotInput({
    steps: [step(SESSION, tokens(100, 37, 5, 80, 10), 0.001, 20)],
  }));
  assert.equal(divergent.measuredSteps[0].nativeUsage?.output, 37);
  assert.equal(divergent.measuredSteps[0].measuredOutput, 20);
  const partialBucket = buildAttributionSnapshot(snapshotInput({
    steps: [step(SESSION, { input: 100, output: 20, reasoning: Number.NaN, cache: { read: 0, write: 0 } }, null)],
  }));
  assert.equal("nativeUsage" in partialBucket.measuredSteps[0], false);
});

test("M7-03: supplementary usage does not change deterministic allocation or conservation", () => {
  const withUsage = buildAttributionSnapshot(snapshotInput());
  const withoutUsage = buildAttributionSnapshot(snapshotInput({ steps: [step(SESSION, null, null)] }));
  assert.equal(JSON.stringify(withUsage.measuredSteps[0].conservation), JSON.stringify(withoutUsage.measuredSteps[0].conservation));
  assert.equal(withUsage.unattributedOutput, withoutUsage.unattributedOutput);
  const repeat = buildAttributionSnapshot(snapshotInput());
  assert.equal(JSON.stringify(withUsage), JSON.stringify(repeat));
});

test("M7-04: complete native usage renders as a compact per-prompt total", () => {
  const out = formatStats(reportSnapshot(), SESSION);
  assert.match(out, /^Token Usage\n\nPrompt 1 — 215 tokens/);
  assert.equal(out.includes("230"), false);
  assert.equal(out.includes("445"), false);
  assert.equal(out.includes("Native cost"), false);
  assert.equal(out.includes("SESSION NATIVE USAGE"), false);
  for (const bad of ["schema", "status", "Why:", "conservation", "unallocated", "limitation", "cost"]) {
    assert.equal(out.toLowerCase().includes(bad.toLowerCase()), false);
  }
});

test("M7-05: old schema v2 snapshots without native fields remain readable", () => {
  const old = reportSnapshot();
  delete (old.measuredSteps as Array<Record<string, unknown>>)[0].nativeUsage;
  delete (old.measuredSteps as Array<Record<string, unknown>>)[0].nativeCostUSD;
  const out = formatStats(old, SESSION);
  assert.match(out, /Prompt 1 — token usage unavailable/);
  assert.match(out, /Tools: None/);
  assert.match(out, /MCP: None/);
});

test("M7-06: partial native buckets are reported as unavailable", () => {
  const partial = reportSnapshot();
  (partial.measuredSteps as Record<string, unknown>[])[0].nativeUsage = {
    ...tokens(), reasoning: undefined,
  };
  const out = formatStats(partial, SESSION);
  assert.match(out, /Prompt 1 — token usage unavailable/);
  assert.equal(out.includes("215 tokens"), false);
});

test("M7-07: MCP estimates and run-wide unallocated never inflate prompt totals", () => {
  const out = formatStats(reportSnapshot({
    mcpRollups: [{ serverKey: "srv_alpha", sourceClass: "mcp_resolved", allocated: 30, calls: 1, minConfidence: "high" }],
    unattributedOutput: 150,
  }), SESSION);
  assert.match(out, /Prompt 1 — 215 tokens/);
  for (const bad of ["245", "365", "150"]) assert.equal(out.includes(bad), false);
});

test("M7-08: native usage output carries no injected content sentinels or paths", () => {
  const snapshot = reportSnapshot({
    finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION], detail: "RAW_PROMPT_SENTINEL" }],
    mcpRollups: [{ serverKey: "srv_alpha", sourceClass: "mcp_resolved", allocated: 30, calls: 1, minConfidence: "high", note: "TOOL_ARG_SENTINEL" }],
  });
  (snapshot.measuredSteps as Record<string, unknown>[])[0].nativeUsage = {
    ...tokens(), note: "CREDENTIAL_SENTINEL", path: "/home/kd/secret",
  };
  const out = formatStats(snapshot, SESSION);
  for (const bad of ["RAW_PROMPT_SENTINEL", "TOOL_ARG_SENTINEL", "CREDENTIAL_SENTINEL", "/home/kd/", "Bearer ", "sk-", "eyJ"]) {
    assert.equal(out.includes(bad), false);
  }
  assert.match(out, /Prompt 1 — 215 tokens/);
});

test("M7-09: multiple prompts, tools and MCPs render deterministically", () => {
  const first = (reportSnapshot().measuredSteps as Record<string, unknown>[])[0];
  const second = { ...first, stepKey: "step_2" };
  (first as Record<string, unknown>).toolCalls = [
    { callID: "c1", toolName: "Grep", identity: { sourceClass: "native" }, allocation: { classification: "estimated", row: { allocated: 12, allocationClass: "estimated" } } },
  ];
  (second as Record<string, unknown>).toolCalls = [
    { callID: "c2", toolName: "context7", identity: { sourceClass: "mcp_resolved", serverKey: "context7" }, allocation: { classification: "estimated", row: { allocated: 30, allocationClass: "estimated" } } },
  ];
  const a = formatStats(reportSnapshot({ measuredSteps: [first, second] }), SESSION);
  const b = formatStats(reportSnapshot({ measuredSteps: [second, first] }), SESSION);
  assert.equal(a, b);
  assert.match(a, /Prompt 1 — 215 tokens/);
  assert.match(a, /Prompt 2 — 215 tokens/);
  assert.match(a, /Tools: Grep ~12/);
  assert.match(a, /MCP: context7 ~30/);
});

test("M7-10: TUI dialog delivers compact usage via buildStatsText", () => {
  const dir = mkdtempSync(join(tmpdir(), "m7-native-tui-"));
  try {
    const file = join(dir, "attribution.jsonl");
    writeFileSync(file, `${JSON.stringify({ kind: "setup" })}\n${JSON.stringify(reportSnapshot())}\n`, "utf8");
    const alerts: Array<{ title: string; message: string }> = [];
    const commands: any[] = [];
    let disposed = 0;
    const ctx: any = {
      options: { attributionLog: file },
      keymap: { layer: (factory: () => any) => { commands.push(...(factory().commands ?? [])); } },
      ui: {
        slot: (claim: any) => { claim.render({}); return () => { disposed += 1; }; },
        router: { current: () => ({ type: "session", sessionID: SESSION }) },
        dialog: { alert: (input: { title: string; message: string }) => { alerts.push(input); } },
      },
    };
    const cleanup = (tuiPlugin.setup as any)(ctx);
    assert.equal(commands.length, 1);
    commands[0].run();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].title, "Token Attribution — /ta-stats");
    assert.match(alerts[0].message, /^Token Usage\n\nPrompt 1 — 215 tokens/);
    assert.equal(alerts[0].message.includes(file), false);
    cleanup();
    assert.equal(disposed, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
