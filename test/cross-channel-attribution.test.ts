/**
 * Regression tests for cross-system tool/MCP attribution loss.
 *
 * Reproduces the case where hook and durable channels use different
 * assistantMessageIDs for the same call. No credentials, network or live TUI.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { reconcileCrossChannelCalls } from "../src/tools/cross-channel.ts";
import type { ToolCallRecord } from "../src/tools/types.ts";
import { buildAttributionSnapshot, type SnapshotInput } from "../src/report/index.ts";
import { formatStats } from "../src/report/format-snapshot.ts";
import { allocateStepOutput } from "../src/allocation/index.ts";

const SESSION = "ses_cross_channel";
const DURABLE_MSG = "msg_durable";
const HOOK_MSG = "msg_hook";

function call(overrides: Partial<ToolCallRecord>): ToolCallRecord {
  return {
    key: "placeholder",
    sessionID: SESSION,
    assistantMessageID: DURABLE_MSG,
    callID: "call_1",
    toolName: "srv_tool",
    codemode: false,
    codemodeConfirmed: false,
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    startedOrdinal: 1,
    evidence: [],
    confidence: "high",
    corrections: 0,
    ...overrides,
  };
}

function splitCalls(namespaceRaw?: string): ToolCallRecord[] {
  return [
    call({
      key: "durable",
      assistantMessageID: DURABLE_MSG,
      durable: { aggregateID: DURABLE_MSG, seq: 10, version: 1 },
      toolName: "srv_tool",
    }),
    call({
      key: "hook",
      assistantMessageID: HOOK_MSG,
      codemodeConfirmed: true,
      weight: { ok: true, bytes: 100 },
      namespaceRaw,
      startedOrdinal: 2,
      evidence: ["before", "after"],
    }),
  ];
}

function snapshotInput(
  messageID: string,
  calls: Record<string, unknown>[],
  rows: Array<{ callID: string; allocated: number; eligible: boolean; weight: number | null; allocationClass: "estimated" | "unavailable" }>,
): SnapshotInput {
  return {
    steps: [{
      stepKey: `${SESSION}:${messageID}`,
      sessionID: SESSION,
      assistantMessageID: messageID,
      output: 20,
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      costUSD: 0,
      rank: 1,
    }],
    calls: calls as unknown as SnapshotInput["calls"],
    allocationResults: [{
      stepKey: `${SESSION}:${messageID}`,
      output: 20,
      rows,
      allocated: 20,
      unallocated: 0,
      status: "final",
      method: "output_weight_largest_remainder_v1",
      reasons: [],
    }],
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
  };
}

function stepCall(call: ToolCallRecord, sourceClass: "native" | "mcp_probable"): Record<string, unknown> {
  return {
    callID: call.callID,
    sessionID: call.sessionID,
    assistantMessageID: call.assistantMessageID,
    toolName: call.toolName,
    identity: sourceClass === "mcp_probable"
      ? { sourceClass, serverKey: "srv_alpha" }
      : { sourceClass: "native", serverKey: null },
    allocation: {
      classification: "estimated",
      row: { callID: call.callID, allocated: 20, eligible: true, weight: 10, allocationClass: "estimated" as const },
    },
  };
}

test("CC-01: hook facts are promoted onto the durable record and duplicate is removed", () => {
  const out = reconcileCrossChannelCalls(splitCalls("srv__tool"));
  assert.equal(out.length, 1);
  assert.equal(out[0].assistantMessageID, DURABLE_MSG);
  assert.equal(out[0].codemodeConfirmed, true);
  assert.equal(out[0].namespaceRaw, "srv__tool");
  assert.equal(out[0].weight?.ok, true);
  assert.equal(out[0].durable?.seq, 10);
  assert.equal(out[0].lifecycle, "COMPLETED_LIFECYCLE");
});

test("CC-02: matching assistantMessageIDs are left unchanged", () => {
  const calls = splitCalls("srv__tool").map((c) => ({ ...c, assistantMessageID: DURABLE_MSG }));
  const out = reconcileCrossChannelCalls(calls);
  assert.equal(out.length, 2);
  assert.deepEqual(out, calls);
});

test("CC-03: ambiguous groups are not guessed", () => {
  const extraHook = call({ key: "hook2", assistantMessageID: HOOK_MSG, codemodeConfirmed: true, startedOrdinal: 3 });
  const out = reconcileCrossChannelCalls([...splitCalls(), extraHook]);
  assert.equal(out.length, 3);
});

test("CC-04: reconciled tool attribution survives snapshot finalization and display", () => {
  const merged = reconcileCrossChannelCalls(splitCalls())[0];
  const rows = [{ callID: merged.callID, allocated: 20, eligible: true, weight: 10, allocationClass: "estimated" as const }];
  const snapshot = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [stepCall(merged, "native")], rows));
  const record = snapshot.measuredSteps[0];
  assert.equal(record.toolCalls.length, 1);
  assert.equal(record.toolCalls[0].allocation.classification, "estimated");
  assert.equal(record.conservation.equalsOutput, true);
  const out = formatStats(snapshot, SESSION);
  assert.match(out, /Prompt 1 — 100 tokens/);
  assert.match(out, /Tools: srv_tool ~20/);
  assert.match(out, /MCP: None/);
  assert.equal(record.measuredOutput, 20);
});

test("CC-05: reconciled MCP identity survives finalization and is displayed separately", () => {
  const merged = reconcileCrossChannelCalls(splitCalls("srv__tool"))[0];
  const rows = [{ callID: merged.callID, allocated: 20, eligible: true, weight: 10, allocationClass: "estimated" as const }];
  const snapshot = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [stepCall(merged, "mcp_probable")], rows));
  const out = formatStats(snapshot, SESSION);
  assert.match(out, /Tools: None/);
  assert.match(out, /MCP: srv_alpha ~20/);
  assert.equal(out.includes("100 tokens"), true);
});

test("CC-06: mixed native and MCP calls coexist and attach to the correct prompt", () => {
  const tool = { ...reconcileCrossChannelCalls(splitCalls())[0], callID: "call_tool", key: "tool" };
  const mcp = { ...reconcileCrossChannelCalls(splitCalls("srv__tool"))[0], callID: "call_mcp", key: "mcp" };
  const rows = [
    { callID: "call_tool", allocated: 10, eligible: true, weight: 10, allocationClass: "estimated" as const },
    { callID: "call_mcp", allocated: 10, eligible: true, weight: 10, allocationClass: "estimated" as const },
  ];
  const snapshot = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [
    stepCall(tool, "native"), stepCall(mcp, "mcp_probable"),
  ], rows));
  const out = formatStats(snapshot, SESSION);
  assert.match(out, /Tools: srv_tool ~10/);
  assert.match(out, /MCP: srv_alpha ~10/);
  assert.equal(out.includes("~20"), false);
});

test("CC-07: missing reconciliation leaves attribution unavailable honestly", () => {
  const durable = splitCalls()[0];
  const rows: Array<{ callID: string; allocated: number; eligible: boolean; weight: number | null; allocationClass: "estimated" | "unavailable" }> = [];
  const snapshot = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [stepCall(durable, "native")], rows));
  const out = formatStats(snapshot, SESSION);
  assert.match(out, /Tools: None/);
  assert.match(out, /MCP: None/);
  assert.match(out, /Prompt 1 — 100 tokens/);
});

test("CC-08: native input delta is unaffected by reconciliation", () => {
  const merged = reconcileCrossChannelCalls(splitCalls())[0];
  const rows = [{ callID: merged.callID, allocated: 20, eligible: true, weight: 10, allocationClass: "estimated" as const }];
  const first = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [stepCall(merged, "native")], rows));
  const second = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [stepCall(merged, "native")], rows));
  const a = { ...first, measuredSteps: [...first.measuredSteps] };
  const b = { ...second, measuredSteps: [...second.measuredSteps] };
  (b.measuredSteps as unknown as Array<Record<string, unknown>>)[0].nativeUsage = {
    input: 140, output: 20, reasoning: 0, cache: { read: 0, write: 0 },
  };
  assert.match(formatStats(a, SESSION), /Prompt 1 — 100 tokens\n/);
  assert.match(formatStats(b, SESSION), /Prompt 1 — 140 tokens\n/);
});

test("CC-09: an already-confirmed anchor is not overwritten by a stray hook", () => {
  const anchor = call({ key: "durable", durable: { aggregateID: DURABLE_MSG, seq: 1, version: 1 } });
  const sameIdentityHook = call({ key: "hook_same", assistantMessageID: DURABLE_MSG, codemodeConfirmed: true, weight: { ok: true, bytes: 50 } });
  const strayHook = call({ key: "hook_stray", assistantMessageID: HOOK_MSG, codemodeConfirmed: true, weight: { ok: true, bytes: 999 }, namespaceRaw: "other__tool" });
  const out = reconcileCrossChannelCalls([anchor, sameIdentityHook, strayHook]);
  assert.equal(out.length, 3);
  assert.equal(out[0].namespaceRaw, undefined, "stray hook facts must not be promoted");
});

test("CC-10: plugin-equivalent eligibility proves the fix changes the displayed attribution", () => {
  const [durable, hook] = splitCalls("srv__tool");
  const stepKey = `${SESSION}:${DURABLE_MSG}`;
  const allocationFrom = (call: ToolCallRecord) => {
    const eligible = call.codemodeConfirmed ? !call.codemode : false;
    return allocateStepOutput({
      stepKey,
      sessionID: SESSION,
      assistantMessageID: DURABLE_MSG,
      output: 20,
      calls: [{
        callID: call.callID,
        ordinal: call.startedOrdinal,
        eligible,
        weight: call.weight?.ok ? call.weight.bytes : undefined,
        lifecycle: call.lifecycle,
        codemode: call.codemode,
      }],
    });
  };

  const before = allocationFrom(durable);
  assert.equal(before.rows[0].allocationClass, "unavailable");

  const merged = reconcileCrossChannelCalls([durable, hook])[0];
  const after = allocationFrom(merged);
  assert.equal(after.rows[0].allocationClass, "estimated");
  const snapshot = buildAttributionSnapshot(snapshotInput(DURABLE_MSG, [stepCall(merged, "mcp_probable")], after.rows));
  const out = formatStats(snapshot, SESSION);
  assert.match(out, /MCP: srv_alpha ~20/);
  assert.match(out, /Tools: None/);
});

test("CC-11: finalization call-site uses cross-channel reconciliation", () => {
  const source = readFileSync(new URL("../plugins/token-attribution-correlator/index.ts", import.meta.url), "utf8");
  assert.match(source, /reconcileCrossChannelCalls\(toolCorrelator\.listCalls\(\)\)/);
});
