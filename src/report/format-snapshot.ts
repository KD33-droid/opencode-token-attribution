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
import { UNATTRIBUTED_BASES } from "./prompt-aggregation.ts";
import { groupStepsByPrompt, type PromptGroupInput } from "./prompt-group.ts";
import { safeScalar } from "../privacy/scalars.ts";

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

interface SessionGroup {
  measured: Sum;
  allocated: Sum;
  unallocated: Sum;
  unavailable: number;
  tools: ToolEntry[];
}

/** Finite supplementary footprint value, or undefined when not displayable. */
function footprintTokensOf(raw: Record<string, unknown>): number | undefined {
  const footprint = isObject(raw.footprint) ? raw.footprint : undefined;
  if (footprint?.classification !== "estimated") return undefined;
  const tokens = footprint.combinedTokens;
  return typeof tokens === "number" && Number.isFinite(tokens) ? tokens : undefined;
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
  const footprint = footprintTokensOf(raw);
  return `  tool ${entry.callID} (${scalar(raw.toolName)}) lifecycle ${scalar(raw.lifecycle)}`
    + ` outcome ${scalar(raw.semanticOutcome)} MCP ${identity === undefined ? UNKNOWN : scalar(identity.sourceClass)}`
    + ` allocation ${label} ${allocated} tokens${label === "estimated" ? " (allocation share)" : ""}`
    + (footprint === undefined ? "" : ` footprint estimated ${count(footprint)} tokens (byte-proxy footprint)`);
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
    "- allocation share: estimated share of measured output (CLI field)",
    "- byte-proxy footprint: supplementary argument/result estimate; not billed usage",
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
        + ` allocated ${rollup.allocated} tokens${typeof rollup.allocated === "number" ? " (estimated allocation share)" : ""}`
        + ` confidence ${rollup.confidence}`,
      );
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
  /** Which supplementary estimate produced the number. */
  basis: "footprint" | "allocation share";
}

/**
 * Estimated tool/MCP allocations for one prompt. Only estimated rows contribute;
 * unavailable rows are omitted rather than shown as fabricated zero. MCP rows
 * are identified by their allowlisted source class, never by run-wide rollups.
 */
function estimatedUsage(step: Record<string, unknown>, mcp: boolean): UsageEntry[] {
  const entries = new Map<string, UsageEntry>();
  const seenCalls = new Set<string>();
  for (const rawCall of arrayOf(step.toolCalls)) {
    if (!isObject(rawCall)) continue;
    const callID = scalar(rawCall.callID, "");
    if (callID.length === 0 || seenCalls.has(callID)) continue;
    seenCalls.add(callID);
    const allocation = isObject(rawCall.allocation) ? rawCall.allocation : undefined;
    const row = allocation !== undefined && isObject(allocation.row) ? allocation.row : undefined;
    // A valid footprint is independent of the allocation bucket: it must not
    // disappear merely because allocation is unavailable.
    const footprintTokens = footprintTokensOf(rawCall);
    const allocationEstimated = (allocation?.classification ?? row?.allocationClass) === "estimated";
    const allocationTokens = allocationEstimated && row !== undefined ? row.allocated : undefined;
    const tokens = footprintTokens ?? allocationTokens;
    if (typeof tokens !== "number" || !Number.isFinite(tokens)) continue;
    const identity = isObject(rawCall.identity) ? rawCall.identity : undefined;
    const sourceClass = scalar(identity?.sourceClass);
    const isMcp = sourceClass.startsWith("mcp_");
    if (isMcp !== mcp) continue;
    // Ambiguous MCP identities stay withheld from displayed estimates even
    // when a transient footprint was recorded for the call.
    if (sourceClass === "mcp_unresolved" || sourceClass === "unknown_tool_failed") continue;
    const name = mcp
      ? scalar(identity?.serverKey, "") || scalar(rawCall.toolName)
      : scalar(rawCall.toolName);
    const basis: UsageEntry["basis"] = footprintTokens !== undefined ? "footprint" : "allocation share";
    // Never merge different bases under one label: sum each basis separately
    // so `~N (footprint)` never includes an allocation-share contribution.
    const key = `${name}\u0000${basis}`;
    const previous = entries.get(key);
    entries.set(key, previous === undefined
      ? { name, tokens, basis }
      : { ...previous, tokens: previous.tokens + tokens });
  }
  return [...entries.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.basis, b.basis));
}

function renderUsage(entries: UsageEntry[]): string {
  return entries.length === 0
    ? "None"
    : entries.map((entry) => `${entry.name} ~${count(entry.tokens)} (${entry.basis})`).join(" · ");
}

interface StatsStep extends PromptGroupInput {
  raw: Record<string, unknown>;
}

/** Closed basis codes that explicitly mean "no prompt owner was established". */
function isUnattributedStep(step: Record<string, unknown>): boolean {
  if (typeof step.promptBasis === "string" && UNATTRIBUTED_BASES.has(step.promptBasis)) return true;
  return arrayOf(step.toolCalls).some((raw) =>
    isObject(raw) && typeof raw.promptBasis === "string" && UNATTRIBUTED_BASES.has(raw.promptBasis));
}

/** Merge per-step estimated usage without changing what any single step reports. */
function mergedUsage(steps: readonly StatsStep[], mcp: boolean): UsageEntry[] {
  const entries = new Map<string, UsageEntry>();
  for (const step of steps) {
    for (const entry of estimatedUsage(step.raw, mcp)) {
      const key = `${entry.name}\u0000${entry.basis}`;
      const previous = entries.get(key);
      entries.set(key, previous === undefined
        ? { ...entry }
        : { ...previous, tokens: previous.tokens + entry.tokens });
    }
  }
  return [...entries.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.basis, b.basis));
}

/** Sum native input across a prompt group; a single unknown makes the group unknown. */
function groupedInput(steps: readonly StatsStep[]): Figure {
  let total = 0;
  for (const step of steps) {
    const input = promptInput(step.raw);
    if (input === UNKNOWN) return UNKNOWN;
    total += input;
  }
  return total;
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
    .sort((a, b) => {
      const atA = typeof a.at === "number" && Number.isFinite(a.at) ? a.at : 0;
      const atB = typeof b.at === "number" && Number.isFinite(b.at) ? b.at : 0;
      return atA - atB || cmp(scalar(a.stepKey), scalar(b.stepKey));
    });
  if (steps.length === 0) return [...heading, "No completed prompts for this session yet."].join("\n");

  const groupInputs: StatsStep[] = steps.map((step) => ({
    sessionID: scalar(step.sessionID, ""),
    assistantMessageID: scalar(step.assistantMessageID, ""),
    stepKey: scalar(step.stepKey),
    promptKey: typeof step.promptKey === "string" && step.promptKey.length > 0 ? step.promptKey : null,
    at: typeof step.at === "number" && Number.isFinite(step.at) ? step.at : undefined,
    unattributed: isUnattributedStep(step),
    raw: step,
  }));

  const lines = [...heading];
  let previousInput: number | undefined;
  let promptNumber = 0;
  for (const group of groupStepsByPrompt(groupInputs)) {
    const input = groupedInput(group.steps);
    if (group.unattributed) {
      if (input === UNKNOWN) lines.push("Unattributed steps — token usage unavailable");
      else lines.push(`Unattributed steps — ${count(input)} tokens`);
    } else {
      if (input === UNKNOWN) {
        lines.push(`Prompt ${promptNumber + 1} — token usage unavailable`);
      } else {
        const value = input as number;
        lines.push(`Prompt ${promptNumber + 1} — ${count(value)} tokens${deltaText(value, previousInput)}`);
        // Only comparable native input values establish the next delta baseline.
        previousInput = value;
      }
      promptNumber += 1;
    }
    lines.push(`  Tools: ${renderUsage(mergedUsage(group.steps, false))}`);
    lines.push(`  MCP: ${renderUsage(mergedUsage(group.steps, true))}`);
  }
  return lines.join("\n");
}
