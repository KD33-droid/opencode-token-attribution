/**
 * Phase 4C F4C-01 — bounded, content-free eviction-loss channel.
 *
 * This module is deliberately pure: no OpenCode types, no wall clock, no
 * event ordering and no raw content cross this boundary. Records carry only
 * safe-scalar IDs plus a closed structural `basis`; the finality helper emits
 * only closed `FinalityReasonCode`s and sorted safe-scalar sessions.
 *
 * The store formalizes the producer channel described in
 * docs/phase-4c-contract.md §3.2/§3.7/§9; `evictionFinalityReasons()`
 * implements §3.3–§3.6 as a standalone helper that the snapshot builder may
 * compose with its other hard signals. Evicted/expired calls are NEVER
 * restored to `listCalls()` or `SnapshotInput.calls` by this module.
 */
import { safeScalar } from "../privacy/scalars.ts";
import type { EvictionRecord, FinalityReasonCode } from "../report/index.ts";

/** Closed allowlist from contract §3.2. Unknown values are fail-closed, not dropped. */
export const EVICTION_BASES = [
  "tool:capacity",
  "tool:age",
  "collector:ephemeral",
  "ledger:session_cap_eviction",
  "ledger:step_cap_eviction",
  "ledger:attempt_cap_eviction",
  "ledger:aux_cap_eviction",
  "ledger:age_cap",
  "ledger:stop_flush",
  // Legacy alias emitted by older ledger expiry records; kept so Phase 4B
  // regressions that use `ledger:age_expiry` keep their closed classification.
  "ledger:age_expiry",
] as const;

export type EvictionBasis = (typeof EVICTION_BASES)[number];

const ALLOWED_BASES: ReadonlySet<string> = new Set<string>(EVICTION_BASES);
const PER_SESSION_CAP = 64;
const GLOBAL_CAP = 4096;
/** Safe-scalar marker for an unsafe/unknown basis; maps to the fail-closed code. */
const UNKNOWN_BASIS = "unknown:basis";

/** Deterministic byte comparison; never compares timestamps or content. */
function cmp(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** IDs are safe scalars only; anything else (paths, text, nulls) vanishes. */
function safeId(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : undefined;
}

/** Unknown-but-safe basis is preserved; unsafe basis becomes a safe marker. */
function safeBasis(value: unknown): string {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : UNKNOWN_BASIS;
}

/** Canonicalize to a fresh object with fixed key order; never retain the input object. */
export function normalizeEvictionRecord(input: EvictionRecord): EvictionRecord {
  const source = (input ?? {}) as Partial<EvictionRecord>;
  const sessionID = safeId(source.sessionID);
  const assistantMessageID = safeId(source.assistantMessageID);
  const callID = safeId(source.callID);
  const stepKey = safeId(source.stepKey);
  const basis = safeBasis(source.basis);
  return {
    ...(sessionID === undefined ? {} : { sessionID }),
    ...(assistantMessageID === undefined ? {} : { assistantMessageID }),
    ...(callID === undefined ? {} : { callID }),
    ...(stepKey === undefined ? {} : { stepKey }),
    basis,
  };
}

/** NUL is excluded by SAFE_SCALAR, so this key is collision-free. */
export function evictionDedupeKey(record: EvictionRecord): string {
  return `${record.basis}\u0000${record.sessionID ?? ""}\u0000${record.assistantMessageID ?? ""}\u0000${record.callID ?? ""}\u0000${record.stepKey ?? ""}`;
}

export interface EvictionRecordStore {
  /** Normalize, dedupe and append; duplicates and over-cap trims are no-ops on state. */
  add(record: EvictionRecord): void;
  /** Insertion-ordered (FIFO) view of retained records. */
  records(): readonly EvictionRecord[];
  /** Sticky: true once any per-session or global FIFO trim occurred. */
  truncated(): boolean;
}

/**
 * Bounded producer-side accumulator. Per-session cap 64, global cap 4096,
 * deterministic FIFO trim. Dedupe keys are removed when their record is
 * trimmed, so the key set is bounded by the global cap too; counters in the
 * tool/ledger engines remain authoritative after any trim (contract §3.5).
 * No module-level mutable state is introduced.
 */
export function createEvictionRecordStore(): EvictionRecordStore {
  const records: EvictionRecord[] = [];
  const keys = new Set<string>();
  const perSession = new Map<string, number>();
  let truncated = false;

  function drop(index: number): void {
    const [removed] = records.splice(index, 1);
    if (removed === undefined) return;
    keys.delete(evictionDedupeKey(removed));
    const group = removed.sessionID ?? "";
    const left = (perSession.get(group) ?? 1) - 1;
    if (left <= 0) perSession.delete(group);
    else perSession.set(group, left);
  }

  return {
    add(record: EvictionRecord): void {
      const normalized = normalizeEvictionRecord(record);
      const key = evictionDedupeKey(normalized);
      if (keys.has(key)) return;
      const group = normalized.sessionID ?? "";
      records.push(normalized);
      keys.add(key);
      perSession.set(group, (perSession.get(group) ?? 0) + 1);

      // Per-session FIFO: drop the oldest record of THIS session first.
      while ((perSession.get(group) ?? 0) > PER_SESSION_CAP) {
        const index = records.findIndex((item) => (item.sessionID ?? "") === group);
        if (index < 0) break;
        drop(index);
        truncated = true;
      }
      // Global FIFO: then drop the oldest retained record overall.
      while (records.length > GLOBAL_CAP) {
        drop(0);
        truncated = true;
      }
    },
    records(): readonly EvictionRecord[] {
      return records;
    },
    truncated(): boolean {
      return truncated;
    },
  };
}

/**
 * Overlap sets for the `ledger:*` gate. `sessionIDs` must contain only sessions
 * with RETAINED step/call attribution; `seenSessionIDs` (fourth argument) is
 * the builder's broader `seenSessions()` view, which also includes sessions
 * known only through eviction records or unavailable steps.
 */
export interface EvictionAttribution {
  sessionIDs: ReadonlySet<string>;
  callIDs: ReadonlySet<string>;
  stepKeys: ReadonlySet<string>;
}

export interface EvictionFinalityReason {
  code: FinalityReasonCode;
  sessions: string[];
}

export interface EvictionFinalityResult {
  reasons: EvictionFinalityReason[];
  /** True when a hard record or a counter backstop fired. */
  overlapping: boolean;
}

/**
 * Exact `ledger:*` rule (contract §3.4, §3.6):
 *
 *  (a) HARD if `attribution` is supplied AND any record ID matches a retained
 *      ID: `callID ∈ callIDs` OR `stepKey ∈ stepKeys` OR `sessionID ∈ sessionIDs`.
 *  (b) HARD if the record's `sessionID` is present in `seenSessionIDs` but NOT
 *      in `attribution.sessionIDs`: the session was seen, yet has no retained
 *      step/call — an entire-session cap loss. Rule (b) is opt-in via the
 *      fourth argument so callers can supply the builder's `seenSessions()`;
 *      without it, only explicit overlap (a) fires.
 *
 * `ledger:stop_flush` is always benign (rank-0 flush carries no authoritative
 * output). All other `ledger:*` bases use this rule; `tool:*` and unknown bases
 * do NOT consult overlap at all and are always hard.
 */
function ledgerIsHard(
  session: string | undefined,
  callID: string | undefined,
  stepKey: string | undefined,
  attribution: EvictionAttribution | undefined,
  seen: ReadonlySet<string> | undefined,
): boolean {
  if (attribution !== undefined) {
    if (callID !== undefined && attribution.callIDs.has(callID)) return true;
    if (stepKey !== undefined && attribution.stepKeys.has(stepKey)) return true;
    if (session !== undefined && attribution.sessionIDs.has(session)) return true;
  }
  if (
    session !== undefined &&
    seen !== undefined &&
    seen.has(session) &&
    !(attribution !== undefined && attribution.sessionIDs.has(session))
  ) {
    return true;
  }
  return false;
}

/**
 * Pure finality classification of the eviction-loss channel. Does not mutate
 * `records`, does not read any snapshot beyond the two counters, and emits
 * deterministic, deduplicated, sorted reasons.
 */
export function evictionFinalityReasons(
  records: readonly EvictionRecord[],
  toolSnapshot: {
    evicted: number;
    expired: number;
    /** Ledger capacity evictions only; excludes age and stop_flush (F-06). */
    ledgerExpired?: number;
    /** Sticky FIFO trim flag from the eviction record store (F-06). */
    truncated?: boolean;
  },
  attribution?: EvictionAttribution,
  seenSessionIDs?: readonly string[],
): EvictionFinalityResult {
  const byCode = new Map<string, EvictionFinalityReason>();
  let overlapping = false;

  function emit(code: FinalityReasonCode, sessions: readonly (string | undefined)[]): void {
    const unique = [...new Set(sessions.filter((value): value is string => typeof value === "string" && value.length > 0))].sort(cmp);
    const key = `${code}\u0000${unique.join("\u0000")}`;
    if (!byCode.has(key)) byCode.set(key, { code, sessions: unique });
    overlapping = true;
  }

  const seen = seenSessionIDs === undefined
    ? undefined
    : new Set(seenSessionIDs.filter((value): value is string => typeof value === "string" && value.length > 0).map((value) => safeId(value)).filter((value): value is string => value !== undefined));

  for (const raw of records) {
    if (raw === null || typeof raw !== "object") continue;
    const basis = typeof raw.basis === "string" ? raw.basis : "";
    const session = safeId(raw.sessionID);
    const callID = safeId(raw.callID);
    const stepKey = safeId(raw.stepKey);

    // tool:* is a hard loss WITHOUT overlap; counter backstop is independent.
    if (basis === "tool:capacity") {
      emit("tool_call_capacity_eviction", [session]);
      continue;
    }
    if (basis === "tool:age") {
      emit("tool_call_age_expiry", [session]);
      continue;
    }
    // Rank-0 stop flush is benign regardless of attribution.
    if (basis === "ledger:stop_flush") continue;
    if (basis === "collector:ephemeral") {
      emit("ephemeral_eviction_overlap", [session]);
      continue;
    }
    if (ALLOWED_BASES.has(basis) && basis.startsWith("ledger:")) {
      if (ledgerIsHard(session, callID, stepKey, attribution, seen)) {
        emit("ledger_step_eviction_overlap", [session]);
      }
      continue;
    }
    // Unknown / unsafe / malformed basis: fail closed, never silently drop.
    emit("ephemeral_eviction_overlap", [session]);
  }

  // Counter backstop: trimmed/deduped detail can never hide a loss. Both may fire.
  const evicted = toolSnapshot?.evicted;
  const expired = toolSnapshot?.expired;
  if (typeof evicted === "number" && Number.isFinite(evicted) && evicted > 0) {
    emit("tool_call_capacity_eviction", []);
  }
  if (typeof expired === "number" && Number.isFinite(expired) && expired > 0) {
    emit("tool_call_age_expiry", []);
  }
  // Trimmed detail and ledger capacity evictions must also keep a hard
  // backstop; `ledger:stop_flush` is intentionally excluded upstream.
  if (toolSnapshot.truncated === true) {
    emit("ephemeral_eviction_overlap", []);
  }
  const ledgerExpired = toolSnapshot.ledgerExpired;
  if (typeof ledgerExpired === "number" && Number.isFinite(ledgerExpired) && ledgerExpired > 0) {
    emit("ledger_step_eviction_overlap", []);
  }

  const reasons = [...byCode.values()].sort(
    (left, right) => cmp(left.code, right.code) || cmp(left.sessions.join("\u0000"), right.sessions.join("\u0000")),
  );
  return { reasons, overlapping };
}
