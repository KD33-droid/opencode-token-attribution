/** Shared Phase 4C-1 snapshot v2 contract assertions. Not a test file. */
import assert from "node:assert/strict";
import type {
  ToolAttributionSnapshot,
  FinalityReasonCode,
} from "../src/report/index.ts";

const REASON_CODES: readonly FinalityReasonCode[] = [
  "collection_error", "stream_abort", "consumer_error",
  "ephemeral_eviction_overlap", "tool_call_capacity_eviction", "tool_call_age_expiry",
  "ledger_step_eviction_overlap", "dropped_event", "step_conflict", "call_conflict",
  "higher_seq_supersede_unresolved", "allocation_incomplete", "allocation_unavailable",
  "assistant_fallback_unavailable", "cleanup_incomplete", "rollup_classification_conflict",
  "zero_steps_no_terminal_evidence", "legitimate_empty_session",
  "authoritative_usage_unavailable", "correlation_degraded",
];

const MCP_CLASSES = ["mcp_resolved", "mcp_probable", "mcp_inferred", "mcp_unresolved"];

export function assertSnapshotV2(snapshot: ToolAttributionSnapshot): void {
  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.targetVersion, "2.4.1");
  assert.ok(["final", "incomplete", "unavailable"].includes(snapshot.status));

  const seen = new Set<FinalityReasonCode>();
  for (const reason of snapshot.finalityReasons) {
    assert.ok(REASON_CODES.includes(reason.code), `unknown finality code: ${reason.code}`);
    assert.ok(!seen.has(reason.code), `duplicate finality code: ${reason.code}`);
    seen.add(reason.code);
    assert.deepEqual(reason.sessions, [...new Set(reason.sessions)].sort());
  }
  assert.deepEqual(
    snapshot.finalityReasons.map((r) => r.code),
    [...snapshot.finalityReasons.map((r) => r.code)].sort(),
  );

  for (const d of [
    snapshot.diagnostics.collection.errorKinds,
    snapshot.diagnostics.cleanup.failedStages,
    snapshot.diagnostics.reconciliation.negativeResidualSessions,
    snapshot.diagnostics.reconciliation.indeterminateSessions,
    snapshot.diagnostics.assistantFallback.availableSessions,
    snapshot.diagnostics.assistantFallback.unavailableSessions,
  ]) {
    assert.deepEqual(d, [...new Set(d)].sort());
  }

  const measuredKeys = new Set(snapshot.measuredSteps.map((s) => s.stepKey));
  for (const step of snapshot.unavailableSteps) {
    assert.ok(!measuredKeys.has(step.stepKey), "step is both measured and unavailable");
    assert.ok(step.candidates.length <= 16);
  }
  assert.ok(snapshot.unattributedOutput >= 0);

  for (const step of snapshot.measuredSteps) {
    for (const call of step.toolCalls) {
      const row = call.allocation.row;
      if (row !== null && row.allocationClass === "unavailable") assert.equal(row.allocated, 0);
    }
  }

  for (const rollup of snapshot.mcpRollups) {
    assert.ok(MCP_CLASSES.includes(rollup.sourceClass), `non-MCP rollup class: ${rollup.sourceClass}`);
    assert.equal(rollup.unresolved, rollup.sourceClass === "mcp_unresolved");
    assert.ok(!(rollup.unresolved && rollup.minConfidence === "high"));
  }
  for (const step of snapshot.measuredSteps) {
    assert.equal(step.conservation.allocated + step.conservation.unallocated, step.measuredOutput);
  }

  // One-cause-one-code: a terminal error never co-occurs with a stream abort.
  const codes = new Set(snapshot.finalityReasons.map((r) => r.code));
  assert.ok(!(codes.has("consumer_error") && codes.has("stream_abort")));
  assert.ok(!(codes.has("consumer_error") && codes.has("collection_error")));
  // Loss evidence can never accompany a legitimate-empty final snapshot.
  if (codes.has("legitimate_empty_session")) {
    assert.equal(snapshot.status, "final");
    for (const code of codes) {
      assert.ok(!code.includes("eviction") && code !== "authoritative_usage_unavailable");
    }
  }
}
