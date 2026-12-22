/** M14-E — explicit estimation basis labels and separate CLI footprint field. */
import assert from "node:assert/strict";
import test from "node:test";
import { formatSnapshot, formatStats } from "../src/report/format-snapshot.ts";

const SESSION = "ses_m14_basis";

function snapshot(allocationEstimated = true, withFootprint = true): Record<string, unknown> {
  const allocation = allocationEstimated
    ? { classification: "estimated", row: { allocated: 20, allocationClass: "estimated" } }
    : { classification: "unavailable", row: null };
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "final",
    finalityReasons: [],
    measuredSteps: [{
      stepKey: "step_1",
      sessionID: SESSION,
      assistantMessageID: "msg_1",
      measuredOutput: 20,
      nativeUsage: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      allocation: { allocated: allocationEstimated ? 20 : 0, unallocated: allocationEstimated ? 0 : 20, status: "final", method: "m", reasons: [] },
      toolCalls: [{
        callID: "call_1",
        sessionID: SESSION,
        assistantMessageID: "msg_1",
        stepKey: "step_1",
        toolName: "shell",
        lifecycle: "COMPLETED_LIFECYCLE",
        semanticOutcome: "lifecycle_completed_unknown",
        identity: { sourceClass: "native", serverKey: null },
        allocation,
        ...(withFootprint
          ? { footprint: { method: "fallback_bytes_over_4_v1", classification: "estimated", combinedTokens: 25 } }
          : {}),
        corrections: 0,
      }],
      conservation: {
        allocated: allocationEstimated ? 20 : 0,
        unallocated: allocationEstimated ? 0 : 20,
        equalsOutput: true,
        status: "final",
      },
    }],
    unavailableSteps: [],
    mcpRollups: [],
    limitations: [],
  };
}

test("M14-E1: CLI separates allocation share from footprint", () => {
  const text = formatSnapshot(snapshot());
  assert.match(text, /allocated 20 tokens \(estimated\)/);
  assert.match(text, /shell ~25 tokens/);
  assert.match(text, /measured output 20 tokens \(measured\); allocated 20 tokens \(estimated\)/);
  assert.equal(formatSnapshot(snapshot()), text, "report must remain deterministic");
});

test("M14-E2: TUI labels the basis of ~ values", () => {
  const text = formatStats(snapshot(), SESSION);
  assert.match(text, /Tools: shell ~25 \(footprint\)/);
  assert.doesNotMatch(text, /Tools: shell ~25(?! \()/);
});

test("M14-E3: legacy records without a footprint keep the allocation-share basis", () => {
  const snap = snapshot(true, false);
  assert.doesNotMatch(formatSnapshot(snap), /footprint estimated/);
  assert.match(formatStats(snap, SESSION), /Tools: shell ~20/);
});

test("M14-E4: unavailable allocation is never turned into a fabricated tilde value", () => {
  const snap = snapshot(false, true);
  assert.match(formatSnapshot(snap), /allocation unavailable/);
  assert.match(formatSnapshot(snap), /shell ~25 tokens/);
  assert.match(formatStats(snap, SESSION), /Tools: shell ~25/);
});

test("M14-E6: ambiguous MCP identities stay withheld even with a footprint", () => {
  const snap = snapshot();
  const calls = (snap.measuredSteps as Array<Record<string, unknown>>)[0].toolCalls as Record<string, unknown>[];
  calls[0].identity = { sourceClass: "mcp_unresolved", serverKey: null };
  const text = formatStats(snap, SESSION);
  // Unresolved MCP (no serverKey) should be withheld entirely - not appear in Tools or MCP
  assert.match(text, /Tools: None/);
  assert.match(text, /MCP: None/);
  assert.doesNotMatch(text, /shell/);
});

test("M14-E5: mixed bases are never summed under one label", () => {
  const shared = {
    callID: "call_mixed",
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    stepKey: "step_1",
    toolName: "shell",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: { sourceClass: "native", serverKey: null },
    corrections: 0,
  };
  const shareCall = {
    ...shared,
    callID: "call_share",
    allocation: { classification: "estimated", row: { allocated: 20, allocationClass: "estimated" } },
  };
  const footprintCall = {
    ...shared,
    callID: "call_footprint",
    allocation: { classification: "estimated", row: { allocated: 20, allocationClass: "estimated" } },
    footprint: { method: "fallback_bytes_over_4_v1", classification: "estimated", combinedTokens: 25 },
  };
  const snap = snapshot();
  (snap.measuredSteps as Array<Record<string, unknown>>)[0].toolCalls = [shareCall, footprintCall];
  const text = formatStats(snap, SESSION);
  // Different bases for same tool should be shown separately, not summed
  assert.match(text, /Tools: shell ~20 \(allocation share\) · shell ~25 \(footprint\)/);
  assert.doesNotMatch(text, /shell ~45/);
});
