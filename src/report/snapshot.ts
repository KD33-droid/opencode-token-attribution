/**
 * Phase 4B Gate 4B-1 (F4A-P0-05) — pure snapshot finality + builder.
 *
 * Finality is derived ONLY from explicit completeness signals carried by
 * `SnapshotInput`. No wall-clock, no token `at` sorting, no event ordering and
 * no content (prompt text, tool arguments, results, errors, paths) is read.
 * Everything emitted here is an ID, an enum, a finite integer or a closed
 * reason code.
 *
 * Rollup classification (F4A-P0-02) is enforced here at the rollup boundary:
 * only eligible allocation rows whose identity is in the four MCP source
 * classes reach `rollupMcpScoped()` (which applies the same closed-class
 * filter before dedupe). A call outside those classes keeps its per-call
 * record and allocation; it never becomes an MCP rollup contributor.
 * `rollup_classification_conflict` remains in the closed reason-code union for
 * future upstream use; there is no such signal on `SnapshotInput`, so this
 * builder deliberately never fires it.
 */
import { isMcpIdentityClass, rollupMcpScoped } from "../mcp/index.ts";
import { evictionFinalityReasons } from "../tools/eviction-records.ts";
import {
  applyCorrelationConfidenceFloor,
  correlationFinalityReasons,
} from "../correlation/summary-finality.ts";
import type { McpRollup } from "../mcp/index.ts";
import type { Tokens } from "../ledger/index.ts";
import type { AllocationResult } from "../allocation/types.ts";
import type {
  FinalityReason,
  FinalityReasonCode,
  SnapshotDiagnostics,
  SnapshotInput,
  SnapshotStatus,
  StepAttributionRecord,
  ToolAttributionRecord,
  ToolAttributionSnapshot,
} from "./types.ts";

interface FinalityAnalysis {
  status: SnapshotStatus;
  reasons: FinalityReason[];
  overlappingAttribution: boolean;
}

/** Deterministic string comparison; never compares timestamps or content. */
function cmp(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedUnique(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) seen.add(value);
  }
  return [...seen].sort(cmp);
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Preserve the ledger's five native buckets verbatim when all are present and
 * finite. A partial or malformed bucket set is omitted rather than zero-filled:
 * absent supplementary data is unavailable, not a measured zero. This value
 * is never consulted by output allocation or conservation.
 */
function nativeUsageOf(value: unknown): Tokens | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as { input?: unknown; output?: unknown; reasoning?: unknown; cache?: unknown };
  const cache = raw.cache;
  if (cache === null || typeof cache !== "object" || Array.isArray(cache)) return undefined;
  const buckets = cache as { read?: unknown; write?: unknown };
  const values = [raw.input, raw.output, raw.reasoning, buckets.read, buckets.write];
  if (values.some((item) => typeof item !== "number" || !Number.isFinite(item))) return undefined;
  return {
    input: raw.input as number,
    output: raw.output as number,
    reasoning: raw.reasoning as number,
    cache: { read: buckets.read as number, write: buckets.write as number },
  };
}

/**
 * One reason per code; sessions are merged, deduplicated and sorted. This is
 * the deterministic "sort by code then sessions" rule for `finalityReasons`.
 */
function mergeReasons(reasons: readonly FinalityReason[]): FinalityReason[] {
  const byCode = new Map<FinalityReasonCode, { sessions: Set<string>; details: Set<string> }>();
  for (const reason of reasons) {
    let entry = byCode.get(reason.code);
    if (entry === undefined) {
      entry = { sessions: new Set<string>(), details: new Set<string>() };
      byCode.set(reason.code, entry);
    }
    for (const session of reason.sessions) {
      if (typeof session === "string" && session.length > 0) entry.sessions.add(session);
    }
    if (typeof reason.detail === "string" && reason.detail.length > 0) entry.details.add(reason.detail);
  }
  return [...byCode.entries()]
    .sort(([left], [right]) => cmp(left, right))
    .map(([code, entry]) => ({
      code,
      sessions: [...entry.sessions].sort(cmp),
      // One closed detail per code keeps the reason stream deterministic.
      ...(entry.details.size > 0 ? { detail: [...entry.details].sort(cmp)[0] } : {}),
    }));
}

/** Sessions observed anywhere attribution could have been produced. */
function seenSessions(input: SnapshotInput): string[] {
  return sortedUnique([
    ...input.steps.map((step) => step.sessionID),
    ...input.calls.map((call) => call.sessionID),
    ...input.unavailableSteps.map((step) => step.sessionID),
    ...input.evictionRecords.map((record) => record.sessionID),
    ...input.terminalEvidenceSessions,
  ]);
}

function allocationSessions(input: SnapshotInput, status: AllocationResult["status"]): string[] {
  const byStepKey = new Map(input.steps.map((step) => [step.stepKey, step.sessionID]));
  return sortedUnique(
    input.allocationResults
      .filter((result) => result.status === status)
      .map((result) => byStepKey.get(result.stepKey)),
  );
}

/**
 * Frozen amendment §21: only a finalize-flush missing-after call is a
 * missing-after loss signal. Age expiry (`EXPIRED:*`) and capacity eviction
 * (`evicted:true`) are separate channels and are intentionally excluded.
 */
export function isFinalizeFlushedMissingAfter(call: {
  lifecycle: string;
  semanticOutcome: string;
  reason?: string;
  evidence?: readonly string[];
  evicted?: boolean;
}): boolean {
  if (call.lifecycle !== "MISSING_AFTER") return false;
  if (call.semanticOutcome !== "unavailable") return false;
  if (call.evicted === true) return false;
  if (typeof call.reason !== "string" || !call.reason.startsWith("finalize_flush_no_terminal")) return false;
  return Array.isArray(call.evidence) && call.evidence.includes("finalize");
}

function analyze(input: SnapshotInput): FinalityAnalysis {
  const hard: FinalityReason[] = [];
  const seen = seenSessions(input);
  let overlapping = false;

  const collection = input.diagnostics.collection;
  // One cause -> one code (contract §7.3). A terminal consumer error wins over
  // a generic collection error; an expected cleanup abort is neither an error
  // nor a natural completion and produces no stream reason by itself.
  if (collection.consumerTermination === "error") {
    hard.push({ code: "consumer_error", sessions: [] });
  } else if (finite(collection.errors) > 0 || collection.errorKinds.length > 0) {
    hard.push({ code: "collection_error", sessions: [] });
  }
  // One cause -> one code: a terminal consumer error suppresses the abort
  // reason even if a source-level abort flag was also set on the same cause.
  if (collection.consumerTermination !== "error"
    && (collection.abort || collection.consumerTermination === "unexpected_abort")) {
    hard.push({ code: "stream_abort", sessions: [] });
  }

  // Explicit bounded-capacity eviction on a retained call is itself an
  // attribution loss, even when no separate eviction record was emitted.
  for (const call of input.calls) {
    if (call.evicted === true) {
      overlapping = true;
      hard.push({ code: "tool_call_capacity_eviction", sessions: [call.sessionID] });
    }
  }
  // Phase 4C F4C-01: loss records are hard without requiring overlap with a
  // retained call/step; the helper also applies a counter backstop for trimmed
  // records and keeps `ledger:stop_flush` benign.
  const evictionResult = evictionFinalityReasons(
    input.evictionRecords,
    {
      ...input.toolSnapshot,
      ledgerExpired: input.ledgerSnapshot.capacityExpired,
      truncated: input.diagnostics.evictions.recordsTruncated
        ?? (input.unavailableSteps.length < finite(input.unavailableStepTotal ?? 0)),
    },
    {
      sessionIDs: new Set([
        ...input.steps.map((step) => step.sessionID),
        ...input.calls.map((call) => call.sessionID),
      ]),
      callIDs: new Set(input.calls.map((call) => call.callID)),
      stepKeys: new Set([
        ...input.steps.map((step) => step.stepKey),
        ...input.calls.map((call) => call.stepKey),
      ]),
    },
    seen,
  );
  if (evictionResult.overlapping) overlapping = true;
  for (const reason of evictionResult.reasons) hard.push(reason);

  if (finite(input.collectorStats.droppedUnknown) > 0 || finite(input.collectorStats.droppedMalformed) > 0) {
    hard.push({ code: "dropped_event", sessions: [] });
  }

  if (finite(input.ledgerSnapshot.activeConflicts ?? input.ledgerSnapshot.conflicts) > 0
    || input.unavailableSteps.some((step) => (step.basis ?? "conflict") === "conflict")) {
    hard.push({
      code: "step_conflict",
      sessions: input.unavailableSteps
        .filter((step) => (step.basis ?? "conflict") === "conflict")
        .map((step) => step.sessionID),
    });
  }
  // F4C-02: malformed authoritative usage is a distinct loss from a conflict.
  const malformedSteps = input.unavailableSteps.filter(
    (step) => step.basis === "malformed_authoritative_usage",
  );
  if (malformedSteps.length > 0) {
    hard.push({
      code: "authoritative_usage_unavailable",
      sessions: malformedSteps.map((step) => step.sessionID),
    });
  }
  if (finite(input.toolSnapshot.conflicts) > 0) {
    hard.push({ code: "call_conflict", sessions: [] });
  }
  for (const step of input.unavailableSteps) {
    if (
      step.candidates.some(
        (candidate) => candidate.authority === "unknown_seq" || candidate.authority === "cross_aggregate",
      )
    ) {
      hard.push({ code: "higher_seq_supersede_unresolved", sessions: [step.sessionID] });
    }
  }

  const anyIncomplete = input.allocationResults.some((result) => result.status === "incomplete");
  const allUnavailable =
    input.allocationResults.length > 0 && input.allocationResults.every((result) => result.status === "unavailable");

  const attributionSessions = new Set([
    ...input.steps.map((step) => step.sessionID),
    ...input.calls.map((call) => call.sessionID),
  ]);

  // Frozen amendment §21/§23: lifecycle uncertainty must prevent finality,
  // without changing allocation math, labels or token values.
  const lifecycleLossSessions = (predicate: (call: ToolAttributionRecord) => boolean): string[] => {
    const sessions = sortedUnique(input.calls.filter(predicate).map((call) => call.sessionID))
      .filter((session) => attributionSessions.has(session));
    return sessions.length > 256 ? [] : sessions;
  };
  const missingAfterSessions = lifecycleLossSessions(isFinalizeFlushedMissingAfter);
  if (missingAfterSessions.length > 0 || input.calls.some(
    (call) => attributionSessions.has(call.sessionID) && isFinalizeFlushedMissingAfter(call),
  )) {
    hard.push({ code: "allocation_incomplete", sessions: missingAfterSessions });
  }
  const interruptedEstimatedSessions = lifecycleLossSessions((call) =>
    call.lifecycle === "INTERRUPTED"
    && call.allocation.row !== null
    && call.allocation.classification === "estimated",
  );
  if (interruptedEstimatedSessions.length > 0 || input.calls.some(
    (call) => attributionSessions.has(call.sessionID)
      && call.lifecycle === "INTERRUPTED"
      && call.allocation.row !== null
      && call.allocation.classification === "estimated",
  )) {
    hard.push({ code: "allocation_incomplete", sessions: interruptedEstimatedSessions });
  }

  const fallbackSessions = sortedUnique(
    input.diagnostics.assistantFallback.unavailableSessions.filter((session) => attributionSessions.has(session)),
  );
  if (fallbackSessions.length > 0 || input.diagnostics.assistantFallback.truncated === true) {
    hard.push({ code: "assistant_fallback_unavailable", sessions: fallbackSessions });
  }

  // F4C-04: bounded correlation summaries feed finality only for attributed
  // sessions. `gapSignals` is diagnostics-only and never becomes a reason.
  for (const reason of correlationFinalityReasons(
    input.diagnostics.correlation,
    [...attributionSessions],
  )) {
    hard.push(reason);
  }

  const cleanup = input.diagnostics.cleanup;
  if (cleanup.completed === false || cleanup.failedStages.length > 0) {
    hard.push({ code: "cleanup_incomplete", sessions: [] });
  }

  const merged = mergeReasons(hard);

  if (input.steps.length === 0) {
    if (merged.length > 0) return { status: "unavailable", reasons: merged, overlappingAttribution: overlapping };
    const terminal = new Set(input.terminalEvidenceSessions);
    if (seen.length > 0 && seen.every((session) => terminal.has(session))) {
      return {
        status: "final",
        reasons: [{ code: "legitimate_empty_session", sessions: seen }],
        overlappingAttribution: overlapping,
      };
    }
    return {
      status: "unavailable",
      reasons: [{ code: "zero_steps_no_terminal_evidence", sessions: seen }],
      overlappingAttribution: overlapping,
    };
  }

  if (allUnavailable) {
    return {
      status: "unavailable",
      reasons: mergeReasons([
        ...merged,
        { code: "allocation_unavailable", sessions: allocationSessions(input, "unavailable") },
      ]),
      overlappingAttribution: overlapping,
    };
  }
  if (merged.length > 0 || anyIncomplete) {
    return {
      status: "incomplete",
      reasons: anyIncomplete
        ? mergeReasons([...merged, { code: "allocation_incomplete", sessions: allocationSessions(input, "incomplete") }])
        : merged,
      overlappingAttribution: overlapping,
    };
  }
  return { status: "final", reasons: [], overlappingAttribution: overlapping };
}

/** Pure finality classification; no input mutation, no wall-clock. */
export function classifyFinality(input: SnapshotInput): { status: SnapshotStatus; reasons: FinalityReason[] } {
  const analysis = analyze(input);
  return { status: analysis.status, reasons: analysis.reasons };
}

function fallbackAllocation(step: SnapshotInput["steps"][number]): AllocationResult {
  return {
    stepKey: step.stepKey,
    output: step.output,
    rows: [],
    allocated: 0,
    unallocated: step.output,
    status: "unavailable",
    method: "output_weight_largest_remainder_v1",
    reasons: ["allocation_unavailable"],
  };
}

function copyDiagnostics(input: SnapshotInput, overlappingAttribution: boolean): SnapshotDiagnostics {
  const source = input.diagnostics;
  const verdicts: Record<string, number> = {};
  for (const key of Object.keys(source.reconciliation.verdicts).sort(cmp)) {
    verdicts[key] = finite(source.reconciliation.verdicts[key as keyof typeof source.reconciliation.verdicts]);
  }
  return {
    ...source,
    collection: { ...source.collection, errorKinds: [...source.collection.errorKinds].sort(cmp) },
    evictions: { ...source.evictions, overlappingAttribution },
    dropped: { ...source.dropped },
    reconciliation: {
      verdicts: verdicts as SnapshotDiagnostics["reconciliation"]["verdicts"],
      negativeResidualSessions: [...source.reconciliation.negativeResidualSessions].sort(cmp),
      indeterminateSessions: [...source.reconciliation.indeterminateSessions].sort(cmp),
    },
    cleanup: { ...source.cleanup, failedStages: [...source.cleanup.failedStages].sort(cmp) },
    assistantFallback: {
      ...source.assistantFallback,
      availableSessions: [...source.assistantFallback.availableSessions].sort(cmp),
      unavailableSessions: [...source.assistantFallback.unavailableSessions].sort(cmp),
    },
  };
}

/**
 * Build the complete schema-v2 snapshot. Deterministic under reordering of
 * calls, eviction records, diagnostic sets and (index-paired) steps: all emitted
 * arrays are sorted by content-free IDs.
 */
export function buildAttributionSnapshot(input: SnapshotInput): ToolAttributionSnapshot {
  const analysis = analyze(input);

  const allocationByStep = new Map<string, AllocationResult>();
  for (const result of input.allocationResults) {
    if (typeof result?.stepKey === "string") allocationByStep.set(result.stepKey, result);
  }

  const measuredSteps: StepAttributionRecord[] = input.steps
    .map((step, index): StepAttributionRecord => {
      const allocation = allocationByStep.get(step.stepKey) ?? input.allocationResults[index] ?? fallbackAllocation(step);
      const rows = new Map(allocation.rows.map((row) => [row.callID, row]));
      const toolCalls = input.calls
        .filter((call) => call.sessionID === step.sessionID && call.assistantMessageID === step.assistantMessageID)
        .map((call) => {
          const row = rows.get(call.callID) ?? null;
          return {
            ...call,
            stepKey: step.stepKey,
            promptKey: step.binding?.promptKey ?? step.promptKey ?? call.promptKey ?? null,
            promptConfidence: step.binding?.confidence ?? call.promptConfidence,
            promptBasis: step.binding?.basis ?? call.promptBasis,
            allocation: {
              classification: row !== null ? row.allocationClass : "unavailable",
              row,
              reason: row?.reason,
            },
          };
        })
        .sort(
          (left, right) =>
            cmp(left.callID, right.callID) ||
            cmp(left.sessionID, right.sessionID) ||
            cmp(left.assistantMessageID, right.assistantMessageID),
        );
      const nativeUsage = nativeUsageOf(step.tokens);
      const nativeCost = typeof step.costUSD === "number" && Number.isFinite(step.costUSD)
        ? step.costUSD
        : undefined;
      return {
        stepKey: step.stepKey,
        sessionID: step.sessionID,
        assistantMessageID: step.assistantMessageID,
        promptKey: step.binding?.promptKey ?? step.promptKey ?? null,
        ...(step.binding?.confidence ?? step.promptConfidence
          ? { promptConfidence: step.binding?.confidence ?? step.promptConfidence }
          : {}),
        ...(step.binding?.basis ?? step.promptBasis
          ? { promptBasis: step.binding?.basis ?? step.promptBasis }
          : {}),
        measuredOutput: step.output,
        allocation,
        toolCalls,
        conservation: {
          allocated: allocation.allocated,
          unallocated: allocation.unallocated,
          equalsOutput: allocation.allocated + allocation.unallocated === step.output,
          status: allocation.status,
        },
        ...(nativeUsage !== undefined ? { nativeUsage } : {}),
        ...(nativeCost !== undefined ? { nativeCostUSD: nativeCost } : {}),
      };
    })
    .sort((left, right) => cmp(left.stepKey, right.stepKey) || cmp(left.sessionID, right.sessionID));

  // F4C-04: confidence floor only; no token, allocation or conservation value
  // is mutated by a bounded correlation degradation summary.
  applyCorrelationConfidenceFloor(
    measuredSteps.flatMap((step) => step.toolCalls),
    input.diagnostics.correlation,
  );

  // F4A-P0-02: eligibility + closed MCP class filter run before the scoped
  // rollup dedupe. Non-MCP calls stay visible in `measuredSteps[].toolCalls`.
  const rollupInputs = measuredSteps.flatMap((step) =>
    step.toolCalls
      .filter(
        (call) =>
          call.allocation.row !== null &&
          call.allocation.row.eligible === true &&
          call.allocation.row.allocationClass === "estimated" &&
          call.identity !== null &&
          typeof call.identity === "object" &&
          isMcpIdentityClass(call.identity.sourceClass),
      )
      .map((call) => ({
        sessionID: call.sessionID,
        identity: call.identity,
        allocated: call.allocation.row!.allocated,
        callID: call.callID,
        eligible: call.allocation.row!.eligible,
      })),
  );
  const mcpRollups: McpRollup[] = rollupMcpScoped(rollupInputs);

  // F-09/F-10: include fallback steps that have no supplied allocation result
  // and sum in sorted order so fractional values cannot vary with input order.
  const fallbackUnallocated = input.steps.reduce((sum, step, index) =>
    !allocationByStep.has(step.stepKey) && input.allocationResults[index] === undefined
      ? sum + step.output
      : sum, 0);
  const unattributedOutput = [
    ...input.allocationResults.map((result) => finite(result?.unallocated)),
    fallbackUnallocated,
  ].sort((left, right) => left - right).reduce((sum, value) => sum + value, 0);
  const toolEvicted = finite(input.toolSnapshot.evicted);
  const evictionCount =
    toolEvicted + finite(input.diagnostics.evictions.collectorEphemeral) + finite(input.diagnostics.evictions.ledgerSteps);

  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: analysis.status,
    finalityReasons: analysis.reasons,
    diagnostics: {
      ...copyDiagnostics(input, analysis.overlappingAttribution),
      unavailableSteps: {
        total: Math.max(finite(input.unavailableStepTotal ?? 0), input.unavailableSteps.length),
        emitted: input.unavailableSteps.length,
        truncated: finite(input.unavailableStepTotal ?? 0) > input.unavailableSteps.length,
      },
    },
    measuredSteps,
    unavailableSteps: input.unavailableSteps
      .map((step) => ({ ...step, candidates: step.candidates.map((candidate) => ({ ...candidate })) }))
      .sort((left, right) => cmp(left.stepKey, right.stepKey) || cmp(left.assistantMessageID, right.assistantMessageID)),
    unattributedOutput,
    mcpRollups,
    correctionCount: finite(input.toolSnapshot.corrections),
    conflictCount: finite(input.toolSnapshot.conflicts)
      + finite(input.ledgerSnapshot.activeConflicts ?? input.ledgerSnapshot.conflicts),
    expiryCount: finite(input.toolSnapshot.expired) + finite(input.ledgerSnapshot.expired),
    evictionCount,
    limitations: [
      "Tool/MCP token values are estimated, never measured",
      "input, reasoning and cache buckets remain unattributed at tool level",
      "cost allocation unavailable in V1",
      "Runtime-unverified: L0/high MCP confirmation, real-provider parallel scheduling, live duplicate/reordered delivery, SIGKILL cleanup",
      "Conflicted measured steps are excluded from allocation, reported as unavailable, and never redistributed or clamped.",
      "Malformed authoritative usage is reported as unavailable and never fabricated, clamped or redistributed.",
      "Bounded correlation degradation can downgrade attribution confidence and prevent finality without changing measured values.",
    ],
  };
}
