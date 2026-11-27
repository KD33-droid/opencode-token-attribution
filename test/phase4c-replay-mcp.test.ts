/**
 * Phase 4C-3 — Agent D: MCP replay validation (catalog rows 4C-D-14 … 4C-D-18).
 *
 * Frozen taxonomy used here:
 *   [I] byte identity for MCP resolver output under repeat, class filter/cap/
 *       sort, Code Mode exclusion and sorted emitted arrays;
 *   [O] fixed-order deterministic for the deferred rollup first-occurrence
 *       (F4C-11) and cross-session pooling (deferred F4A-P1-10): those two tests
 *       assert closed bounds only and never promote the behavior to [I];
 *   [A] timestamps are never authority.
 *
 * All fixtures are deterministic and content-free. No network, credentials,
 * runtime scripts, global config or production edits.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { AllocationResult } from "../src/allocation/index.ts";
import {
  MCP_IDENTITY_CLASSES,
  isMcpIdentityClass,
  resolveMcpIdentity,
  rollupMcpScoped,
  type Confidence,
  type IdentityClass,
  type McpCallContext,
  type McpIdentity,
  type McpResolverOptions,
  type ScopedRollupInput,
} from "../src/mcp/index.ts";
import { buildAttributionSnapshot } from "../src/report/index.ts";
import type {
  FinalityReasonCode,
  SnapshotInput,
  ToolAttributionRecord,
  ToolAttributionSnapshot,
} from "../src/report/index.ts";
import type { MeasuredStepView } from "../src/ledger/types.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SENTINEL = "SENTINEL_4CD18_content";

function cmp(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort(cmp);
}

function codes(snapshot: ToolAttributionSnapshot): FinalityReasonCode[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function tokens(output: number) {
  return { input: 0, output, reasoning: 0, cache: { read: 0, write: 0 } };
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const copy = items.slice();
  let state = (seed >>> 0) || 1;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 48271) % 2147483647;
    const target = state % (index + 1);
    const temporary = copy[index];
    copy[index] = copy[target]!;
    copy[target] = temporary;
  }
  return copy;
}

function identity(
  sourceClass: IdentityClass,
  serverKey: string | null,
  confidence: Confidence,
): McpIdentity {
  return {
    identityKey: `${sourceClass}|${serverKey ?? "null"}|tool`,
    sourceClass,
    serverKey,
    rawServerName: serverKey,
    normalizedTool: "tool",
    resolution: isMcpIdentityClass(sourceClass) ? "unresolved" : "native",
    confidence,
    evidence: [],
    candidates: [],
    collision: false,
    reason: "closed_identity_reason",
  };
}

function row(
  sessionID: string,
  callID: string,
  sourceClass: IdentityClass,
  serverKey: string | null,
  allocated: number,
  confidence: Confidence = "high",
): ScopedRollupInput {
  return { sessionID, callID, identity: identity(sourceClass, serverKey, confidence), allocated, eligible: true };
}

function baseInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [],
    calls: [],
    allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: {
      calls: 0, completed: 0, failed: 0, beforeOnly: 0,
      corrections: 0, conflicts: 0, expired: 0, evicted: 0,
    },
    ledgerSnapshot: {
      sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0,
    },
    reconciliation: [],
    unavailableSteps: [],
    terminalEvidenceSessions: [],
    evictionRecords: [],
    diagnostics: {
      collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural", partialConsumption: false },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: { indeterminate: 0, consistent_diagnostic: 0, negative_residual: 0, missing_snapshot: 0, invalid_inputs: 0 },
        negativeResidualSessions: [], indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    },
    ...overrides,
  };
}

/** Builder-level input for an estimated MCP/non-MCP rollup contributor. */
function snapshotForRows(rows: readonly ScopedRollupInput[], reverse = false): SnapshotInput {
  const steps: MeasuredStepView[] = [];
  const calls: ToolAttributionRecord[] = [];
  const allocationResults: AllocationResult[] = [];
  const terminalEvidenceSessions: string[] = [];
  for (const input of rows) {
    // Step identity is derived from native IDs, never from row position, so a
    // shuffle permutes input arrays without changing the canonical content.
    const assistantMessageID = `msg_${input.callID}`;
    const stepKey = `${input.sessionID}:${assistantMessageID}`;
    const output = Math.max(0, Math.trunc(input.allocated));
    const row = {
      callID: input.callID, allocated: output, eligible: true, weight: Math.max(1, output),
      allocationClass: "estimated" as const,
    };
    steps.push({
      stepKey, sessionID: input.sessionID, assistantMessageID, output,
      tokens: tokens(output), costUSD: 0, rank: 1,
    });
    calls.push({
      callID: input.callID,
      sessionID: input.sessionID,
      assistantMessageID,
      stepKey,
      promptKey: null,
      toolName: "tool",
      lifecycle: "COMPLETED_LIFECYCLE",
      semanticOutcome: "lifecycle_completed_unknown",
      identity: input.identity,
      allocation: { classification: "estimated", row, reason: undefined },
      corrections: 0,
    });
    allocationResults.push({
      stepKey, output, rows: [row], allocated: output, unallocated: 0,
      status: "final", method: "output_weight_largest_remainder_v1", reasons: [],
    });
    terminalEvidenceSessions.push(input.sessionID);
  }
  if (!reverse) {
    return baseInput({ steps, calls, allocationResults, terminalEvidenceSessions });
  }
  return baseInput({
    steps: [...steps].reverse(),
    calls: [...calls].reverse(),
    allocationResults: [...allocationResults].reverse(),
    terminalEvidenceSessions: [...terminalEvidenceSessions].reverse(),
  });
}

// ---------------------------------------------------------------------------
// 4C-D-14 resolver purity
// ---------------------------------------------------------------------------

test("4C-D-14 MCP resolver purity: repeated frozen snapshots and reversed lists resolve identically [I]/[O]", () => {
  const options: McpResolverOptions = {
    toolList: [
      { name: "run", id: "my.server_run", options: { namespace: "my.server" } },
      { name: "shell", id: "shell" },
    ],
    mcpList: { data: [{ name: "my.server", status: "connected" }, { name: "other", status: "pending" }] },
  };
  const reversedOptions: McpResolverOptions = {
    toolList: [...(options.toolList ?? [])].reverse(),
    mcpList: { data: [...(options.mcpList?.data ?? [])].reverse() },
  };
  const calls: McpCallContext[] = [
    { toolName: "my.server_run", namespaceRaw: "my.server", codemode: false },
    { toolName: "my.server_run", codemode: false },
    { toolName: "my.server_run", namespaceRaw: "ghost", codemode: false },
    { toolName: "shell", codemode: false },
    { toolName: "subagent", codemode: false },
    { toolName: "execute", codemode: false },
    { toolName: "nested_script", codemode: true },
  ];

  const canonical = calls.map((call) => JSON.stringify(resolveMcpIdentity(call, options)));
  for (let repeat = 0; repeat < 3; repeat += 1) {
    assert.deepEqual(
      calls.map((call) => JSON.stringify(resolveMcpIdentity(call, options))),
      canonical,
      "resolver must be pure across repeats",
    );
  }
  assert.deepEqual(
    calls.map((call) => JSON.stringify(resolveMcpIdentity(call, reversedOptions))),
    canonical,
    "snapshot list order must not change identity output",
  );
  for (const serialized of canonical) {
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    assert.ok(!Object.hasOwn(parsed, "created") && !Object.hasOwn(parsed, "at"), "no clock in identity");
    assert.ok(!serialized.includes(SENTINEL), "no resolver input content leaks");
  }
  const classes = calls.map((call) => resolveMcpIdentity(call, options).sourceClass);
  assert.deepEqual(classes, [
    "mcp_resolved", "mcp_inferred", "mcp_unresolved", "native",
    "native_subagent", "codemode_container", "nested",
  ]);
});

// ---------------------------------------------------------------------------
// 4C-D-15 class filter / cap / sort
// ---------------------------------------------------------------------------

test("4C-D-15 MCP class filter, cap and sort: only four MCP classes reach rollups under shuffle [I]", () => {
  const nonMcpClasses: IdentityClass[] = [
    "native", "custom_namespaced", "codemode_container", "native_subagent",
    "unknown_tool_failed", "unresolved",
  ];
  const rows: ScopedRollupInput[] = [];
  for (const [index, sourceClass] of MCP_IDENTITY_CLASSES.entries()) {
    const serverKey = sourceClass === "mcp_unresolved" ? null : `srv_${String(index).padStart(2, "0")}`;
    rows.push(row("ses_a", `call_${sourceClass}`, sourceClass, serverKey, index + 1, "high"));
  }
  for (const [index, sourceClass] of nonMcpClasses.entries()) {
    rows.push(row("ses_a", `call_non_${index}`, sourceClass, `srv_non_${index}`, 1000 + index));
  }

  const canonical = rollupMcpScoped(rows);
  for (const candidate of [rows.slice().reverse(), shuffled(rows, 17), shuffled(rows, 2909)]) {
    assert.deepEqual(rollupMcpScoped(candidate), canonical, "class filter/cap/sort is [I]");
  }
  assert.equal(canonical.length, MCP_IDENTITY_CLASSES.length, "exactly four MCP buckets");
  assert.deepEqual(
    canonical.map((bucket) => bucket.sourceClass).sort(cmp),
    sorted([...MCP_IDENTITY_CLASSES]),
  );
  assert.ok(canonical.every((bucket) => isMcpIdentityClass(bucket.sourceClass)));
  assert.ok(canonical.every((bucket) => bucket.sourceClass !== "unresolved"), "no generic unresolved bucket");
  const unresolved = canonical.find((bucket) => bucket.serverKey === null);
  assert.ok(unresolved);
  assert.equal(unresolved.sourceClass, "mcp_unresolved");
  assert.equal(unresolved.unresolved, true);
  assert.equal(unresolved.minConfidence, "low", "unresolved/high is impossible");
  assert.ok(canonical.every((bucket) => !(bucket.unresolved && bucket.minConfidence === "high")));
  const resolved = canonical.filter((bucket) => bucket.serverKey !== null).map((bucket) => bucket.serverKey!);
  assert.deepEqual(resolved, sorted(resolved), "resolved servers use byte comparator only");
  assert.equal(canonical[canonical.length - 1]!.serverKey, null, "unresolved bucket sorts last");

  // A non-MCP row must not burn the (session, callID) dedupe slot.
  const nonMcpFirst: ScopedRollupInput[] = [
    row("ses_a", "call_mcp_resolved", "native", "srv_burn", 999),
    ...rows,
  ];
  assert.deepEqual(rollupMcpScoped(nonMcpFirst), canonical);

  const snapshot = buildAttributionSnapshot(snapshotForRows(rows));
  const shuffledSnapshot = buildAttributionSnapshot(snapshotForRows(shuffled(rows, 17), true));
  assertSnapshotV2(snapshot);
  assertSnapshotV2(shuffledSnapshot);
  assert.equal(JSON.stringify(snapshot), JSON.stringify(shuffledSnapshot), "builder rollups are [I] under shuffle");
  assert.deepEqual(snapshot.mcpRollups, canonical);
  assert.deepEqual(codes(snapshot), [], "a clean class-filtered snapshot stays final");
  assert.equal(snapshot.status, "final");
  assert.ok(!JSON.stringify(snapshot).includes(SENTINEL));
});

// ---------------------------------------------------------------------------
// 4C-D-16 deferred first-occurrence
// ---------------------------------------------------------------------------

test("4C-D-16 F4C-11 deferral: duplicate first-occurrence is [O]; assert bounds only", () => {
  const low = row("ses_a", "call_shared", "mcp_resolved", "srv_github", 5);
  const high = { ...low, allocated: 50 };
  const forward = rollupMcpScoped([low, high]);
  const reverse = rollupMcpScoped([high, low]);

  // Deliberately NOT asserting byte identity: the frozen taxonomy keeps this
  // order-dependent behavior [O] and defers it (F4C-11).
  for (const rollup of [forward, reverse]) {
    assert.equal(rollup.length, 1);
    assert.equal(rollup[0]!.calls, 1, "one session-scoped call after dedupe");
    assert.ok([5, 50].includes(rollup[0]!.allocated), "retained value is a first-occurrence value");
    assert.ok(rollup[0]!.allocated >= 5 && rollup[0]!.allocated <= 50, "closed bounds only");
    assert.equal(rollup[0]!.sourceClass, "mcp_resolved");
    assert.equal(rollup[0]!.unresolved, false);
    assert.ok(!(rollup[0]!.unresolved && rollup[0]!.minConfidence === "high"));
  }

  // The class filter still runs before dedupe even in this deferred case.
  const nonMcp = row("ses_a", "call_shared", "native", "srv_github", 999);
  assert.deepEqual(rollupMcpScoped([nonMcp, low, high]), rollupMcpScoped([low, high]));
  assert.deepEqual(rollupMcpScoped([low, nonMcp, high]), rollupMcpScoped([low, high]));
});

// ---------------------------------------------------------------------------
// 4C-D-17 deferred cross-session pooling
// ---------------------------------------------------------------------------

test("4C-D-17 cross-session pooling is deferred [O]: session-scoped bounds only", () => {
  const parent = row("ses_parent", "call_shared", "mcp_resolved", "srv_github", 10);
  const childSameServer = row("ses_child", "call_shared", "mcp_resolved", "srv_github", 7);
  const childOtherServer = row("ses_child", "call_shared", "mcp_resolved", "srv_linear", 7);

  const differentServers = rollupMcpScoped([parent, childOtherServer]);
  assert.equal(differentServers.length, 2, "distinct servers must form distinct buckets");
  assert.equal(differentServers.reduce((sum, bucket) => sum + bucket.allocated, 0), 17);
  assert.equal(differentServers.reduce((sum, bucket) => sum + bucket.calls, 0), 2);

  for (const rows of [
    [parent, childSameServer],
    [childSameServer, parent],
    [parent, childSameServer, childOtherServer],
  ]) {
    const rollups = rollupMcpScoped(rows);
    assert.ok(rollups.length >= 1 && rollups.length <= 2);
    const github = rollups.find((bucket) => bucket.serverKey === "srv_github");
    assert.ok(github);
    assert.equal(github.calls, 2, "both session-scoped calls are counted, never collapsed by bare callID");
    assert.ok(github.allocated >= 10 && github.allocated <= 17, "closed bounds; pooling order is deferred");
  }

  const serialized = JSON.stringify([...differentServers, ...rollupMcpScoped([parent, childSameServer])]);
  for (const forbidden of ["parentCallID", "parentAgentID", "parentSessionID"]) {
    assert.ok(!serialized.includes(forbidden), "no invented subagent linkage");
  }
});

// ---------------------------------------------------------------------------
// 4C-D-18 Code Mode / subagent exclusion
// ---------------------------------------------------------------------------

test("4C-D-18 Code Mode and subagent identities are excluded from MCP rollups [I]", () => {
  const options: McpResolverOptions = {
    toolList: [
      { name: "run", id: "my.server_run", options: { namespace: "my.server" } },
      { name: "shell", id: "shell" },
    ],
    mcpList: { data: [{ name: "my.server", status: "connected" }] },
  };
  const contexts = [
    { callID: "call_nested", context: { toolName: "execute", codemode: true } },
    { callID: "call_container", context: { toolName: "execute", codemode: false } },
    { callID: "call_subagent", context: { toolName: "subagent", codemode: false } },
    { callID: "call_durable", context: { toolName: "shell", codemode: false } },
    { callID: "call_mcp", context: { toolName: "my.server_run", namespaceRaw: "my.server", codemode: false } },
  ] as const;
  const rows: ScopedRollupInput[] = contexts.map((entry, index) => ({
    sessionID: index === 4 ? "ses_child" : "ses_parent",
    callID: entry.callID,
    identity: resolveMcpIdentity(entry.context, options),
    allocated: 10 + index,
    eligible: true,
  }));
  const classes = rows.map((entry) => entry.identity.sourceClass);
  assert.deepEqual(classes, ["nested", "codemode_container", "native_subagent", "native", "mcp_resolved"]);

  const canonical = buildAttributionSnapshot(snapshotForRows(rows));
  const shuffledSnapshot = buildAttributionSnapshot(snapshotForRows(shuffled(rows, 41), true));
  assertSnapshotV2(canonical);
  assertSnapshotV2(shuffledSnapshot);
  assert.equal(JSON.stringify(canonical), JSON.stringify(shuffledSnapshot), "exclusion is [I] under shuffle");
  assert.deepEqual(canonical.mcpRollups, [
    {
      serverKey: "my.server",
      sourceClass: "mcp_resolved",
      allocated: 14,
      calls: 1,
      minConfidence: "high",
      unresolved: false,
    },
  ]);
  const serialized = JSON.stringify(canonical);
  for (const forbidden of [SENTINEL, "parentSessionID", "parentCallID", "parentAgentID"]) {
    assert.ok(!serialized.includes(forbidden), `content or invented linkage leaked: ${forbidden}`);
  }
  assert.equal(canonical.mcpRollups.length, 1, "excluded classes produce no rollup buckets");
  assert.equal(canonical.measuredSteps.length, rows.length, "excluded calls remain visible per call");
  assert.deepEqual(codes(canonical), []);
  assert.equal(canonical.status, "final");
});
