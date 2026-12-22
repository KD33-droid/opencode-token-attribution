/**
 * Phase 5 E3 — pure, deterministic snapshot formatter.
 *
 * This module is a reader only. It accepts an already-parsed snapshot value,
 * never mutates it, and never reads a clock, a file, the network, the process
 * environment or any global configuration. Every emitted field is an ID, an
 * enum, a finite integer or the snapshot's frozen limitations text; no prompt,
 * tool argument, result, error body, path or credential is ever inspected.
 *
 * Output is byte-identical for identical input object values. Collection order
 * cannot change the report: sessions, tools, rollups, unavailable steps and
 * reason sessions are sorted by their content-free IDs. Finality reason lines
 * and limitations keep their input order (limitations are verbatim).
 *
 * Missing data is reported as `unknown`, never as an inferred or fabricated
 * number. Schema v1 rollup fields are disclosed only inside HISTORICAL.
 */
import { isValidFootprint } from "../estimation/footprint.ts";
import { safeScalar } from "../privacy/scalars.ts";
import { aggregateAttributionByPrompt } from "./prompt-aggregation.ts";
import type { StepAttributionRecord } from "./types.ts";

const UNKNOWN = "unknown";

type Figure = number | typeof UNKNOWN;

interface Sum {
  total: number;
  seen: boolean;
}

/** Closed code -> plain, content-free language. The code set is unchanged. */
const REASON_MESSAGES: Readonly<Record<string, string>> = {
  collection_error: "collection errors were observed",
  stream_abort: "the event stream aborted before completion",
  consumer_error: "the consumer terminated with an error",
  ephemeral_eviction_overlap: "collector ephemeral evictions overlapped retained attribution",
  tool_call_capacity_eviction: "a tool call was evicted at bounded capacity",
  tool_call_age_expiry: "an open tool call expired by age",
  ledger_step_eviction_overlap: "a ledger step eviction overlapped retained attribution",
  dropped_event: "events were dropped by the collector",
  step_conflict: "a measured step was quarantined by conflict",
  call_conflict: "tool call conflicts were observed",
  higher_seq_supersede_unresolved: "a supersede by a later durable position could not be resolved",
  allocation_incomplete: "allocation is incomplete for at least one step",
  allocation_unavailable: "allocation is unavailable for at least one step",
  assistant_fallback_unavailable: "assistant-message fallback was unavailable",
  cleanup_incomplete: "cleanup did not complete",
  rollup_classification_conflict: "MCP rollup classification conflict was observed",
  zero_steps_no_terminal_evidence: "no measured step and no terminal evidence were observed",
  legitimate_empty_session: "a legitimately empty session had observed terminal evidence",
  authoritative_usage_unavailable: "authoritative usage was malformed or unavailable",
  correlation_degraded: "correlation degradation was observed",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function cmp(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** SAFE_SCALAR-gated read of an ID/enum-like string. Content is never echoed. */
function scalar(value: unknown, fallback: string = UNKNOWN): string {
  const safe = safeScalar(value);
  return typeof safe === "string" && safe.length > 0 ? safe : fallback;
}

/** Finite numbers only; genuinely absent values stay `unknown`. */
function figure(value: unknown): Figure {
  return typeof value === "number" && Number.isFinite(value) ? value : UNKNOWN;
}

/** Length of a present array; an absent array is not an observed zero. */
function figureLength(value: unknown): Figure {
  return Array.isArray(value) ? value.length : UNKNOWN;
}

function bool(value: unknown): "true" | "false" {
  return value === true ? "true" : "false";
}

function emptySum(): Sum {
  return { total: 0, seen: false };
}

function add(sum: Sum, value: unknown): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    sum.total += value;
    sum.seen = true;
  }
}

function render(sum: Sum): Figure {
  return sum.seen ? sum.total : UNKNOWN;
}

function reasonMessage(code: string): string {
  return REASON_MESSAGES[code] ?? "an attribution completeness signal was observed";
}

interface ToolEntry {
  callID: string;
  stepKey: string;
  raw: Record<string, unknown>;
}

interface FootprintEntry {
  callID: string;
  name: string;
  mcp: boolean;
  tokens: number | undefined;
  reason: string | undefined;
}

interface SessionGroup {
  measured: Sum;
  allocated: Sum;
  unallocated: Sum;
  unavailable: number;
  tools: ToolEntry[];
  footprints: Map<string, FootprintEntry>;
}

/**
 * Read an already-persisted footprint estimate. No payload is inspected and no
 * token count is derived here: the only value used is `combinedTokens`, which
 * the correlator computed at hook time. Allocation availability never gates
 * this value.
 */
function footprintEntry(rawCall: Record<string, unknown>): FootprintEntry | undefined {
  if (!isValidFootprint(rawCall.footprint)) return undefined;
  const raw = rawCall.footprint as unknown as Record<string, unknown>;
  const identity = isObject(rawCall.identity) ? rawCall.identity : undefined;
  const mcp = scalar(identity?.sourceClass).startsWith("mcp_");
  const estimated = raw.classification === "estimated"
    && typeof raw.combinedTokens === "number"
    && Number.isFinite(raw.combinedTokens);
  const reason = typeof raw.reason === "string" ? scalar(raw.reason, "unavailable") : undefined;
  return {
    callID: scalar(rawCall.callID),
    name: mcp
      ? scalar(identity?.serverKey, "") || scalar(rawCall.toolName)
      : scalar(rawCall.toolName),
    mcp,
    tokens: estimated ? raw.combinedTokens as number : undefined,
    reason,
  };
}

function toolLine(entry: ToolEntry): string {
  const raw = entry.raw;
  const identity = isObject(raw.identity) ? raw.identity : undefined;
  // ToolAttributionRecord.allocation is itself { classification, row, reason }.
  const allocation = isObject(raw.allocation) ? raw.allocation : undefined;
  const classification = allocation === undefined ? undefined : allocation.classification;
  // Fail closed: a tool/MCP value is never labelled "measured", even if a
  // malformed producer claims otherwise.
  const label = classification === "estimated" || classification === "unavailable"
    ? classification
    : "unavailable";
  const row = allocation !== undefined && isObject(allocation.row) ? allocation.row : undefined;
  const allocated = figure(row === undefined ? undefined : row.allocated);
  return `  tool ${entry.callID} (${scalar(raw.toolName)}) lifecycle ${scalar(raw.lifecycle)}`
    + ` outcome ${scalar(raw.semanticOutcome)} MCP ${identity === undefined ? UNKNOWN : scalar(identity.sourceClass)}`
    + ` allocation ${label} ${allocated} tokens`;
}

/**
 * Format an attribution snapshot as a deterministic plain-text report.
 *
 * @throws Error only for a non-object top-level input; malformed nested arrays
 *         are skipped entry-by-entry so a partial snapshot still reports.
 */
export function formatSnapshot(input: unknown): string {
  if (!isObject(input)) throw new Error("Invalid snapshot: expected an object");

  const schemaRaw = input.schemaVersion;
  const schemaVersion = typeof schemaRaw === "number" && Number.isFinite(schemaRaw)
    ? String(schemaRaw)
    : UNKNOWN;
  const isCurrent = schemaVersion === "2";
  // A genuinely missing schema version is `unknown`, not evidence of v1.
  const isHistorical = typeof schemaRaw === "number"
    && Number.isFinite(schemaRaw)
    && schemaRaw !== 2;
  const target = scalar(input.targetVersion);
  const status = input.status === "final" ? "FINAL"
    : input.status === "incomplete" ? "INCOMPLETE"
      : "UNAVAILABLE";

  const lines: string[] = [
    "ATTRIBUTION REPORT",
    `Schema version: ${schemaVersion} (target ${target})`,
    `Status: ${status}`,
  ];

  // Status and every Why line precede all numeric breakdown sections.
  for (const raw of arrayOf(input.finalityReasons)) {
    if (!isObject(raw)) continue;
    const code = scalar(raw.code);
    const sessions = [...new Set(
      arrayOf(raw.sessions)
        .map((session) => scalar(session, ""))
        .filter((session) => session.length > 0),
    )].sort(cmp).join(",");
    lines.push(`Why: ${code} (sessions: ${sessions}) - ${reasonMessage(code)}`);
  }

  lines.push(
    "",
    "CLASSIFICATION",
    "- measured: step output bucket only",
    "- estimated: tool/MCP allocation from byte proxy; never measured",
    "- unavailable: quarantined or unallocatable; no fabricated value",
    "- unallocated: output not assigned to any eligible tool target",
    "",
    "SESSIONS",
  );

  const sessions = new Map<string, SessionGroup>();
  const groupFor = (value: unknown): SessionGroup | undefined => {
    const id = scalar(value, "");
    if (id.length === 0) return undefined;
    let group = sessions.get(id);
    if (group === undefined) {
      group = {
        measured: emptySum(),
        allocated: emptySum(),
        unallocated: emptySum(),
        unavailable: 0,
        tools: [],
        footprints: new Map<string, FootprintEntry>(),
      };
      sessions.set(id, group);
    }
    return group;
  };

  for (const raw of arrayOf(input.measuredSteps)) {
    if (!isObject(raw)) continue;
    const group = groupFor(raw.sessionID);
    if (group === undefined) continue;
    add(group.measured, raw.measuredOutput);
    const conservation = isObject(raw.conservation) ? raw.conservation : undefined;
    const allocation = isObject(raw.allocation) ? raw.allocation : undefined;
    add(group.allocated, conservation !== undefined ? conservation.allocated
      : allocation !== undefined ? allocation.allocated : undefined);
    add(group.unallocated, conservation !== undefined ? conservation.unallocated
      : allocation !== undefined ? allocation.unallocated : undefined);
    const stepKey = scalar(raw.stepKey);
    for (const rawCall of arrayOf(raw.toolCalls)) {
      if (!isObject(rawCall)) continue;
      group.tools.push({ callID: scalar(rawCall.callID), stepKey, raw: rawCall });
      const footprint = footprintEntry(rawCall);
      if (footprint === undefined || footprint.callID === "unknown") continue;
      // Duplicates per callID are normal (durable/before/after). Prefer a row
      // with a usable estimate, exactly as the live /ta-stats view does.
      const existing = group.footprints.get(footprint.callID);
      if (existing === undefined || (existing.tokens === undefined && footprint.tokens !== undefined)) {
        group.footprints.set(footprint.callID, footprint);
      }
    }
  }

  const hasUnavailable = Array.isArray(input.unavailableSteps);
  const unavailableSteps: Record<string, unknown>[] = [];
  for (const raw of arrayOf(input.unavailableSteps)) {
    if (!isObject(raw)) continue;
    unavailableSteps.push(raw);
    const group = groupFor(raw.sessionID);
    if (group !== undefined) group.unavailable += 1;
  }

  for (const id of [...sessions.keys()].sort(cmp)) {
    const group = sessions.get(id)!;
    lines.push(
      `Session ${id}: measured output ${render(group.measured)} tokens (measured);`
      + ` allocated ${render(group.allocated)} tokens (estimated);`
      + ` unallocated ${render(group.unallocated)} tokens (unallocated);`
      + ` unavailable steps ${hasUnavailable ? group.unavailable : UNKNOWN}`,
    );
    const seenCalls = new Set<string>();
    const tools = group.tools
      .slice()
      .sort((a, b) => cmp(a.callID, b.callID) || cmp(a.stepKey, b.stepKey));
    for (const tool of tools) {
      if (seenCalls.has(tool.callID)) continue;
      seenCalls.add(tool.callID);
      lines.push(toolLine(tool));
    }
  }

  const diagnostics = isObject(input.diagnostics) ? input.diagnostics : undefined;
  const collection = diagnostics !== undefined && isObject(diagnostics.collection)
    ? diagnostics.collection
    : undefined;
  const evictions = diagnostics !== undefined && isObject(diagnostics.evictions)
    ? diagnostics.evictions
    : undefined;
  const dropped = diagnostics !== undefined && isObject(diagnostics.dropped)
    ? diagnostics.dropped
    : undefined;
  const reconciliation = diagnostics !== undefined && isObject(diagnostics.reconciliation)
    ? diagnostics.reconciliation
    : undefined;
  const cleanup = diagnostics !== undefined && isObject(diagnostics.cleanup)
    ? diagnostics.cleanup
    : undefined;
  const fallback = diagnostics !== undefined && isObject(diagnostics.assistantFallback)
    ? diagnostics.assistantFallback
    : undefined;
  const truncation = diagnostics !== undefined && isObject(diagnostics.unavailableSteps)
    ? diagnostics.unavailableSteps
    : undefined;

  lines.push("", "MCP ROLLUPS (derived metadata; not a token addend)");
  // Historical (v1/unknown) rollups are not current attribution evidence and
  // are disclosed only in HISTORICAL below.
  if (isCurrent) {
    const rollups = arrayOf(input.mcpRollups)
      .filter(isObject)
      .map((raw) => ({
        server: raw.serverKey === null || raw.serverKey === undefined
          ? "unresolved"
          : scalar(raw.serverKey, "unresolved"),
        sourceClass: scalar(raw.sourceClass),
        calls: figure(raw.calls),
        allocated: figure(raw.allocated),
        confidence: scalar(raw.minConfidence),
      }))
      .sort((a, b) => cmp(a.server, b.server)
        || cmp(a.sourceClass, b.sourceClass)
        || cmp(a.confidence, b.confidence)
        || cmp(String(a.calls), String(b.calls))
        || cmp(String(a.allocated), String(b.allocated)));
    for (const rollup of rollups) {
      lines.push(
        `  server ${rollup.server} class ${rollup.sourceClass} calls ${rollup.calls}`
        + ` allocated ${rollup.allocated} tokens (estimated) confidence ${rollup.confidence}`,
      );
    }
  }

  // M10 — supplementary tool/MCP footprints. Emitted only when the snapshot
  // actually carries footprint fields, so older snapshots keep byte-identical
  // reports. These figures are estimates, never billed native tokens, and are
  // never added to any total above.
  if ([...sessions.values()].some((group) => group.footprints.size > 0)) {
    lines.push("", "TOOL FOOTPRINTS (estimated; supplementary, not native usage or billing)");
    const renderFootprint = (entry: FootprintEntry): string =>
      entry.tokens === undefined
        ? `    ${entry.name} unavailable${entry.reason === undefined ? "" : ` (${entry.reason})`}`
        : `    ${entry.name} ~${count(entry.tokens)} tokens`;
    for (const id of [...sessions.keys()].sort(cmp)) {
      const group = sessions.get(id)!;
      if (group.footprints.size === 0) continue;
      lines.push(`Session ${id}:`);
      // One canonical value per callID, then aggregate by display name exactly
      // as the live /ta-stats view does. A name with both estimated and
      // unavailable calls is shown once as estimated; no value is invented.
      const rollup = new Map<string, FootprintEntry>();
      for (const entry of group.footprints.values()) {
        const existing = rollup.get(entry.name);
        if (existing === undefined) {
          rollup.set(entry.name, { ...entry });
        } else if (existing.tokens !== undefined && entry.tokens !== undefined) {
          existing.tokens += entry.tokens;
        } else if (existing.tokens === undefined && entry.tokens !== undefined) {
          existing.tokens = entry.tokens;
          existing.reason = undefined;
        }
      }
      const entries = [...rollup.values()];
      const local = entries.filter((entry) => !entry.mcp).sort((a, b) => cmp(a.name, b.name));
      const mcp = entries.filter((entry) => entry.mcp).sort((a, b) => cmp(a.name, b.name));
      if (local.length > 0) {
        lines.push("  Local tools");
        lines.push(...local.map(renderFootprint));
      }
      if (mcp.length > 0) {
        lines.push("  MCP");
        lines.push(...mcp.map(renderFootprint));
      }
    }
  }

  lines.push("", "UNATTRIBUTED ACTIVITY");
  lines.push(`  unattributed output ${figure(input.unattributedOutput)} tokens (unallocated)`);
  if (truncation !== undefined
    && (truncation.truncated === true || figure(truncation.total) !== UNKNOWN
      && figure(truncation.emitted) !== UNKNOWN
      && Number(truncation.total) > Number(truncation.emitted))) {
    lines.push(
      `  unavailable steps emitted ${figure(truncation.emitted)} of ${figure(truncation.total)} (truncated)`,
    );
  }
  const unavailableLines = unavailableSteps
    .slice()
    .sort((a, b) => cmp(scalar(a.stepKey), scalar(b.stepKey))
      || cmp(scalar(a.assistantMessageID), scalar(b.assistantMessageID)))
    .map((raw) =>
      `  unavailable step ${scalar(raw.stepKey)} basis ${scalar(raw.basis, "conflict")}`
      + ` reason ${scalar(raw.reason)} (content-free)`);
  lines.push(...unavailableLines);

  lines.push(
    "",
    "RUN-WIDE COUNTERS (not split per session)",
    `  corrections ${figure(input.correctionCount)}; conflicts ${figure(input.conflictCount)};`
    + ` expiries ${figure(input.expiryCount)}; evictions ${figure(input.evictionCount)}`,
  );

  lines.push(
    "",
    "DIAGNOSTICS",
    `  collection errors ${figure(collection?.errors)} abort ${bool(collection?.abort)}`
    + ` consumer termination ${collection === undefined ? UNKNOWN : scalar(collection.consumerTermination)}`,
    `  dropped unknown ${figure(dropped?.unknownEvents)} malformed ${figure(dropped?.malformedEvents)}`
    + ` calls ${figure(dropped?.droppedCalls)} steps ${figure(dropped?.droppedSteps)}`,
    `  reconciliation negative residual sessions ${figureLength(reconciliation?.negativeResidualSessions)}`
    + ` indeterminate sessions ${figureLength(reconciliation?.indeterminateSessions)}`,
    `  cleanup completed ${bool(cleanup?.completed)} failed stages ${figureLength(cleanup?.failedStages)}`,
    `  assistant fallback attempted ${bool(fallback?.attempted)}`
    + ` unavailable sessions ${figureLength(fallback?.unavailableSessions)}`,
    // collectorEphemeral is a reporting convention, never an observed zero.
    `  evictions tool calls ${figure(evictions?.toolCalls)} ledger steps ${figure(evictions?.ledgerSteps)}`,
    `  eviction overlap ${bool(evictions?.overlappingAttribution)}`,
  );

  lines.push("", "LIMITATIONS (verbatim)");
  for (const limitation of arrayOf(input.limitations)) {
    if (typeof limitation === "string") lines.push(`  ${limitation}`);
  }

  // Schema v1 (or any unknown schema) is disclosed, never silently trusted.
  // Deprecated rollup fields are historical, not current attribution evidence.
  if (isHistorical) {
    lines.push(
      "",
      "HISTORICAL",
      "  schema v1 snapshot; deprecated fields are historical and not current attribution evidence",
    );
    for (const raw of arrayOf(input.mcpRollups).filter(isObject)) {
      lines.push(
        `  deprecated rollup (not current evidence): server ${scalar(raw.serverKey, "unresolved")}`
        + ` class ${scalar(raw.sourceClass)} minConfidence ${scalar(raw.minConfidence)}`
        + ` unresolved ${bool(raw.unresolved)}`,
      );
    }
  }

  return lines.join("\n");
}

/** Thousands separators for user-facing counts; no locale or clock access. */
function count(value: Figure): string {
  return value === UNKNOWN
    ? "unavailable"
    : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Native input bucket for one prompt; never inferred from other buckets. */
function promptInput(step: Record<string, unknown>): Figure {
  const usage = step.nativeUsage;
  if (!isObject(usage)) return UNKNOWN;
  return figure(usage.input);
}

/** Delta annotation between consecutive comparable native input values. */
function deltaText(current: number, previous: number | undefined): string {
  if (previous === undefined) return "";
  const delta = current - previous;
  return delta > 0 ? ` (+${count(delta)})`
    : delta < 0 ? ` (${count(delta)})`
      : " (0)";
}

interface UsageEntry {
  name: string;
  tokens: number;
  toolKey?: string;
}

/**
 * Estimated tool/MCP allocations for one prompt. Only estimated rows contribute;
 * unavailable rows are omitted rather than shown as fabricated zero. MCP rows
 * are identified by their allowlisted source class, never by run-wide rollups.
 */
function tokensForDisplay(rawCall: Record<string, unknown>): {
  tokens: number | undefined;
  fromFootprint: boolean;
} {
  const footprint = isValidFootprint(rawCall.footprint) ? rawCall.footprint : undefined;
  const footprintTokens = footprint !== undefined
    && footprint.classification === "estimated"
    && typeof footprint.combinedTokens === "number"
    && Number.isFinite(footprint.combinedTokens)
    ? footprint.combinedTokens
    : undefined;
  const allocation = isObject(rawCall.allocation) ? rawCall.allocation : undefined;
  const row = allocation !== undefined && isObject(allocation.row) ? allocation.row : undefined;
  const estimated = (allocation?.classification ?? row?.allocationClass) === "estimated";
  const allocationTokens = estimated && row !== undefined && typeof row.allocated === "number"
    && Number.isFinite(row.allocated)
    ? row.allocated
    : undefined;
  return {
    tokens: footprintTokens ?? allocationTokens,
    fromFootprint: footprintTokens !== undefined,
  };
}

function estimatedUsage(step: Record<string, unknown>, mcp: boolean): UsageEntry[] {
  const entries = new Map<string, number>();
  const calls = arrayOf(step.toolCalls).filter(isObject);

  if (mcp) {
    // M8.2: real MCP calls produce several records per callID (durable, before,
    // after). An early durable record can be allocation-unavailable while a
    // later hook record carries a valid footprint. Select the best display
    // value per callID: an estimated footprint first, otherwise an estimated
    // allocation share. A footprint is independent of output allocation, so
    // it is shown even when allocation is unavailable.
    const byCall = new Map<string, Record<string, unknown>[]>();
    for (const rawCall of calls) {
      const identity = isObject(rawCall.identity) ? rawCall.identity : undefined;
      if (!scalar(identity?.sourceClass).startsWith("mcp_")) continue;
      const callID = scalar(rawCall.callID, "");
      if (callID.length === 0) continue;
      const group = byCall.get(callID) ?? [];
      group.push(rawCall);
      byCall.set(callID, group);
    }
    for (const group of byCall.values()) {
      let chosen: { tokens: number; name: string } | undefined;
      for (const rawCall of group) {
        const display = tokensForDisplay(rawCall);
        if (display.tokens === undefined) continue;
        const identity = isObject(rawCall.identity) ? rawCall.identity : undefined;
        const name = scalar(identity?.serverKey, "") || scalar(rawCall.toolName);
        chosen = { tokens: display.tokens, name };
        if (display.fromFootprint) break;
      }
      if (chosen === undefined) continue;
      entries.set(chosen.name, (entries.get(chosen.name) ?? 0) + chosen.tokens);
    }
  } else {
    // Local tools: preserve the established first-occurrence-only behaviour.
    const seenCalls = new Set<string>();
    for (const rawCall of calls) {
      const callID = scalar(rawCall.callID, "");
      if (callID.length === 0 || seenCalls.has(callID)) continue;
      seenCalls.add(callID);
      const identity = isObject(rawCall.identity) ? rawCall.identity : undefined;
      if (scalar(identity?.sourceClass).startsWith("mcp_")) continue;
      // M13: a valid supplementary footprint is independent of allocation
      // availability. tokensForDisplay() only yields an allocation value when
      // the allocation itself is estimated, so this cannot fabricate one.
      const display = tokensForDisplay(rawCall);
      if (display.tokens === undefined) continue;
      const name = scalar(rawCall.toolName);
      entries.set(name, (entries.get(name) ?? 0) + display.tokens);
    }
  }
  return [...entries.entries()]
    .map(([name, tokens]) => ({ name, tokens }))
    .sort((a, b) => cmp(a.name, b.name));
}

function renderUsage(entries: UsageEntry[], basisMap?: Record<string, "footprint" | "allocation share" | "unavailable">): string {
  return entries.length === 0
    ? "None"
    : entries.map((entry) => {
        const lookupKey = entry.toolKey ?? entry.name;
        const basis = basisMap?.[lookupKey];
        const suffix = basis ? ` (${basis})` : "";
        return `${entry.name} ~${count(entry.tokens)}${suffix}`;
      }).join(" · ");
}

/**
 * Milestone 7 — compact, user-facing token usage for the `/ta-stats` dialog.
 * Shows each prompt's native input bucket with the delta from the previous
 * comparable prompt, plus estimated tool/MCP usage. The delta changes native
 * input usage between invocations; it is not a count of user-typed tokens.
 * Accounting status, diagnostics, cost, scopes and limitations stay in the CLI report.
 */
export function formatStats(snapshot: unknown, currentSessionID: string): string {
  if (!isObject(snapshot)) throw new Error("Invalid snapshot: expected an object");
  const heading = ["Token Usage", ""];
  if (snapshot.schemaVersion !== 2) return [...heading, "No completed prompts for this session yet."].join("\n");

  const session = scalar(currentSessionID, "");
  const steps = arrayOf(snapshot.measuredSteps)
    .filter(isObject)
    .filter((step) => scalar(step.sessionID, "") === session)
    .sort((a, b) => cmp(scalar(a.stepKey), scalar(b.stepKey)));
  if (steps.length === 0) return [...heading, "No completed prompts for this session yet."].join("\n");

  // Group steps by promptKey for merged display
  const promptGroups = aggregateAttributionByPrompt(steps as unknown as StepAttributionRecord[]);

  const lines = [...heading];
  let previousInput: number | undefined;
  let promptIndex = 0;
  promptGroups.forEach((group) => {
    if (group.unattributed) {
      const input = group.nativeUsage?.input ?? UNKNOWN;
      const tokenText = input === UNKNOWN ? "token usage unavailable" : `${count(input)} tokens`;
      lines.push(`Unattributed steps — ${tokenText}`);
    } else {
      promptIndex += 1;
      const input = group.nativeUsage?.input ?? UNKNOWN;
      if (input === UNKNOWN) {
        lines.push(`Prompt ${promptIndex} — token usage unavailable`);
      } else {
        const value = input as number;
        lines.push(`Prompt ${promptIndex} — ${count(value)} tokens${deltaText(value, previousInput)}`);
        // Only comparable native input values establish the next delta baseline.
        previousInput = value;
      }
    }
    // Render tool usage for this prompt group
    const toolEntries: { name: string; tokens: number; toolKey: string }[] = [];
    for (const [toolKey, tokens] of Object.entries(group.tools)) {
      if (tokens > 0) {
        const pipeIdx = toolKey.indexOf("|");
        const displayName = pipeIdx >= 0 ? toolKey.slice(0, pipeIdx) : toolKey;
        toolEntries.push({ name: displayName, tokens, toolKey });
      }
    }
    toolEntries.sort((a, b) => cmp(a.name, b.name));
    lines.push(`  Tools: ${renderUsage(toolEntries, group.toolBasis)}`);
    // Render MCP usage for this prompt group
    const mcpEntries: { name: string; tokens: number }[] = [];
    for (const [name, tokens] of Object.entries(group.mcp)) {
      if (tokens > 0) mcpEntries.push({ name, tokens });
    }
    mcpEntries.sort((a, b) => cmp(a.name, b.name));
    lines.push(`  MCP: ${renderUsage(mcpEntries, group.mcpBasis)}`);
  });
  return lines.join("\n");
}
