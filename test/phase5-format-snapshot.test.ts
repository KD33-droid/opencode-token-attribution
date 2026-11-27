/**
 * Phase 5 E5 — contract tests for the pure snapshot formatter.
 *
 * All fixtures are deterministic, content-free and local: IDs, closed codes and
 * finite integers only. No prompts, paths, credentials, network or commits.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { formatSnapshot } from "../src/report/format-snapshot.ts";
import type {
  SnapshotDiagnostics,
  StepAttributionRecord,
  ToolAttributionRecord,
  ToolAttributionSnapshot,
  UnavailableStepView,
} from "../src/report/types.ts";
import type { AllocationResult, AllocationRow } from "../src/allocation/types.ts";
import type { McpIdentity } from "../src/mcp/types.ts";

const SESSION_A = "ses_alpha";
const SESSION_B = "ses_beta";

const LIMITATIONS = [
  "collectorEphemeral is a reporting convention, not an observed zero.",
  "MCP rollups are derived and are never a token addend.",
];

// Distinctive run-wide counter values: if a counter is printed per session,
// these numbers appear more than once.
const COUNTERS = ["1111", "2222", "3333", "4444"] as const;

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function identity(): McpIdentity {
  return {
    identityKey: "srv_example|tool_example",
    sourceClass: "mcp_resolved",
    serverKey: "srv_example",
    rawServerName: "srv_example",
    normalizedTool: "tool_example",
    resolution: "resolved",
    confidence: "high",
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function estimatedRow(): AllocationRow {
  return {
    callID: "call_est_1",
    allocated: 60,
    eligible: true,
    weight: 10,
    allocationClass: "estimated",
  };
}

function unavailableRow(): AllocationRow {
  return {
    callID: "call_unavail_1",
    allocated: 0,
    eligible: false,
    weight: null,
    allocationClass: "unavailable",
    reason: "nested_codemode_not_model_emitted",
  };
}

function toolCall(row: AllocationRow, sessionID: string, messageID: string, stepKey: string): ToolAttributionRecord {
  return {
    callID: row.callID,
    sessionID,
    assistantMessageID: messageID,
    stepKey,
    promptKey: null,
    toolName: "tool_example",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: identity(),
    allocation: { classification: row.allocationClass, row, reason: row.reason },
    corrections: 0,
  };
}

function measuredStep(
  stepKey = "step_alpha_1",
  sessionID = SESSION_A,
  output = 100,
  allocated = 60,
  unallocated = 40,
): StepAttributionRecord {
  const estimated = { ...estimatedRow(), callID: `${stepKey}_est`, allocated };
  const unavailable = { ...unavailableRow(), callID: `${stepKey}_unavail` };
  const messageID = `${stepKey}_msg`;
  const allocation: AllocationResult = {
    stepKey,
    output,
    rows: [estimated, unavailable],
    allocated,
    unallocated,
    status: "incomplete",
    method: "output_weight_largest_remainder_v1",
    reasons: [],
  };
  return {
    stepKey,
    sessionID,
    assistantMessageID: messageID,
    measuredOutput: output,
    allocation,
    toolCalls: [
      toolCall(estimated, sessionID, messageID, stepKey),
      toolCall(unavailable, sessionID, messageID, stepKey),
    ],
    conservation: {
      allocated,
      unallocated,
      equalsOutput: allocated + unallocated === output,
      status: "incomplete",
    },
  };
}

function unavailableStep(): UnavailableStepView {
  return {
    stepKey: "step_conflict_1",
    sessionID: SESSION_A,
    assistantMessageID: "msg_conflict_1",
    rank: 2,
    reason: "equal_seq",
    conflictCount: 1,
    candidates: [
      { seq: 1, aggregateID: "agg_1", fingerprint: "fp_1", authority: "durable" },
      { seq: 1, aggregateID: "agg_2", fingerprint: "fp_2", authority: "durable" },
    ],
    basis: "conflict",
  };
}

function diagnostics(): SnapshotDiagnostics {
  return {
    collection: {
      errors: 1,
      errorKinds: ["consumer_error"],
      abort: false,
      consumerTermination: "cleanup_stop",
      partialConsumption: true,
    },
    evictions: {
      collectorEphemeral: 0,
      toolCalls: 0,
      ledgerSteps: 0,
      overlappingAttribution: false,
    },
    dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
    reconciliation: {
      verdicts: {
        indeterminate: 0,
        consistent_diagnostic: 1,
        negative_residual: 0,
        missing_snapshot: 0,
        invalid_inputs: 0,
      },
      negativeResidualSessions: [],
      indeterminateSessions: [],
    },
    cleanup: { completed: true, failedStages: [] },
    assistantFallback: {
      attempted: false,
      availableSessions: [],
      unavailableSessions: [],
    },
    unavailableSteps: { total: 1, emitted: 1, truncated: false },
  };
}

function snapshot(overrides: Partial<ToolAttributionSnapshot> = {}): ToolAttributionSnapshot {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [{ code: "step_conflict", sessions: [SESSION_A] }],
    diagnostics: diagnostics(),
    measuredSteps: [measuredStep()],
    unavailableSteps: [unavailableStep()],
    unattributedOutput: 40,
    mcpRollups: [
      {
        serverKey: "srv_example",
        sourceClass: "mcp_resolved",
        allocated: 60,
        calls: 1,
        minConfidence: "high",
        unresolved: false,
      },
    ],
    correctionCount: 1111,
    conflictCount: 2222,
    expiryCount: 3333,
    evictionCount: 4444,
    limitations: [...LIMITATIONS],
    ...overrides,
  };
}

test("phase5-format-01: v2 snapshot sections, why-before-numbers, labels and verbatim limitations", () => {
  const out = formatSnapshot(snapshot());

  for (const header of [
    "ATTRIBUTION REPORT",
    "CLASSIFICATION",
    "SESSIONS",
    "MCP ROLLUPS",
    "UNATTRIBUTED ACTIVITY",
    "RUN-WIDE COUNTERS",
    "DIAGNOSTICS",
    "LIMITATIONS",
  ]) {
    assert.ok(out.includes(header), `missing section header: ${header}`);
  }

  const sessionsIndex = out.indexOf("SESSIONS");
  const beforeSessions = out.slice(0, sessionsIndex);
  assert.match(beforeSessions, /INCOMPLETE/, "status must appear before the numeric SESSIONS section");
  assert.match(beforeSessions, /conflict/i, "finality reason must appear before the numeric SESSIONS section");
  assert.match(beforeSessions, /why|reason|finalit|explan|because/i, "a why/reason area must precede SESSIONS");

  for (const label of ["measured", "estimated", "unavailable", "unallocated"]) {
    assert.match(out, new RegExp(label, "i"), `missing classification label: ${label}`);
  }

  const mcpSection = out.slice(out.indexOf("MCP ROLLUPS"));
  assert.match(mcpSection, /not a token addend/i, "MCP rollups must be labelled derived, not a token addend");

  for (const limitation of LIMITATIONS) {
    assert.ok(out.includes(limitation), `limitation not printed verbatim: ${limitation}`);
  }

  assert.equal(occurrences(out, "RUN-WIDE COUNTERS"), 1, "run-wide counters section duplicated");
  for (const value of COUNTERS) {
    assert.equal(occurrences(out, value), 1, `run-wide counter ${value} missing or duplicated`);
  }
});

test("phase5-format-02: schema v1 deprecated rollup is disclosed as historical only", () => {
  const historical = {
    ...snapshot(),
    schemaVersion: 1,
    status: "unavailable",
    finalityReasons: [],
    measuredSteps: [],
    unavailableSteps: [],
    unattributedOutput: 0,
    mcpRollups: [
      {
        serverKey: null,
        sourceClass: "unresolved",
        allocated: 20,
        calls: 1,
        minConfidence: "high",
        unresolved: true,
      },
    ],
    limitations: ["Historical v1 rollup fields are not current evidence."],
  };
  const out = formatSnapshot(historical);

  assert.match(out, /HISTORICAL/, "v1 input must carry a HISTORICAL section");
  assert.match(out, /schemaVersion\s*1|schema\s*v1/i, "the selected schema version must be displayed");

  const historicalIndex = out.toUpperCase().indexOf("HISTORICAL");
  assert.ok(historicalIndex >= 0);
  const unresolvedIndex = out.toLowerCase().indexOf("unresolved");
  assert.ok(unresolvedIndex >= historicalIndex, "deprecated 'unresolved' value escaped the HISTORICAL section");
  const highIndex = out.toLowerCase().indexOf("high");
  assert.ok(highIndex >= historicalIndex, "deprecated 'high' confidence escaped the HISTORICAL section");
  assert.match(out, /historical/i, "deprecated values must be labelled historical, not current evidence");
});

test("phase5-format-03: non-objects throw; missing arrays fabricate no numbers", () => {
  for (const bad of [42, null, "not an object"]) {
    assert.throws(
      () => formatSnapshot(bad),
      /Invalid snapshot: expected an object/,
      `non-object input ${String(bad)} must be rejected`,
    );
  }

  const out = formatSnapshot({});
  assert.equal(typeof out, "string");
  const lines = out.split("\n");
  const counterLine = lines.find((line) => /corrections/.test(line)) ?? "";
  const unattributedLine = lines.find((line) => /unattributed output/.test(line)) ?? "";
  assert.ok(counterLine.length > 0 && unattributedLine.length > 0, "missing fields must still be reported");
  assert.doesNotMatch(counterLine, /\d/, "missing counters must not produce fabricated numbers");
  assert.doesNotMatch(unattributedLine, /\d/, "missing unattributed output must not fabricate tokens");
  assert.doesNotMatch(out, /\b\d+\s+tokens\b/, "missing arrays must not fabricate token figures");
});

test("phase5-format-04: identical input produces byte-identical output", () => {
  const input = snapshot();
  const first = formatSnapshot(input);
  const second = formatSnapshot(input);
  const clone = formatSnapshot(structuredClone(input));
  assert.equal(first, second, "two calls with the same input differ");
  assert.equal(first, clone, "a structural clone produces a different report");
  assert.ok(Buffer.from(first).equals(Buffer.from(second)), "output bytes differ between identical runs");
});

test("phase5-format-05: privacy sentinels in names/codes are never emitted", () => {
  const SENTINEL = "PRIVACY_SENTINEL_9f3c raw prompt NEVER_EMIT";
  const base = snapshot();
  const dirty = {
    ...base,
    finalityReasons: [{ code: "step_conflict", sessions: [SESSION_A], detail: SENTINEL }],
    diagnostics: {
      ...base.diagnostics,
      collection: { ...base.diagnostics.collection, errorKinds: [SENTINEL] },
      cleanup: { ...base.diagnostics.cleanup, failedStages: [SENTINEL] },
    },
    measuredSteps: [
      {
        ...base.measuredSteps[0],
        toolCalls: base.measuredSteps[0].toolCalls.map((call) => ({
          ...call,
          toolName: SENTINEL,
          promptBasis: SENTINEL,
          reason: SENTINEL,
          allocation: { ...call.allocation, reason: SENTINEL },
        })),
      },
    ],
    unavailableSteps: [
      {
        ...base.unavailableSteps[0],
        reason: SENTINEL,
        candidates: [{ seq: 1, aggregateID: "agg_1", fingerprint: SENTINEL, authority: "durable" }],
      },
    ],
    rawPrompt: SENTINEL,
  };

  const out = formatSnapshot(dirty);
  assert.ok(!out.includes(SENTINEL), "privacy sentinel leaked into the formatted report");
  // Only safe IDs/codes are printed.
  for (const safe of [SESSION_A, "step_alpha_1", "step_alpha_1_est", "srv_example"]) {
    assert.ok(out.includes(safe), `safe identifier missing from report: ${safe}`);
  }
});

test("phase5-format-06: per-session figures stay with their session; counters stay run-wide", () => {
  const first = measuredStep("step_alpha_1", SESSION_A, 100, 60, 40);
  const second = measuredStep("step_beta_1", SESSION_B, 210, 130, 80);
  const out = formatSnapshot(
    snapshot({
      status: "final",
      finalityReasons: [],
      measuredSteps: [first, second],
      unavailableSteps: [],
      mcpRollups: [],
      unattributedOutput: 120,
    }),
  );

  const aIndex = out.indexOf(SESSION_A);
  const bIndex = out.indexOf(SESSION_B);
  assert.ok(aIndex >= 0 && bIndex >= 0, "both sessions must be present");
  const low = Math.min(aIndex, bIndex);
  const high = Math.max(aIndex, bIndex);
  const aBlock = aIndex < bIndex ? out.slice(low, high) : out.slice(high);
  const bBlock = aIndex < bIndex ? out.slice(high) : out.slice(low, high);

  for (const value of ["100", "60", "40"]) {
    assert.ok(aBlock.includes(value), `session ${SESSION_A} block missing its figure ${value}`);
  }
  for (const value of ["210", "130", "80"]) {
    assert.ok(bBlock.includes(value), `session ${SESSION_B} block missing its figure ${value}`);
  }
  for (const value of COUNTERS) {
    assert.equal(occurrences(out, value), 1, `run-wide counter ${value} was split or duplicated per session`);
  }
});
