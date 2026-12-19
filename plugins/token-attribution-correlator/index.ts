/**
 * Phase 3D server plugin: prompt correlation + measured usage ledger +
 * tool/MCP attribution and estimated token allocation.
 *
 * Injects the Phase 3A collector into OpenCode V2, feeds projected events and
 * prompt admissions into the pure correlator and ledger, registers read-only
 * tool hooks, resolves MCP identity, and finalizes estimated allocations only
 * at cleanup/flush. No UI, no tokenization, no extra model calls, no telemetry.
 */
import { Plugin } from "@opencode/plugin";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { createCollector, projectPromptHook, projectAssistantMessage } from "../../src/collect/index.ts";
import {
  createFallbackAvailability,
  needsFallback,
} from "../../src/collect/fallback-availability.ts";
import {
  createCorrelator,
  type CorrelationInput,
  type CorrelationRecord,
} from "../../src/correlation/index.ts";
import { createLedger, type LedgerRecord } from "../../src/ledger/index.ts";
import {
  createToolCorrelator,
  projectBeforeHook,
  projectAfterHook,
  type ToolCallRecord,
} from "../../src/tools/index.ts";
import { resolveMcpIdentity, createRegistrySnapshot } from "../../src/mcp/index.ts";
import { projectSessionLink } from "../../src/report/session-link.ts";
import { allocateStepOutput, measureWeight } from "../../src/allocation/index.ts";
import { createEvictionRecordStore } from "../../src/tools/eviction-records.ts";
import {
  buildToolFootprint,
  estimateFootprintPart,
  footprintKey,
  type FootprintEstimate,
} from "../../src/estimation/footprint.ts";
import { reconcileCrossChannelCalls } from "../../src/tools/cross-channel.ts";
import { isFinalizeFlushedMissingAfter } from "../../src/report/snapshot.ts";
import {
  buildAttributionSnapshot,
  type StepAttributionRecord,
  type CleanupDiagnostics,
  type SnapshotInput,
} from "../../src/report/index.ts";

const CORRELATOR_TYPES = [
  "session.created",
  "session.forked",
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.inbox.delivery.changed",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.retry.scheduled",
  "session.compaction.started",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.usage.updated",
  "session.idle",
] as const;

type Marker = Record<string, unknown>;

function looksMcpLike(toolName: string | null, namespaceRaw?: string): boolean {
  if (typeof namespaceRaw === "string" && namespaceRaw.length > 0) return true;
  return typeof toolName === "string" && toolName.includes("_");
}

function resolveLogPath(envName: string, fallback: string, cwd: string): string {
  const override = process.env[envName];
  if (typeof override === "string" && override.length > 0) return resolve(cwd, override);
  return resolve(cwd, fallback);
}

export default Plugin.define({
  id: "token-attribution-correlator",
  async setup(ctx) {
    const correlationPath = resolveLogPath("OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG", ".smoke/correlator.jsonl", process.cwd());
    const ledgerPath = resolveLogPath("OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG", ".smoke/ledger.jsonl", process.cwd());
    const attributionPath = resolveLogPath("OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG", ".smoke/attribution.jsonl", process.cwd());
    const logDir = dirname(attributionPath);
    for (const path of [correlationPath, ledgerPath, attributionPath]) {
      try {
        mkdirSync(dirname(path), { recursive: true });
      } catch {
        // Observation must never prevent plugin load.
      }
    }

    const write = (path: string, marker: Marker): void => {
      try {
        appendFileSync(path, `${JSON.stringify(marker)}\n`, "utf8");
      } catch {
        // Best-effort only; never interfere with execution.
      }
    };

    write(correlationPath, { kind: "setup", plugin: "token-attribution-correlator", at: Date.now() });
    write(ledgerPath, { kind: "setup", plugin: "token-attribution-ledger", at: Date.now() });
    write(attributionPath, { kind: "setup", plugin: "token-attribution-engine", at: Date.now() });

    const correlator = createCorrelator();
    const ledger = createLedger();
    const toolCorrelator = createToolCorrelator();
    const seenSessions = new Set<string>();
    const fallbackAvailability = createFallbackAvailability();
    const evictionStore = createEvictionRecordStore();
    let hookOrdinal = 0;
    const footprintParts = new Map<string, {
      arg?: FootprintEstimate;
      result?: FootprintEstimate;
    }>();
    const footprintFor = (sessionID: string, callID: string): ReturnType<typeof buildToolFootprint> | undefined => {
      const parts = footprintParts.get(footprintKey(sessionID, callID));
      return parts === undefined ? undefined : buildToolFootprint(parts.arg, parts.result);
    };

    // Phase 4B (F4A-P0-05): explicit completeness signals. Nothing here is
    // derived from a timestamp; terminal evidence comes only from allowlisted
    // events actually observed in the collector stream.
    const errorKinds = new Set<string>();
    const terminalEvidenceSessions = new Set<string>();
    let cleanupStarted = false;
    let consumerError = false;

    const noteError = (error: unknown): void => {
      const raw = error instanceof Error ? error.name : "unknown";
      errorKinds.add(/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(raw) ? raw : "unexpected");
    };

    const TERMINAL_EVENTS = new Set([
      "session.idle",
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ]);
    const cleanupDiagnostics: CleanupDiagnostics = { completed: false, failedStages: [] };

    // MCP servers connect asynchronously, so setup-time registries may be
    // empty. Keep a projected initial snapshot and refresh lazily at the first
    // MCP-like hook and again before cleanup finalization.
    const registry = createRegistrySnapshot({
      toolList: async () => (await ctx.tool.list()) as unknown as readonly unknown[],
      mcpList: async () => (await ctx.mcp.list()) as unknown as { data?: readonly unknown[] } | null,
    });
    // Use a fixed global .smoke directory for registry to ensure TUI can find it
    const globalSmokeDir = resolve(homedir(), ".smoke");
    const registryPath = resolve(globalSmokeDir, "registry.json");
    try {
      mkdirSync(globalSmokeDir, { recursive: true });
    } catch {
      // Best-effort only
    }
    const persistRegistry = (reg: { toolList: readonly unknown[]; mcpList: { data?: readonly unknown[] } | null; refreshedAt: number }): void => {
      try {
        writeFileSync(registryPath, JSON.stringify(reg), "utf8");
      } catch {
        // Best-effort only
      }
    };
    try {
      const initial = {
        toolList: (await ctx.tool.list()) as unknown as readonly unknown[],
        mcpList: (await ctx.mcp.list()) as unknown as { data?: readonly unknown[] } | null,
        refreshedAt: Date.now(),
      };
      registry.setInitial(initial);
      persistRegistry(initial);
    } catch {
      registry.setInitial({ toolList: [], mcpList: null, refreshedAt: 0 });
    }
    let registryRefreshed = false;

    const writeLedger = (records: LedgerRecord[]): void => {
      for (const record of records) {
        write(ledgerPath, record);
        if (record.kind === "expiry") {
          evictionStore.add({
            ...(record.sessionID ? { sessionID: record.sessionID } : {}),
            ...(record.stepKey ? { stepKey: record.stepKey } : {}),
            ...(record.assistantMessageID ? { assistantMessageID: record.assistantMessageID } : {}),
            basis: `ledger:${record.reason ?? "expiry"}`,
          });
        }
      }
    };
    const emitCorrelation = (records: CorrelationRecord[]): void => {
      for (const record of records) {
        write(correlationPath, record);
        if (record.kind === "binding") ledger.ingestBinding(record);
      }
    };
    const emitTool = (records: ToolCallRecord[]): void => {
      for (const record of records) {
        // Persist the content-free MCP identity at emit time so live readers
        // do not need the server-side tool registry (unavailable to TUI plugins).
        const reg = registry.snapshot();
        const identity = resolveMcpIdentity(
          {
            toolName: record.toolName,
            namespaceRaw: record.namespaceRaw,
            codemode: record.codemode,
            codemodeConfirmed: record.codemodeConfirmed,
            lifecycle: record.lifecycle,
          },
          { toolList: reg.toolList, mcpList: reg.mcpList },
        );
        write(attributionPath, { kind: "tool", ...record, identity });
        if (record.evicted || record.reason?.includes("EXPIRED:") || record.reason?.includes("EVICTED:")) {
          evictionStore.add({
            sessionID: record.sessionID,
            assistantMessageID: record.assistantMessageID,
            callID: record.callID,
            basis: record.evicted ? "tool:capacity" : "tool:age",
          });
        }
      }
    };

    const ingest = (input: CorrelationInput): void => {
      if (input.source === "prompt") seenSessions.add(input.admission.sessionID);
      else if (input.event.sessionID) seenSessions.add(input.event.sessionID);
      if (input.source === "event" && TERMINAL_EVENTS.has(input.event.eventType) && input.event.sessionID) {
        terminalEvidenceSessions.add(input.event.sessionID);
      }

      // Derived linkage only; never a token addend and never from tool results.
      if (input.source === "event" && (
        input.event.eventType === "session.created" || input.event.eventType === "session.forked"
      )) {
        const isFork = input.event.eventType === "session.forked";
        const linkInput = isFork
          ? { data: { ...input.event.data, boundary: {} } }
          : input.event;
        const link = projectSessionLink(
          linkInput,
          isFork ? "fork_boundary" : "session_created_parentID",
          input.event.created,
        );
        if (link) write(attributionPath, { kind: "session_link", ...link });
      }

      emitCorrelation(correlator.ingest(input));
    };

    const promptRegistration = await ctx.session.hook("prompt", (event) => {
      const admission = projectPromptHook(event);
      if (admission) ingest({ source: "prompt", admission });
    });

    const beforeRegistration = await ctx.tool.hook("execute.before", async (event) => {
      const payload = projectBeforeHook(event, ++hookOrdinal);
      if (!payload) return;
      if (!registryRefreshed && looksMcpLike(payload.toolName, payload.namespaceRaw)) {
        registryRefreshed = true;
        const refreshed = await registry.refresh();
        persistRegistry(refreshed);
      }
      // Content-free integer proxy; raw input is never retained or logged.
      payload.weight = measureWeight(event.tool, event.input);
      const arg = estimateFootprintPart(
        event.tool,
        event.input,
        "argument_missing",
        "argument_serialization_failed",
      );
      const records = toolCorrelator.ingestHook(payload);
      for (const record of records) {
        const key = footprintKey(record.sessionID, record.callID);
        const parts = footprintParts.get(key) ?? {};
        parts.arg = arg;
        footprintParts.set(key, parts);
      }
      emitTool(records.map((record) => ({
        ...record,
        footprint: footprintFor(record.sessionID, record.callID),
      })));
    });
    const afterRegistration = await ctx.tool.hook("execute.after", (event) => {
      const payload = projectAfterHook(event, ++hookOrdinal);
      if (!payload) return;
      const after = event as { status?: string; result?: unknown; error?: unknown };
      const result = after.status === "completed"
        ? estimateFootprintPart(event.tool, after.result, "result_missing", "result_serialization_failed")
        : after.status === "error"
          ? estimateFootprintPart(event.tool, after.error, "result_missing", "result_serialization_failed")
          : undefined;
      const records = toolCorrelator.ingestHook(payload);
      for (const record of records) {
        const key = footprintKey(record.sessionID, record.callID);
        const parts = footprintParts.get(key) ?? {};
        if (result !== undefined) parts.result = result;
        footprintParts.set(key, parts);
      }
      emitTool(records.map((record) => ({
        ...record,
        footprint: footprintFor(record.sessionID, record.callID),
      })));
    });

    const subscribe = (options: { signal?: AbortSignal }) =>
      ctx.event.subscribe({ types: CORRELATOR_TYPES, signal: options.signal });
    const collector = createCollector(subscribe, {
      onError: (error) => {
        noteError(error);
        const detail = error instanceof Error ? error.name : "unknown";
        write(correlationPath, { kind: "error", detail, at: Date.now() });
        write(ledgerPath, { kind: "error", detail, at: Date.now() });
        write(attributionPath, { kind: "error", detail, at: Date.now() });
      },
    });

    const inspectAssistantMessages = async (sessionID: string): Promise<void> => {
      fallbackAvailability.markAttempt(sessionID);
      let messages: unknown;
      try {
        messages = await ctx.session.context({ sessionID });
      } catch {
        fallbackAvailability.markContextFailure(sessionID);
        return;
      }
      if (!Array.isArray(messages)) {
        fallbackAvailability.markContextFailure(sessionID);
        return;
      }
      const fingerprints = new Map<string, string>();
      for (const message of messages) {
        // The triggering session ID is authoritative; pinned assistant
        // messages do not carry one. Conflicting identity fails closed.
        const projected = projectAssistantMessage(message, sessionID);
        if (!projected) {
          fallbackAvailability.markRejected(sessionID);
          continue;
        }
        const key = `${projected.sessionID}\u0000${projected.assistantMessageID}`;
        const fingerprint = [
          projected.tokens.input, projected.tokens.output, projected.tokens.reasoning,
          projected.tokens.cache.read, projected.tokens.cache.write, projected.costUSD,
        ].join("|");
        const previous = fingerprints.get(key);
        if (previous !== undefined && previous !== fingerprint) {
          // Ambiguous duplicate identity: never silently pick a winner.
          // Force unavailability even if an earlier message made S available.
          fallbackAvailability.markAmbiguous(sessionID);
          continue;
        }
        fingerprints.set(key, fingerprint);
        if (fallbackAvailability.hasSeen(projected.sessionID, projected.assistantMessageID)) continue;
        const records = ledger.ingestAssistantMessage(projected);
        writeLedger(records);
        const accepted = !records.some((record) => record.kind === "error");
        if (!accepted) continue;
        if (records.some((record) => record.kind === "step" && record.label === "measured")) {
          fallbackAvailability.markAccepted(projected.sessionID, projected.assistantMessageID);
        }
      }
    };

    /** Resolve fallback availability once, after all inspections and flushes. */
    const finalizeFallbackAvailability = (): void => {
      const calls = toolCorrelator.listCalls().map((call) => ({
        sessionID: call.sessionID,
        assistantMessageID: call.assistantMessageID,
      }));
      const rank1Keys = ledger.listMeasuredSteps()
        .filter((step) => step.rank === 1)
        .map((step) => ({ sessionID: step.sessionID, assistantMessageID: step.assistantMessageID }));
      for (const sessionID of [...seenSessions].sort()) {
        if (needsFallback(sessionID, calls, rank1Keys) && !fallbackAvailability.snapshot().availableSessions.includes(sessionID)) {
          fallbackAvailability.markUnavailable(sessionID);
        }
      }
    };

    const consumer = (async () => {
      try {
        for await (const event of collector.events()) {
          const derived = event.eventType.startsWith("collector.");
          if (derived) {
            write(correlationPath, {
              kind: "derived", event: event.eventType, sessionID: event.sessionID,
              signal: event.data.signal, at: event.created,
            });
          } else {
            write(correlationPath, {
              kind: "event", event: event.eventType, sessionID: event.sessionID, at: event.created,
            });
          }

          // Filtered-subscription gaps are metadata only; never ordering evidence.
          if (derived && event.data.signal === "gap") continue;
          ingest({ source: "event", event });
          if (derived) continue;

          emitTool(toolCorrelator.ingestEvent(event));
          writeLedger(ledger.ingestEvent(event));
          if (event.eventType === "session.usage.updated" && event.data.tokens && event.data.costUSD !== undefined) {
            writeLedger(ledger.ingestSnapshot(event.sessionID ?? "", event.data.tokens, event.data.costUSD, event.created));
          }
          if (event.eventType === "session.step.ended" && event.sessionID) {
            await inspectAssistantMessages(event.sessionID);
          }
        }
      } catch (error) {
        consumerError = true;
        noteError(error);
        const detail = error instanceof Error ? error.name : "unknown";
        write(correlationPath, { kind: "error", detail, at: Date.now() });
        write(ledgerPath, { kind: "error", detail, at: Date.now() });
        write(attributionPath, { kind: "error", detail, at: Date.now() });
      }
    })();

    const finalizeAttribution = (): void => {
      const reg = registry.snapshot();
      // Gate 1 restriction: allocation is finalized only at cleanup/flush.
      // step.ended is an output-availability trigger, never an all-calls barrier.
      const flushed = toolCorrelator.finalize();
      emitTool(flushed);
      // finalize() returns only newly flushed records; listCalls() is the
      // complete retained set needed for allocation at cleanup/flush.
      // Hook and durable channels can use different assistantMessageIDs across
      // systems. Reconcile at this boundary without changing correlator identity.
      const finalCalls = reconcileCrossChannelCalls(toolCorrelator.listCalls()).map((call) => {
        const attached = footprintFor(call.sessionID, call.callID);
        return {
          ...call,
          ...(call.footprint === undefined && attached !== undefined ? { footprint: attached } : {}),
        };
      });
      const steps = ledger.listMeasuredSteps();
      const unavailableSteps = ledger.listUnavailableSteps();
      const unavailableStepTotal = ledger.unavailableStepTotal();
      for (const step of unavailableSteps) {
        write(attributionPath, { kind: "unavailable_step", ...step });
      }
      const inputs = steps.map((step) => {
        const calls = finalCalls.filter(
          (call) => call.sessionID === step.sessionID && call.assistantMessageID === step.assistantMessageID,
        );
        return {
          stepKey: step.stepKey,
          sessionID: step.sessionID,
          assistantMessageID: step.assistantMessageID,
          output: step.output,
          calls: calls.map((call) => ({
            callID: call.callID,
            ordinal: call.startedOrdinal,
            // Nested calls are never targets; a durable-first call without a
            // valid hook cannot be trusted to report codemode=false.
            eligible: isFinalizeFlushedMissingAfter(call)
              ? false
              : call.codemodeConfirmed ? !call.codemode : false,
            weight: call.weight?.ok ? call.weight.bytes : undefined,
            lifecycle: call.lifecycle,
            codemode: call.codemode,
          })),
        };
      });
      const results = inputs.map(allocateStepOutput);

      const stepRecords: StepAttributionRecord[] = steps.map((step, index) => {
        const result = results[index];
        const calls = finalCalls.filter(
          (call) => call.sessionID === step.sessionID && call.assistantMessageID === step.assistantMessageID,
        );
        const rows = new Map(result.rows.map((row) => [row.callID, row]));
        return {
          stepKey: step.stepKey,
          sessionID: step.sessionID,
          assistantMessageID: step.assistantMessageID,
          measuredOutput: step.output,
          allocation: result,
          toolCalls: calls.map((call) => {
            const row = rows.get(call.callID) ?? null;
            return {
              callID: call.callID,
              sessionID: call.sessionID,
              assistantMessageID: call.assistantMessageID,
              stepKey: step.stepKey,
              promptKey: step.binding?.promptKey ?? null,
              promptConfidence: step.binding?.confidence,
              promptBasis: step.binding?.basis,
              toolName: call.toolName,
              lifecycle: call.lifecycle,
              semanticOutcome: call.semanticOutcome,
              identity: resolveMcpIdentity(
                {
                  toolName: call.toolName,
                  namespaceRaw: call.namespaceRaw,
                  codemode: call.codemode,
                  codemodeConfirmed: call.codemodeConfirmed,
                  lifecycle: call.lifecycle,
                },
                { toolList: reg.toolList, mcpList: reg.mcpList },
              ),
              allocation: {
                classification: row ? row.allocationClass : "unavailable",
                row,
                reason: row?.reason,
              },
              corrections: call.corrections,
              reason: call.reason,
              evidence: [...call.evidence],
              ...(call.footprint !== undefined ? { footprint: call.footprint } : {}),
              ...(call.evicted ? { evicted: true } : {}),
            };
          }),
          conservation: {
            allocated: result.allocated,
            unallocated: result.unallocated,
            equalsOutput: result.allocated + result.unallocated === step.output,
            status: result.status,
          },
        };
      });

      for (const record of stepRecords) {
        write(attributionPath, {
          kind: "allocation",
          stepKey: record.stepKey,
          output: record.measuredOutput,
          allocated: record.allocation.allocated,
          unallocated: record.allocation.unallocated,
          status: record.allocation.status,
          conservation: record.conservation.equalsOutput,
        });
      }

      // Phase 4B (F4A-P0-05): all finality decisions live in the pure builder.
      // The plugin only gathers content-free signals; no timestamp is used as
      // completeness evidence.
      const toolSnapshot = toolCorrelator.snapshot();
      const ledgerSnapshot = ledger.snapshot();
      const collectorStats = collector.snapshot();
      // F4C-05: classify termination from the observed collector fact, never
      // from `cleanupStarted` alone. Cleanup abort is neither natural nor error.
      const terminationState = collector.termination().state;
      const consumerTerminationState: "natural" | "cleanup_stop" | "unexpected_abort" | "error" =
        terminationState === "error" || consumerError ? "error"
          : terminationState === "natural" ? "natural"
            : terminationState === "abort"
              ? (cleanupStarted ? "cleanup_stop" : "unexpected_abort")
              : (cleanupStarted ? "cleanup_stop" : "unexpected_abort");
      const correlationSummary = correlator.snapshot().correlation;
      const reconciliation = [...seenSessions].sort().map((sessionID) => ledger.reconcile(sessionID));
      const verdicts = {
        indeterminate: 0,
        consistent_diagnostic: 0,
        negative_residual: 0,
        missing_snapshot: 0,
        invalid_inputs: 0,
      };
      const negativeResidualSessions: string[] = [];
      const indeterminateSessions: string[] = [];
      for (const result of reconciliation) {
        verdicts[result.verdict] += 1;
        if (result.verdict === "negative_residual") negativeResidualSessions.push(result.sessionID);
        if (result.verdict === "indeterminate") indeterminateSessions.push(result.sessionID);
      }

      const snapshotInput: SnapshotInput = {
        steps,
        calls: stepRecords.flatMap((step) => step.toolCalls),
        allocationResults: results,
        registry: { toolList: reg.toolList, mcpList: reg.mcpList },
        collectorStats,
        toolSnapshot,
        ledgerSnapshot,
        reconciliation,
        unavailableSteps,
        unavailableStepTotal,
        terminalEvidenceSessions: [...terminalEvidenceSessions].sort(),
        evictionRecords: [...evictionStore.records()],
        diagnostics: {
          collection: {
            errors: collectorStats.errors + (consumerError ? 1 : 0),
            errorKinds: [...errorKinds].sort(),
            abort: terminationState === "abort" && !cleanupStarted,
            partialConsumption: terminationState !== "natural",
            consumerTermination: consumerTerminationState,
          },
          evictions: {
            collectorEphemeral: 0,
            toolCalls: toolSnapshot.expired + toolSnapshot.evicted,
            ledgerSteps: ledgerSnapshot.expired,
            overlappingAttribution: false,
            recordsTruncated: evictionStore.truncated(),
          },
          dropped: {
            unknownEvents: collectorStats.droppedUnknown,
            malformedEvents: collectorStats.droppedMalformed,
            droppedCalls: toolSnapshot.expired + toolSnapshot.evicted,
            droppedSteps: unavailableStepTotal,
          },
          reconciliation: {
            verdicts,
            negativeResidualSessions,
            indeterminateSessions,
          },
          cleanup: cleanupDiagnostics,
          assistantFallback: fallbackAvailability.snapshot(),
          correlation: correlationSummary,
        },
      };
      const snapshot = buildAttributionSnapshot(snapshotInput);
      for (const rollup of snapshot.mcpRollups) write(attributionPath, { kind: "mcp_rollup", ...rollup });
      write(attributionPath, { kind: "attribution_snapshot", ...snapshot });
    };

    return async () => {
      cleanupStarted = true;
      const stage = async (name: string, action: () => Promise<void> | void): Promise<void> => {
        try {
          await action();
        } catch {
          if (!cleanupDiagnostics.failedStages.includes(name)) cleanupDiagnostics.failedStages.push(name);
        }
      };

      await stage("collector_stop", () => collector.stop());
      await stage("hook_dispose", async () => {
        for (const registration of [promptRegistration, beforeRegistration, afterRegistration]) {
          try {
            await registration.dispose();
          } catch {
            // Individual disposals are best-effort; the stage still succeeds.
          }
        }
      });
      await stage("consumer_join", async () => {
        await consumer.catch(() => undefined);
      });
      await stage("registry_refresh", async () => {
        const refreshed = await registry.refresh();
        persistRegistry(refreshed);
      });
      await stage("assistant_fallback", async () => {
        for (const sessionID of [...seenSessions].sort()) await inspectAssistantMessages(sessionID);
      });
      await stage("fallback_availability", () => finalizeFallbackAvailability());
      await stage("correlation_flush", () => emitCorrelation(correlator.stop()));
      await stage("ledger_flush", () => writeLedger(ledger.stop()));
      await stage("reconciliation", () => {
        for (const sessionID of [...seenSessions].sort()) {
          write(ledgerPath, { kind: "reconciliation", ...ledger.reconcile(sessionID) });
        }
      });
      cleanupDiagnostics.completed = cleanupDiagnostics.failedStages.length === 0;
      await stage("finalize", () => finalizeAttribution());

      cleanupDiagnostics.completed = cleanupDiagnostics.failedStages.length === 0;
      write(correlationPath, { kind: "cleanup", at: Date.now(), snapshot: correlator.snapshot() });
      write(ledgerPath, { kind: "cleanup", at: Date.now(), snapshot: ledger.snapshot() });
      write(attributionPath, { kind: "cleanup", at: Date.now(), snapshot: toolCorrelator.snapshot() });
    };
  },
});
