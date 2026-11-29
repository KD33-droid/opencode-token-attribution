/**
 * Live-session attribution view.
 *
 * Rebuilds a schema-v2 snapshot from the JSONL records the correlator already
 * writes during an active session. It reuses the existing allocation engine,
 * MCP resolver and snapshot builder; it does not create a second attribution
 * engine. Ledger `step` records supply measured native usage; attribution
 * `tool` records supply tool identity inputs and the identity resolved at emit
 * time. Cumulative `snapshot` records are never used as addends.
 */
import { allocateStepOutput } from "../allocation/index.ts";
import { resolveMcpIdentity } from "../mcp/index.ts";
import { reconcileCrossChannelCalls } from "../tools/cross-channel.ts";
import type { Tokens } from "../ledger/index.ts";
import type { ToolFootprint } from "../estimation/footprint.ts";
import type { ToolCallRecord } from "../tools/index.ts";
import type {
  SnapshotInput,
  StepAttributionRecord,
  ToolAttributionRecord,
} from "./types.ts";
import { buildAttributionSnapshot, isFinalizeFlushedMissingAfter } from "./snapshot.ts";

type Rec = Record<string, unknown>;
type LiveTool = ToolCallRecord & { identity?: ToolAttributionRecord["identity"] };
type ResolvedTool = ToolCallRecord & { identity: ToolAttributionRecord["identity"] };

function isObject(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function tokensOf(value: unknown): Tokens | undefined {
  if (!isObject(value) || !isObject(value.cache)) return undefined;
  const input = finite(value.input);
  const output = finite(value.output);
  const reasoning = finite(value.reasoning);
  const read = finite(value.cache.read);
  const write = finite(value.cache.write);
  if (input === undefined || output === undefined || reasoning === undefined
    || read === undefined || write === undefined) return undefined;
  return { input, output, reasoning, cache: { read, write } };
}

function storedIdentity(value: unknown): ToolAttributionRecord["identity"] | undefined {
  if (!isObject(value) || typeof value.sourceClass !== "string") return undefined;
  return value as unknown as ToolAttributionRecord["identity"];
}

function storedFootprint(value: unknown): ToolFootprint | undefined {
  if (!isObject(value)) return undefined;
  if (value.classification !== "estimated" && value.classification !== "unavailable") return undefined;
  if (typeof value.method !== "string" || value.method.length === 0) return undefined;
  return value as unknown as ToolFootprint;
}

function isAmbiguous(call: ResolvedTool): boolean {
  const source = call.identity.sourceClass;
  // A plain `unresolved` result is the honest default for a local tool with
  // no MCP evidence; only MCP-specific ambiguity is withheld from estimates.
  return source === "mcp_unresolved" || source === "unknown_tool_failed";
}

interface LiveStep {
  stepKey: string;
  assistantMessageID: string;
  output: number;
  tokens: Tokens;
  costUSD: number | null;
  at: number;
  promptKey: string | null;
  promptConfidence?: "high" | "medium" | "low";
  promptBasis?: string;
}

function liveSteps(records: readonly unknown[], sessionID: string): LiveStep[] {
  const byMessage = new Map<string, LiveStep>();
  for (const raw of records) {
    if (!isObject(raw) || raw.kind !== "step") continue;
    if (raw.sessionID !== sessionID || raw.label !== "measured") continue;
    const tokens = tokensOf(raw.tokens);
    if (tokens === undefined) continue;
    const stepKey = typeof raw.stepKey === "string" ? raw.stepKey : "";
    const assistantMessageID = typeof raw.assistantMessageID === "string" ? raw.assistantMessageID : "";
    if (stepKey.length === 0 || assistantMessageID.length === 0) continue;
    const at = finite(raw.at) ?? 0;
    const costUSD = finite(raw.costUSD) ?? null;
    const promptKey = typeof raw.promptKey === "string" && raw.promptKey.length > 0 ? raw.promptKey : null;
    const promptConfidence = raw.confidence === "high" || raw.confidence === "medium" || raw.confidence === "low"
      ? raw.confidence
      : undefined;
    const promptBasis = typeof raw.basis === "string" && raw.basis.length > 0 ? raw.basis : undefined;
    const existing = byMessage.get(assistantMessageID);
    // Duplicate records for one assistant message can share a timestamp; a
    // later fallback record without a binding must not erase a promptKey that
    // an earlier bound record already carried.
    const prefer = existing === undefined
      || at > existing.at
      || (at === existing.at && promptKey !== null && existing.promptKey === null);
    if (prefer) {
      byMessage.set(assistantMessageID, {
        stepKey,
        assistantMessageID,
        output: tokens.output,
        tokens,
        costUSD,
        at,
        promptKey,
        ...(promptConfidence !== undefined ? { promptConfidence } : {}),
        ...(promptBasis !== undefined ? { promptBasis } : {}),
      });
    }
  }
  return [...byMessage.values()].sort((a, b) => a.stepKey.localeCompare(b.stepKey));
}

function toolLike(raw: Rec): LiveTool | undefined {
  const sessionID = typeof raw.sessionID === "string" ? raw.sessionID : "";
  const assistantMessageID = typeof raw.assistantMessageID === "string" ? raw.assistantMessageID : "";
  const callID = typeof raw.callID === "string" ? raw.callID : "";
  if (sessionID.length === 0 || assistantMessageID.length === 0 || callID.length === 0) return undefined;
  const weightRaw = isObject(raw.weight) ? raw.weight : undefined;
  const bytes = weightRaw !== undefined && weightRaw.ok === true ? finite(weightRaw.bytes) : undefined;
  const durableRaw = isObject(raw.durable) ? raw.durable : undefined;
  const durable = durableRaw !== undefined
    && typeof durableRaw.aggregateID === "string"
    && finite(durableRaw.seq) !== undefined
    ? {
      aggregateID: durableRaw.aggregateID,
      seq: finite(durableRaw.seq) as number,
      version: finite(durableRaw.version) ?? 1,
    }
    : undefined;
  const identity = storedIdentity(raw.identity);
  return {
    key: `${sessionID}\u0000${assistantMessageID}\u0000${callID}`,
    sessionID,
    assistantMessageID,
    callID,
    toolName: typeof raw.toolName === "string" ? raw.toolName : null,
    codemode: raw.codemode === true,
    codemodeConfirmed: raw.codemodeConfirmed === true,
    lifecycle: (typeof raw.lifecycle === "string" ? raw.lifecycle : "BEFORE_ONLY") as ToolCallRecord["lifecycle"],
    semanticOutcome: (typeof raw.semanticOutcome === "string" ? raw.semanticOutcome : "unavailable") as ToolCallRecord["semanticOutcome"],
    startedOrdinal: finite(raw.startedOrdinal) ?? 0,
    evidence: Array.isArray(raw.evidence) ? raw.evidence.filter((e): e is string => typeof e === "string") : [],
    confidence: "high",
    corrections: finite(raw.corrections) ?? 0,
    ...(bytes !== undefined ? { weight: { ok: true, bytes } } : {}),
    ...(typeof raw.namespaceRaw === "string" ? { namespaceRaw: raw.namespaceRaw } : {}),
    ...(typeof raw.registeredID === "string" ? { registeredID: raw.registeredID } : {}),
    ...(durable !== undefined ? { durable } : {}),
    ...(raw.evicted === true ? { evicted: true } : {}),
    ...(identity !== undefined ? { identity } : {}),
    ...((() => {
      const footprint = storedFootprint(raw.footprint);
      return footprint !== undefined ? { footprint } : {};
    })()),
  };
}

function betterFootprint(a: ToolFootprint | undefined, b: ToolFootprint): ToolFootprint {
  if (a === undefined) return b;
  const aCombined = typeof a.combinedTokens === "number" ? a.combinedTokens : 0;
  const bCombined = typeof b.combinedTokens === "number" ? b.combinedTokens : 0;
  if (bCombined > aCombined) return b;
  return a;
}

function liveTools(records: readonly unknown[], sessionID: string): LiveTool[] {
  const calls: LiveTool[] = [];
  const footprints = new Map<string, ToolFootprint>();
  for (const raw of records) {
    if (!isObject(raw) || raw.kind !== "tool" || raw.sessionID !== sessionID) continue;
    const callID = typeof raw.callID === "string" ? raw.callID : "";
    const footprint = storedFootprint(raw.footprint);
    if (callID.length > 0 && footprint !== undefined) {
      footprints.set(callID, betterFootprint(footprints.get(callID), footprint));
    }
    const call = toolLike(raw);
    if (call !== undefined) calls.push(call);
  }
  // Emitted rows are full state snapshots, so one native call produces several
  // rows per (sessionID, assistantMessageID, callID). Cross-channel
  // reconciliation expects one canonical record per native triple; feeding it
  // raw multiplicity makes its "exactly one anchor/hook" guard skip entirely.
  // Collapse to the last-emitted (most complete) row per native key first.
  // This keeps genuinely distinct channels separate for the reconciler.
  const canonical = new Map<string, LiveTool>();
  for (const call of calls) canonical.set(call.key, call);
  // Prefer completed footprints (arg+result) over argument-only BEFORE_ONLY
  // ones; never let a later row without a footprint erase a valid one.
  return (reconcileCrossChannelCalls([...canonical.values()]) as LiveTool[]).map((call) => {
    const best = footprints.get(call.callID);
    if (best === undefined) return call;
    const currentCombined = typeof call.footprint?.combinedTokens === "number"
      ? call.footprint.combinedTokens
      : 0;
    const bestCombined = typeof best.combinedTokens === "number" ? best.combinedTokens : 0;
    if (bestCombined > currentCombined) {
      return { ...call, footprint: best };
    }
    if (call.footprint === undefined) {
      return { ...call, footprint: best };
    }
    return call;
  });
}

export interface LiveRegistry {
  toolList: readonly unknown[];
  mcpList: { data?: readonly unknown[] } | null;
}

/**
 * Build a live snapshot for one session, or `undefined` when the session has
 * no completed measured steps in the live records.
 */
export function buildLiveSnapshot(
  ledgerRecords: readonly unknown[],
  toolRecords: readonly unknown[],
  registry: LiveRegistry,
  sessionID: string,
): Record<string, unknown> | undefined {
  const steps = liveSteps(ledgerRecords, sessionID);
  if (steps.length === 0) return undefined;

  const resolved: ResolvedTool[] = liveTools(toolRecords, sessionID).map((call) => ({
    ...call,
    identity: call.identity ?? resolveMcpIdentity(
      {
        toolName: call.toolName,
        namespaceRaw: call.namespaceRaw,
        codemode: call.codemode,
        codemodeConfirmed: call.codemodeConfirmed,
        lifecycle: call.lifecycle,
      },
      registry,
    ),
  }));

  const inputs = steps.map((step) => ({
    stepKey: step.stepKey,
    sessionID,
    assistantMessageID: step.assistantMessageID,
    output: step.output,
    calls: resolved
      .filter((call) => call.assistantMessageID === step.assistantMessageID && !isAmbiguous(call))
      .map((call) => ({
        callID: call.callID,
        ordinal: call.startedOrdinal,
        eligible: isFinalizeFlushedMissingAfter(call)
          ? false
          : call.codemodeConfirmed
            ? (call.identity?.sourceClass === "mcp_resolved" ? true : !call.codemode)
            : false,
        ...(call.weight?.ok === true ? { weight: call.weight.bytes } : {}),
        lifecycle: call.lifecycle,
        codemode: call.codemode,
        mcpResolved: call.identity?.sourceClass === "mcp_resolved",
      })),
  }));
  const allocationResults = inputs.map(allocateStepOutput);

  const stepRecords: StepAttributionRecord[] = steps.map((step, index) => {
    const result = allocationResults[index];
    const rows = new Map(result.rows.map((row) => [row.callID, row]));
    const toolCalls: ToolAttributionRecord[] = resolved
      .filter((call) => call.assistantMessageID === step.assistantMessageID)
      .map((call) => {
        const row = rows.get(call.callID) ?? null;
        return {
          callID: call.callID,
          sessionID,
          assistantMessageID: step.assistantMessageID,
          stepKey: step.stepKey,
          promptKey: step.promptKey,
          ...(step.promptConfidence !== undefined ? { promptConfidence: step.promptConfidence } : {}),
          ...(step.promptBasis !== undefined ? { promptBasis: step.promptBasis } : {}),
          toolName: call.toolName,
          lifecycle: call.lifecycle,
          semanticOutcome: call.semanticOutcome,
          identity: call.identity,
          allocation: {
            classification: row !== null ? row.allocationClass : "unavailable",
            row,
            reason: row?.reason,
          },
          corrections: call.corrections,
          evidence: [...call.evidence],
          ...(call.footprint !== undefined ? { footprint: call.footprint } : {}),
        };
      });
    return {
      stepKey: step.stepKey,
      sessionID,
      assistantMessageID: step.assistantMessageID,
      promptKey: step.promptKey,
      ...(step.promptConfidence !== undefined ? { promptConfidence: step.promptConfidence } : {}),
      ...(step.promptBasis !== undefined ? { promptBasis: step.promptBasis } : {}),
      measuredOutput: step.output,
      allocation: result,
      toolCalls,
      conservation: {
        allocated: result.allocated,
        unallocated: result.unallocated,
        equalsOutput: result.allocated + result.unallocated === step.output,
        status: result.status,
      },
      ...(tokensOf(step.tokens) !== undefined ? { nativeUsage: step.tokens } : {}),
      ...(step.costUSD !== null ? { nativeCostUSD: step.costUSD } : {}),
    };
  });

  const input: SnapshotInput = {
    steps: steps.map((step) => ({
      stepKey: step.stepKey,
      sessionID,
      assistantMessageID: step.assistantMessageID,
      output: step.output,
      tokens: step.tokens,
      costUSD: step.costUSD,
      promptKey: step.promptKey,
      ...(step.promptConfidence !== undefined ? { promptConfidence: step.promptConfidence } : {}),
      ...(step.promptBasis !== undefined ? { promptBasis: step.promptBasis } : {}),
      rank: 1,
    })),
    calls: stepRecords.flatMap((step) => step.toolCalls),
    allocationResults,
    registry,
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: { calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
    ledgerSnapshot: { sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0 },
    reconciliation: [],
    unavailableSteps: [],
    terminalEvidenceSessions: [sessionID],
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
      correlation: {
        sessions: [{
          sessionID, degraded: false, conflictSignals: 0, outOfOrderSignals: 0,
          expiredWithStep: 0, cancelledWithStep: 0, correctionsWithStep: 0,
          affectedStepKeys: [], truncated: false, saturated: false,
        }],
        gapSignals: 0, expiryBasisCounts: {}, sessionsTruncated: false,
      },
      unavailableSteps: { total: 0, emitted: 0, truncated: false },
    },
  };
  return buildAttributionSnapshot(input) as unknown as Record<string, unknown>;
}
