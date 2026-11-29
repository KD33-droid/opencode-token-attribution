/**
 * Phase 3D-A tool lifecycle correlator.
 *
 * Merges two independent channels — projected `execute.before`/`execute.after`
 * hooks and allowlisted `NormalizedEvent`s from the collector — by the native
 * key `(sessionID, assistantMessageID, callID)`. No synthetic identity, no
 * name-based merging, no timestamp-based correlation or completeness, and no
 * raw input/result/error content is retained. Age-bounded live state emits
 * explicit EXPIRED corrections for open calls only; capacity eviction preserves
 * terminal lifecycle and emits an explicit EVICTED record. `assistantMessageID`
 * is a finality/usage scope, never
 * an attempt key (retry events add `attempt` metadata only). Durable `seq` is
 * authoritative per call (never session-wide), so a late terminal for an
 * earlier call is not suppressed by another call's higher seq. Repeated
 * native `(sessionID, assistantMessageID, callID)` starts are resolved to the
 * lowest `startedOrdinal` with an explicit `duplicate_call_id_conflict`.
 * `codemodeConfirmed` records whether a valid hook supplied `codemode`.
 */
import type { NormalizedEvent } from "../collect/types.ts";
import { safeScalar } from "../privacy/scalars.ts";
import type {
  ToolCallRecord,
  ToolConfidence,
  ToolCorrelator,
  ToolCorrelatorOptions,
  ToolCorrelatorSnapshot,
  ToolHookPayload,
  ToolLifecycle,
  ToolWeight,
} from "./types.ts";

type TerminalSource = "after.error" | "durable.failed" | "after.completed" | "durable.success";

const TERMINAL_RANK: Readonly<Record<TerminalSource, number>> = {
  "after.error": 4,
  "durable.failed": 3,
  "after.completed": 2,
  "durable.success": 1,
};

const MAX_EVIDENCE = 32;

interface StoredCall {
  key: string;
  sessionID: string;
  assistantMessageID: string;
  callID: string;
  toolName: string | null;
  agent?: string;
  codemode: boolean;
  /** True only when a structurally valid hook payload supplied boolean `codemode`. */
  codemodeConfirmed: boolean;
  lifecycle: ToolLifecycle;
  semanticOutcome: ToolCallRecord["semanticOutcome"];
  startedOrdinal: number;
  /** Ordinal of the `before` hook merged into this call, for duplicate-ID detection. */
  startHookOrdinal?: number;
  inputStartedSeen: boolean;
  endedOrdinal?: number;
  durable?: { aggregateID: string; seq: number; version: number };
  attempt?: number;
  evidence: string[];
  confidence: ToolConfidence;
  reason?: string;
  corrections: number;
  weight?: ToolWeight;
  namespaceRaw?: string;
  registeredID?: string;
  /** Explicit bounded-capacity eviction marker (never set by age expiry). */
  evicted?: boolean;
  /** Basis recorded before recompute so the EVICTED reason suffix is stable. */
  evictionBasis?: string;

  // Raw facts (never content): terminal precedence is derived from these.
  hookStatus?: "completed" | "error";
  durableTerminal?: "success" | "failed";
  durableCalled: boolean;
  interrupted: boolean;
  finalized: boolean;
  beforeSeen: boolean;
  afterSeen: boolean;
  terminalSource?: TerminalSource;
  maxSeq?: number;
  lastCreated?: number;
  touch: number;
  notedBases: Set<string>;
  conflictBasis?: string;
  correctionBasis?: string;
}

/**
 * Content-free identity carried by a second start observation colliding on one
 * native triple. Absent fields mean "not supplied by this start", so the
 * canonical record inherits them; a hook confirms `codemode`, a durable event
 * never does. No raw content crosses this boundary.
 */
interface DuplicateStart {
  ordinal: number;
  toolName: string | null;
  codemode?: boolean;
  codemodeConfirmed?: boolean;
  weight?: ToolWeight;
  agent?: string;
  namespaceRaw?: string;
  registeredID?: string;
  created?: number;
  /** Closed evidence item contributed by this start observation. */
  startEvidence: string;
}

interface Config {
  maxCalls: number;
  maxAgeMs: number;
}

interface State {
  calls: Map<string, StoredCall>;
  config: Config;
  ordinal: number;
  /** Per-session bounded age clock; no timestamp ever enters lifecycle authority. */
  referenceCreatedBySession: Map<string, number>;
  referenceOrder: string[];
  seen: Map<string, string>;
  seenOrder: string[];
  seenLimit: number;
  retrySeq: Map<string, number>;
  retryOrder: string[];
  counters: { corrections: number; conflicts: number; expired: number; evicted: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function safeId(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : undefined;
}

function safeText(value: unknown): string | undefined {
  return safeId(value);
}

/** Collector projects durable `name` to `toolName`; accept both shapes. */
function safeName(data: Record<string, unknown>): string | undefined {
  return safeText(data.toolName ?? data.name);
}

/** Collector projects durable `error.type` to `errorType`; accept both shapes. */
function safeErrorType(data: Record<string, unknown>): string | undefined {
  const direct = safeText(data.errorType);
  if (direct !== undefined) return direct;
  return isRecord(data.error) ? safeText(data.error.type) : undefined;
}

function safeNonNegativeInteger(value: unknown): number | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "number" && Number.isInteger(scalar) && scalar >= 0 ? scalar : undefined;
}

function clampInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function resolveOptions(options: ToolCorrelatorOptions = {}): Config {
  return {
    maxCalls: clampInt(options.maxCalls, 4096),
    maxAgeMs:
      typeof options.maxAgeMs === "number" && Number.isFinite(options.maxAgeMs) && options.maxAgeMs >= 0
        ? options.maxAgeMs
        : 3_600_000,
  };
}

/** Native IDs cannot contain NUL (SAFE_SCALAR), so this separator is collision-free. */
function makeKey(sessionID: string, assistantMessageID: string, callID: string): string {
  return `${sessionID}\u0000${assistantMessageID}\u0000${callID}`;
}

function isTerminal(lifecycle: ToolLifecycle): boolean {
  return lifecycle === "COMPLETED_LIFECYCLE" || lifecycle === "FAILED_LIFECYCLE"
    || lifecycle === "UNKNOWN_TOOL_FAILED" || lifecycle === "INTERRUPTED";
}

function isOpen(lifecycle: ToolLifecycle): boolean {
  return !isTerminal(lifecycle);
}

/** Precedence mirror of `recompute`, used to decide if a late terminal upgrades. */
function currentTerminalRank(call: StoredCall): number {
  if (call.hookStatus === "error") return TERMINAL_RANK["after.error"];
  if (call.durableTerminal === "failed") return TERMINAL_RANK["durable.failed"];
  if (call.hookStatus === "completed") return TERMINAL_RANK["after.completed"];
  if (call.durableTerminal === "success") return TERMINAL_RANK["durable.success"];
  return 0;
}

function durableTerminalSource(eventType: string): TerminalSource | undefined {
  if (eventType === "session.tool.success") return "durable.success";
  if (eventType === "session.tool.failed") return "durable.failed";
  return undefined;
}

function cleanWeight(value: unknown): ToolWeight | undefined {
  if (!isRecord(value)) return undefined;
  const bytes = safeNonNegativeInteger(value.bytes);
  const ok = safeScalar(value.ok);
  if (bytes === undefined || typeof ok !== "boolean") return undefined;
  const weight: ToolWeight = { bytes, ok };
  const reason = safeText(value.reason);
  if (reason !== undefined) weight.reason = reason;
  const nameBytes = safeNonNegativeInteger(value.nameBytes);
  if (nameBytes !== undefined) weight.nameBytes = nameBytes;
  const argBytes = safeNonNegativeInteger(value.argBytes);
  if (argBytes !== undefined) weight.argBytes = argBytes;
  return weight;
}

function readHookPayload(payload: unknown): ToolHookPayload | null {
  if (!isRecord(payload)) return null;
  if (payload.phase !== "before" && payload.phase !== "after") return null;
  const sessionID = safeId(payload.sessionID);
  const assistantMessageID = safeId(payload.messageID ?? payload.assistantMessageID);
  const callID = safeId(payload.callID ?? payload.id);
  const ordinal = finite(payload.ordinal);
  const codemodeScalar = safeScalar(payload.codemode);
  if (sessionID === undefined || assistantMessageID === undefined || callID === undefined
    || ordinal === undefined || typeof codemodeScalar !== "boolean") return null;

  let toolName: string | null = null;
  if (payload.toolName !== null && payload.toolName !== undefined) {
    toolName = safeId(payload.toolName) ?? null;
  }
  let status: "completed" | "error" | undefined;
  if (payload.status !== undefined) {
    if (payload.status !== "completed" && payload.status !== "error") return null;
    status = payload.status;
  }
  if (payload.phase === "after" && status === undefined) return null;

  const agent = safeText(payload.agent);
  const namespaceRaw = safeText(payload.namespaceRaw);
  const created = finite(payload.created);
  const weight = cleanWeight(payload.weight);

  return {
    phase: payload.phase,
    sessionID,
    assistantMessageID,
    callID,
    toolName,
    ...(agent !== undefined ? { agent } : {}),
    codemode: codemodeScalar,
    ...(status !== undefined ? { status } : {}),
    ...(namespaceRaw !== undefined ? { namespaceRaw } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ordinal,
    ...(created !== undefined ? { created } : {}),
  };
}

/** Normalize a colliding hook "before" into the canonical merge input. */
function duplicateStartFromHook(payload: ToolHookPayload): DuplicateStart {
  return {
    ordinal: payload.ordinal,
    toolName: payload.toolName,
    codemode: payload.codemode,
    codemodeConfirmed: true,
    ...(payload.weight !== undefined ? { weight: payload.weight } : {}),
    ...(payload.agent !== undefined ? { agent: payload.agent } : {}),
    ...(payload.namespaceRaw !== undefined ? { namespaceRaw: payload.namespaceRaw } : {}),
    ...(payload.created !== undefined ? { created: payload.created } : {}),
    startEvidence: "hook.before",
  };
}

/** Normalize a colliding durable "input.started" into the canonical merge input. */
function duplicateStartFromDurable(
  data: Record<string, unknown>,
  ordinal: number,
  created: number | undefined,
): DuplicateStart {
  return {
    ordinal,
    toolName: safeName(data) ?? null,
    ...(created !== undefined ? { created } : {}),
    startEvidence: "durable.input_started",
  };
}

/**
 * Deterministic evidence join for a canonical duplicate merge: conflict and
 * correction codes first, then prior evidence, then the incoming start's
 * evidence. Every item is a closed code (no raw content), deduplicated, capped
 * at `MAX_EVIDENCE`, with an explicit `evidence_truncated` disclosure on
 * overflow. The new conflict basis is pre-seeded so `note()` cannot append it
 * out of priority order.
 */
function mergeDuplicateEvidence(call: StoredCall, incomingEvidence: string): void {
  const conflicts: string[] = [];
  const prior: string[] = [];
  for (const item of call.evidence) {
    if (item.startsWith("conflict:") || item.startsWith("correction:")) conflicts.push(item);
    else prior.push(item);
  }
  const basis = "conflict:duplicate_call_id_conflict";
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (item: string): void => {
    if (!seen.has(item)) {
      seen.add(item);
      ordered.push(item);
    }
  };
  for (const item of conflicts) push(item);
  push(basis);
  for (const item of prior) push(item);
  push(incomingEvidence);
  if (ordered.length > MAX_EVIDENCE) {
    call.evidence = [...ordered.slice(0, MAX_EVIDENCE - 1), "evidence_truncated"];
  } else {
    call.evidence = ordered;
  }
}

function fingerprint(eventType: string, data: Record<string, unknown>, durableSeen: boolean): string {
  return [
    eventType,
    durableSeen ? "durable" : "ephemeral",
    safeId(data.sessionID) ?? "",
    safeId(data.assistantMessageID) ?? "",
    safeId(data.callID) ?? "",
    safeName(data) ?? "",
    safeScalar(data.attempt) ?? "",
    safeScalar(data.executed) ?? "",
    safeErrorType(data) ?? "",
    safeText(data.reason) ?? "",
  ].join("\u0000");
}

export function createToolCorrelator(options: ToolCorrelatorOptions = {}): ToolCorrelator {
  const config = resolveOptions(options);
  const state: State = {
    calls: new Map(),
    config,
    ordinal: 0,
    referenceCreatedBySession: new Map(),
    referenceOrder: [],
    seen: new Map(),
    seenOrder: [],
    seenLimit: Math.max(64, config.maxCalls * 4),
    retrySeq: new Map(),
    retryOrder: [],
    counters: { corrections: 0, conflicts: 0, expired: 0, evicted: 0 },
  };

  function addEvidence(call: StoredCall, item: string): void {
    if (!call.evidence.includes(item) && call.evidence.length < MAX_EVIDENCE) call.evidence.push(item);
  }

  function refreshConfidence(call: StoredCall): void {
    const hasTerminal = call.hookStatus !== undefined || call.durableTerminal !== undefined;
    if (call.notedBases.size > 0 || call.interrupted || (call.finalized && !hasTerminal)) {
      call.confidence = "low";
    } else if (call.hookStatus !== undefined && call.durableTerminal !== undefined) {
      call.confidence = "high";
    } else {
      call.confidence = "medium";
    }
  }

  function recompute(call: StoredCall): void {
    let lifecycle: ToolLifecycle;
    let outcome: ToolCallRecord["semanticOutcome"];
    let reason: string;

    if (call.hookStatus === "error") {
      lifecycle = "FAILED_LIFECYCLE";
      outcome = "hook_error";
      reason = "hook_after_error";
    } else if (call.durableTerminal === "failed") {
      const unknownTool = !call.afterSeen && !call.durableCalled;
      lifecycle = unknownTool ? "UNKNOWN_TOOL_FAILED" : "FAILED_LIFECYCLE";
      outcome = "durable_failed";
      reason = unknownTool ? "before_only_durable_failed" : "durable_tool_failed";
    } else if (call.hookStatus === "completed") {
      lifecycle = "COMPLETED_LIFECYCLE";
      outcome = "lifecycle_completed_unknown";
      reason = "hook_after_completed_semantic_unknown";
    } else if (call.durableTerminal === "success") {
      lifecycle = "COMPLETED_LIFECYCLE";
      outcome = "lifecycle_completed_unknown";
      reason = "durable_success_semantic_unknown";
    } else if (call.interrupted) {
      lifecycle = "INTERRUPTED";
      outcome = "interrupted";
      reason = "session_execution_interrupted";
    } else if (call.finalized) {
      lifecycle = "MISSING_AFTER";
      outcome = "unavailable";
      reason = "finalize_flush_no_terminal";
    } else if (call.durableCalled) {
      lifecycle = "RUNNING";
      outcome = "unavailable";
      reason = "durable_called_no_terminal";
    } else {
      lifecycle = "BEFORE_ONLY";
      outcome = "unavailable";
      reason = "before_only_no_terminal";
    }

    call.lifecycle = lifecycle;
    call.semanticOutcome = outcome;
    call.reason = `${reason}${call.conflictBasis ? `;conflict:${call.conflictBasis}` : ""}${call.correctionBasis ? `;correction:${call.correctionBasis}` : ""}${call.evictionBasis ? `;EVICTED:${call.evictionBasis}` : ""}`;
    refreshConfidence(call);
  }

  /** Additive, deduplicated correction/conflict record for one stored call. */
  function note(call: StoredCall, basis: string, conflict: boolean): boolean {
    if (call.notedBases.has(basis)) return false;
    call.notedBases.add(basis);
    call.corrections += 1;
    state.counters.corrections += 1;
    if (conflict) {
      state.counters.conflicts += 1;
      call.conflictBasis = call.conflictBasis ? `${call.conflictBasis},${basis}` : basis;
      addEvidence(call, `conflict:${basis}`);
    } else {
      call.correctionBasis = call.correctionBasis ? `${call.correctionBasis},${basis}` : basis;
      addEvidence(call, `correction:${basis}`);
    }
    recompute(call);
    return true;
  }

  function remember(slot: string, fp: string): "new" | "duplicate" | "conflict" {
    const previous = state.seen.get(slot);
    if (previous !== undefined) return previous === fp ? "duplicate" : "conflict";
    state.seen.set(slot, fp);
    state.seenOrder.push(slot);
    while (state.seenOrder.length > state.seenLimit) {
      const oldest = state.seenOrder.shift();
      if (oldest !== undefined) state.seen.delete(oldest);
    }
    return "new";
  }

  function rememberSeq(map: Map<string, number>, order: string[], key: string, seq: number): void {
    map.set(key, seq);
    order.push(key);
    while (order.length > state.seenLimit) {
      const oldest = order.shift();
      if (oldest !== undefined) map.delete(oldest);
    }
  }

  function snapshotCall(call: StoredCall): ToolCallRecord {
    return {
      key: call.key,
      sessionID: call.sessionID,
      assistantMessageID: call.assistantMessageID,
      callID: call.callID,
      toolName: call.toolName,
      ...(call.agent !== undefined ? { agent: call.agent } : {}),
      codemode: call.codemode,
      codemodeConfirmed: call.codemodeConfirmed,
      lifecycle: call.lifecycle,
      semanticOutcome: call.semanticOutcome,
      startedOrdinal: call.startedOrdinal,
      ...(call.endedOrdinal !== undefined ? { endedOrdinal: call.endedOrdinal } : {}),
      ...(call.durable ? { durable: { ...call.durable } } : {}),
      ...(call.attempt !== undefined ? { attempt: call.attempt } : {}),
      evidence: [...call.evidence],
      confidence: call.confidence,
      ...(call.reason !== undefined ? { reason: call.reason } : {}),
      corrections: call.corrections,
      ...(call.weight ? { weight: { ...call.weight } } : {}),
      ...(call.namespaceRaw !== undefined ? { namespaceRaw: call.namespaceRaw } : {}),
      ...(call.registeredID !== undefined ? { registeredID: call.registeredID } : {}),
      ...(call.evicted ? { evicted: true } : {}),
    };
  }

  /** Age-only removal of an open, non-finalized call; called only by checkAge. */
  function expireForAge(call: StoredCall, basis: string, out: ToolCallRecord[]): void {
    state.calls.delete(call.key);
    note(call, `expired:${basis}`, false);
    call.lifecycle = "MISSING_AFTER";
    call.semanticOutcome = "unavailable";
    call.reason = `EXPIRED:${basis}`;
    call.confidence = "low";
    call.finalized = true;
    addEvidence(call, "expired");
    addEvidence(call, basis);
    state.counters.expired += 1;
    out.push(snapshotCall(call));
  }

  /**
   * Explicit bounded-capacity eviction. The LRU victim is deleted from live
   * state but its terminal lifecycle/semantic outcome are preserved: recompute
   * derives them from raw facts and only appends the EVICTED reason suffix.
   */
  function evictForCapacity(out: ToolCallRecord[]): void {
    while (state.calls.size >= config.maxCalls) {
      let victim: StoredCall | undefined;
      for (const candidate of state.calls.values()) {
        if (!victim || candidate.touch < victim.touch) victim = candidate;
      }
      if (!victim) break;
      state.calls.delete(victim.key);
      victim.evictionBasis = "call_cap_eviction";
      note(victim, "evicted:call_cap", false);
      victim.evicted = true;
      addEvidence(victim, "evicted");
      addEvidence(victim, "call_cap_eviction");
      state.counters.evicted += 1;
      out.push(snapshotCall(victim));
    }
  }

  function makeCall(
    sessionID: string,
    assistantMessageID: string,
    callID: string,
    toolName: string | null,
    codemode: boolean,
    ordinal: number,
    created: number | undefined,
    out: ToolCallRecord[],
  ): StoredCall {
    evictForCapacity(out);
    const call: StoredCall = {
      key: makeKey(sessionID, assistantMessageID, callID),
      sessionID,
      assistantMessageID,
      callID,
      toolName,
      codemode,
      codemodeConfirmed: false,
      lifecycle: "BEFORE_ONLY",
      semanticOutcome: "unavailable",
      startedOrdinal: ordinal,
      inputStartedSeen: false,
      evidence: [],
      confidence: "medium",
      reason: "before_only_no_terminal",
      corrections: 0,
      durableCalled: false,
      interrupted: false,
      finalized: false,
      beforeSeen: false,
      afterSeen: false,
      touch: state.ordinal,
      notedBases: new Set(),
      ...(created !== undefined ? { lastCreated: created } : {}),
    };
    state.calls.set(call.key, call);
    return call;
  }

  /**
   * Deterministic duplicate-`callID` resolution inside one
   * `(sessionID, assistantMessageID)`: canonical authority is the lowest
   * `startedOrdinal`, never map insertion/arrival order. The collision is
   * always disclosed as an explicit conflict on the canonical record.
   */
  function canonicalForDuplicate(current: StoredCall, incoming: DuplicateStart): StoredCall {
    // Keep the stored record: no makeCall(), no evictForCapacity(). Every
    // accepted observation is merged into it, so a lower-ordinal start arriving
    // later can never discard terminal facts, measurement or evidence (F4C-L-15).
    const canonical = current;
    const lower = incoming.ordinal < canonical.startedOrdinal;

    // Ordinal authority is the minimum; arrival order can never raise identity.
    canonical.startedOrdinal = Math.min(canonical.startedOrdinal, incoming.ordinal);
    canonical.startHookOrdinal = Math.min(
      canonical.startHookOrdinal ?? canonical.startedOrdinal,
      incoming.ordinal,
    );
    if (incoming.created !== undefined
      && (canonical.lastCreated === undefined || incoming.created > canonical.lastCreated)) {
      canonical.lastCreated = incoming.created;
    }

    // Identity comes from the lowest-ordinal start when it supplies the field,
    // otherwise the stored value is inherited. codemodeConfirmed is sticky.
    if (lower) {
      if (incoming.toolName !== null) canonical.toolName = incoming.toolName;
      if (incoming.codemode !== undefined) canonical.codemode = incoming.codemode;
      // F-05: weight belongs to the canonical (lowest-ordinal) start. A
      // lower-ordinal start without usable weight must not inherit a discarded
      // higher-ordinal measurement unless a terminal fact was already accepted
      // on this call (then the measurement belongs to that terminal).
      if (incoming.weight !== undefined) canonical.weight = incoming.weight;
      else if (canonical.hookStatus === undefined && canonical.durableTerminal === undefined) {
        canonical.weight = undefined;
      }
      if (incoming.agent !== undefined) canonical.agent = incoming.agent;
      if (incoming.namespaceRaw !== undefined) canonical.namespaceRaw = incoming.namespaceRaw;
      if (incoming.registeredID !== undefined) canonical.registeredID = incoming.registeredID;
    }
    if (incoming.codemodeConfirmed === true) canonical.codemodeConfirmed = true;

    // Terminal/state facts stay untouched on `canonical`: hookStatus,
    // durableTerminal, maxSeq, durable, endedOrdinal, terminalSource,
    // durableCalled, interrupted, finalized, beforeSeen, afterSeen,
    // inputStartedSeen, attempt, evicted and evictionBasis. Terminal conflicts
    // keep the existing TERMINAL_RANK precedence via recompute/setTerminalSource.
    mergeDuplicateEvidence(canonical, incoming.startEvidence);

    // Exactly one disclosure on the canonical record; notedBases is inherited
    // with the record, so repeated duplicates cannot double-count.
    note(canonical, "duplicate_call_id_conflict", true);
    recompute(canonical);
    return canonical;
  }

  function touch(call: StoredCall, created?: number): void {
    call.touch = state.ordinal;
    if (created !== undefined && (call.lastCreated === undefined || created > call.lastCreated)) {
      call.lastCreated = created;
    }
  }

  /**
   * Bounded per-session age clock. Only a strictly greater `created` advances
   * a session's reference; the session order is trimmed to `seenLimit`.
   */
  function advanceSessionReference(sessionID: string, created: number): void {
    const previous = state.referenceCreatedBySession.get(sessionID);
    if (previous !== undefined && created <= previous) return;
    if (previous === undefined) state.referenceOrder.push(sessionID);
    state.referenceCreatedBySession.set(sessionID, created);
    while (state.referenceOrder.length > state.seenLimit) {
      const oldest = state.referenceOrder.shift();
      if (oldest !== undefined) state.referenceCreatedBySession.delete(oldest);
    }
  }

  function checkAge(out: ToolCallRecord[]): void {
    for (const call of [...state.calls.values()]) {
      // Terminal (including INTERRUPTED) and finalized records are never aged.
      if (isTerminal(call.lifecycle) || call.finalized) continue;
      if (call.lastCreated === undefined) continue;
      const reference = state.referenceCreatedBySession.get(call.sessionID);
      if (reference === undefined) continue;
      if (reference - call.lastCreated > config.maxAgeMs) expireForAge(call, "age_cap", out);
    }
  }

  function applyHookFields(call: StoredCall, payload: ToolHookPayload): void {
    if (payload.toolName !== null) {
      if (call.toolName === null) call.toolName = payload.toolName;
      else if (call.toolName !== payload.toolName) note(call, "tool_name_change", true);
    }
    if (payload.namespaceRaw !== undefined) {
      if (call.namespaceRaw === undefined) call.namespaceRaw = payload.namespaceRaw;
      else if (call.namespaceRaw !== payload.namespaceRaw) note(call, "namespace_change", true);
    }
    if (payload.agent !== undefined && call.agent === undefined) call.agent = payload.agent;
    if (call.weight === undefined && payload.weight !== undefined) call.weight = payload.weight;
    // The hook is authoritative for codemode; durable events provide no such
    // field. Only a structurally valid hook confirms it (CM-05 guard).
    call.codemode = payload.codemode;
    call.codemodeConfirmed = true;
  }

  function applyDurableName(call: StoredCall, data: Record<string, unknown>): void {
    const name = safeName(data);
    if (name === undefined) return;
    if (call.toolName === null) call.toolName = name;
    else if (call.toolName !== name) note(call, "tool_name_change", true);
  }

  function setTerminalSource(call: StoredCall, source: TerminalSource): void {
    if (call.terminalSource === undefined || TERMINAL_RANK[source] > TERMINAL_RANK[call.terminalSource]) {
      call.terminalSource = source;
    }
  }

  function ingestHook(raw: ToolHookPayload): ToolCallRecord[] {
    const payload = readHookPayload(raw);
    if (!payload) return [];
    state.ordinal += 1;
    if (payload.created !== undefined) {
      advanceSessionReference(payload.sessionID, payload.created);
    }

    const out: ToolCallRecord[] = [];
    const key = makeKey(payload.sessionID, payload.assistantMessageID, payload.callID);
    let call = state.calls.get(key);
    if (!call) {
      call = makeCall(payload.sessionID, payload.assistantMessageID, payload.callID,
        payload.toolName, payload.codemode, payload.ordinal, payload.created, out);
    }
    touch(call, payload.created);

    if (payload.phase === "before") {
      // A second "start" under the same native triple is a duplicate-callID
      // collision. Canonical authority is the lowest startedOrdinal, so a
      // later-arriving earlier call takes over deterministically.
      // An `after` hook may be observed before any `before` hook. In that case
      // `startedOrdinal` was seeded from the after ordinal; a later `before`
      // with a lower ordinal is still the canonical start (F-05 replay).
      const afterFirstWithoutBefore = !call.beforeSeen && call.afterSeen;
      const earlierStartAfterFirst = afterFirstWithoutBefore && payload.ordinal < call.startedOrdinal;
      const duplicateStart = (call.beforeSeen && call.startHookOrdinal !== payload.ordinal)
        || earlierStartAfterFirst;
      if (afterFirstWithoutBefore && !duplicateStart) {
        // First `before` establishes the canonical start even if an `after`
        // arrived earlier in delivery order.
        call.startedOrdinal = payload.ordinal;
        call.startHookOrdinal = payload.ordinal;
      }
      if (duplicateStart) {
        call = canonicalForDuplicate(call, duplicateStartFromHook(payload));
      }
      const identityChanged = call.beforeSeen
        && (payload.toolName !== null ? call.toolName !== payload.toolName : false);
      if (identityChanged) note(call, "tool_name_change", true);
      if (call.beforeSeen && payload.namespaceRaw !== undefined && call.namespaceRaw !== payload.namespaceRaw) {
        note(call, "namespace_change", true);
      }
      if (call.beforeSeen && !duplicateStart && !identityChanged
        && !(payload.namespaceRaw !== undefined && call.namespaceRaw !== payload.namespaceRaw)) {
        return out; // duplicate before observation: no state or count change
      }
      call.beforeSeen = true;
      // Duplicate merges already set the minimum; a later, higher start must
      // never raise the canonical hook ordinal.
      call.startHookOrdinal = Math.min(call.startHookOrdinal ?? payload.ordinal, payload.ordinal);
      addEvidence(call, "hook.before");
      // F-05: canonicalForDuplicate() has already applied lowest-ordinal
      // identity (including codemode and weight). Re-applying the discarded
      // higher-ordinal payload would defeat that authority.
      if (!duplicateStart) applyHookFields(call, payload);
      if (call.finalized) note(call, "late_hook_before", false);
    } else {
      if (call.afterSeen) {
        // Duplicate after observation: no-op; a changed status is a conflict
        // only, with the first authoritative status kept.
        if (call.hookStatus !== payload.status) note(call, "hook_status_change", true);
        else return out;
        out.push(snapshotCall(call));
        return out;
      }
      call.afterSeen = true;
      call.hookStatus = payload.status!;
      addEvidence(call, `hook.after.${payload.status}`);
      call.endedOrdinal = payload.ordinal;
      setTerminalSource(call, payload.status === "error" ? "after.error" : "after.completed");
      if (call.durableTerminal !== undefined) {
        const durableSuccess = call.durableTerminal === "success";
        const hookSuccess = payload.status === "completed";
        if (durableSuccess !== hookSuccess) note(call, "hook_durable_disagree", true);
      }
      applyHookFields(call, payload);
      if (call.finalized) note(call, "late_hook_after", false);
    }

    recompute(call);
    checkAge(out);
    out.push(snapshotCall(call));
    return out;
  }

  function ingestToolEvent(
    eventType: string,
    data: Record<string, unknown>,
    eventID: string | undefined,
    durable: NormalizedEvent["durable"],
    created: number | undefined,
    out: ToolCallRecord[],
  ): void {
    const sessionID = safeId(data.sessionID);
    const assistantMessageID = safeId(data.assistantMessageID);
    const callID = safeId(data.callID);
    if (sessionID === undefined || assistantMessageID === undefined || callID === undefined) return;

    const fp = fingerprint(eventType, data, durable !== undefined);
    const slot = durable
      ? `${durable.aggregateID}\u0000${durable.seq}\u0000${eventType}`
      : `eph\u0000${eventID ?? fp}\u0000${fp}`;
    const decision = remember(slot, fp);
    if (decision !== "new") {
      const existing = state.calls.get(makeKey(sessionID, assistantMessageID, callID));
      if (decision === "conflict" && existing) {
        note(existing, `durable_conflict:${eventType}`, true);
        out.push(snapshotCall(existing));
      }
      return; // duplicate observation: no-op
    }

    const key = makeKey(sessionID, assistantMessageID, callID);
    let call = state.calls.get(key);
    const isNew = call === undefined;
    if (!call) {
      call = makeCall(sessionID, assistantMessageID, callID,
        eventType === "session.tool.input.started" ? (safeName(data) ?? null) : null,
        false, state.ordinal, created, out);
    } else {
      touch(call, created);
    }

    // A second input.started under one native triple is a duplicate-callID
    // collision, not another observation of the same call.
    if (eventType === "session.tool.input.started" && call.inputStartedSeen) {
      call = canonicalForDuplicate(call, duplicateStartFromDurable(data, state.ordinal, created));
    }

    // Per-call durable seq authority: only this call's own highest seq can mark
    // an observation stale. A higher seq from a different call in the same
    // aggregate must never suppress this call's late terminal (MT-07).
    const lowerThanCall = durable !== undefined && !isNew
      && call.maxSeq !== undefined && durable.seq < call.maxSeq;
    if (lowerThanCall) {
      note(call, `out_of_order:${eventType}:${durable?.seq ?? "none"}`, false);
      const terminal = durableTerminalSource(eventType);
      // A stale but unseen terminal still emits a correction and is allowed to
      // upgrade this call's own terminal to a higher-precedence one.
      const upgrades = terminal !== undefined && TERMINAL_RANK[terminal] > currentTerminalRank(call);
      if (!upgrades) {
        out.push(snapshotCall(call));
        return;
      }
    }

    if (durable) {
      if (isNew || call.maxSeq === undefined || durable.seq > call.maxSeq) {
        call.maxSeq = durable.seq;
        call.durable = { aggregateID: durable.aggregateID, seq: durable.seq, version: durable.version };
      }
    }

    switch (eventType) {
      case "session.tool.input.started": {
        call.inputStartedSeen = true;
        addEvidence(call, "durable.input_started");
        applyDurableName(call, data);
        break;
      }
      case "session.tool.called": {
        // `executed:false` is observed on successful calls too; this is a
        // neutral projection fact, not a failure signal.
        addEvidence(call, data.executed === false ? "durable.called.executed_false" : "durable.called");
        applyDurableName(call, data);
        call.durableCalled = true;
        break;
      }
      case "session.tool.success": {
        if (call.durableTerminal !== undefined && call.durableTerminal !== "success") {
          note(call, "durable_terminal_supersede", false);
        }
        addEvidence(call, "durable.success");
        call.durableTerminal = "success";
        call.endedOrdinal = state.ordinal;
        setTerminalSource(call, "durable.success");
        if (call.hookStatus === "error") note(call, "hook_durable_disagree", true);
        break;
      }
      case "session.tool.failed": {
        if (call.durableTerminal !== undefined && call.durableTerminal !== "failed") {
          note(call, "durable_terminal_supersede", false);
        }
        addEvidence(call, "durable.failed");
        call.durableTerminal = "failed";
        call.endedOrdinal = state.ordinal;
        setTerminalSource(call, "durable.failed");
        if (call.hookStatus === "completed") note(call, "hook_durable_disagree", true);
        const errorType = safeErrorType(data);
        if (errorType !== undefined) addEvidence(call, `durable.failed.error_type:${errorType}`);
        break;
      }
      default:
        break;
    }
    if (call.finalized) note(call, `late_durable:${eventType}`, false);
    recompute(call);
    out.push(snapshotCall(call));
  }

  function ingestRetry(
    data: Record<string, unknown>,
    eventID: string | undefined,
    durable: NormalizedEvent["durable"],
    out: ToolCallRecord[],
  ): void {
    const sessionID = safeId(data.sessionID);
    const assistantMessageID = safeId(data.assistantMessageID);
    if (sessionID === undefined || assistantMessageID === undefined) return;
    const fp = fingerprint("session.retry.scheduled", data, durable !== undefined);
    const slot = durable
      ? `${durable.aggregateID}\u0000${durable.seq}\u0000retry`
      : `eph\u0000retry\u0000${eventID ?? fp}\u0000${fp}`;
    if (remember(slot, fp) !== "new") return; // duplicate retry: no-op

    const stepKey = makeKey(sessionID, assistantMessageID, "");
    const previousSeq = state.retrySeq.get(stepKey);
    const lower = durable !== undefined && previousSeq !== undefined && durable.seq < previousSeq;
    if (durable && !lower && (previousSeq === undefined || durable.seq > previousSeq)) {
      rememberSeq(state.retrySeq, state.retryOrder, stepKey, durable.seq);
    }
    const attempt = safeNonNegativeInteger(data.attempt);
    for (const call of state.calls.values()) {
      if (call.sessionID !== sessionID || call.assistantMessageID !== assistantMessageID) continue;
      addEvidence(call, "retry.scheduled");
      if (lower) {
        note(call, "out_of_order:retry", false);
      } else if (attempt !== undefined && (call.attempt === undefined || attempt > call.attempt)) {
        // Attempt metadata only: no new call, no token or lifecycle change.
        call.attempt = attempt;
      }
      out.push(snapshotCall(call));
    }
  }

  function ingestInterruption(
    data: Record<string, unknown>,
    sessionIDFromEnvelope: string | undefined,
    eventID: string | undefined,
    durable: NormalizedEvent["durable"],
    out: ToolCallRecord[],
  ): void {
    const sessionID = safeId(data.sessionID) ?? safeId(sessionIDFromEnvelope);
    if (sessionID === undefined) return;
    const fp = fingerprint("session.execution.interrupted", data, durable !== undefined);
    const slot = durable
      ? `${durable.aggregateID}\u0000${durable.seq}\u0000interrupted`
      : `eph\u0000interrupted\u0000${eventID ?? fp}\u0000${fp}`;
    if (remember(slot, fp) !== "new") return;
    const reason = safeText(data.reason);
    for (const call of state.calls.values()) {
      if (call.sessionID !== sessionID) continue;
      addEvidence(call, reason !== undefined ? `execution.interrupted:${reason}` : "execution.interrupted");
      if (isOpen(call.lifecycle)) {
        call.interrupted = true;
        recompute(call);
      }
      out.push(snapshotCall(call));
    }
  }

  function ingestEvent(event: NormalizedEvent): ToolCallRecord[] {
    if (!isRecord(event)) return [];
    const eventType = safeText(event.eventType);
    if (eventType === undefined) return [];
    const data = isRecord(event.data) ? event.data : {};
    const created = finite(event.created);
    const eventID = safeId(event.eventID);
    const durable = event.durable;

    state.ordinal += 1;
    const eventSessionID = safeId(data.sessionID) ?? safeId(event.sessionID);
    if (created !== undefined && eventSessionID !== undefined) {
      advanceSessionReference(eventSessionID, created);
    }

    const out: ToolCallRecord[] = [];
    switch (eventType) {
      case "session.tool.input.started":
      case "session.tool.called":
      case "session.tool.success":
      case "session.tool.failed":
        ingestToolEvent(eventType, data, eventID, durable, created, out);
        break;
      case "session.retry.scheduled":
        ingestRetry(data, eventID, durable, out);
        break;
      case "session.execution.interrupted":
        ingestInterruption(data, safeId(event.sessionID), eventID, durable, out);
        break;
      default:
        // step/usage/idle/compaction and collector.* signals are out of scope:
        // uncertainty inputs only, never a source of tool identity or usage.
        return out;
    }
    checkAge(out);
    return out;
  }

  function finalize(): ToolCallRecord[] {
    const out: ToolCallRecord[] = [];
    for (const call of state.calls.values()) {
      if (call.finalized || isTerminal(call.lifecycle)) continue;
      call.finalized = true;
      addEvidence(call, "finalize");
      recompute(call);
      out.push(snapshotCall(call));
    }
    return out;
  }

  function listCalls(): ToolCallRecord[] {
    return [...state.calls.values()].map(snapshotCall);
  }

  function snapshot(): ToolCorrelatorSnapshot {
    let completed = 0;
    let failed = 0;
    let beforeOnly = 0;
    for (const call of state.calls.values()) {
      if (call.lifecycle === "COMPLETED_LIFECYCLE") completed += 1;
      if (call.lifecycle === "FAILED_LIFECYCLE" || call.lifecycle === "UNKNOWN_TOOL_FAILED") failed += 1;
      if (call.lifecycle === "BEFORE_ONLY") beforeOnly += 1;
    }
    return {
      calls: state.calls.size,
      completed,
      failed,
      beforeOnly,
      corrections: state.counters.corrections,
      conflicts: state.counters.conflicts,
      expired: state.counters.expired,
      evicted: state.counters.evicted,
    };
  }

  return { ingestHook, ingestEvent, finalize, listCalls, snapshot };
}
