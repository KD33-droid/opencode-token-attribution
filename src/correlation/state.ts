/**
 * Internal, bounded state for the Phase 3B correlator.
 *
 * Everything stored here is an ID, an enum, a derived ordinal or a finite
 * number. No prompt text, metadata, tool payload, error body or token value
 * is ever retained.
 */
import type {
  BindingStatus,
  Confidence,
  CorrelationExpiryBasis,
  CorrelationRecord,
  CorrelationSummary,
  CorrelationSummarySession,
  CorrelatorOptions,
  Delivery,
  PromptStatus,
} from "./types.ts";

export type SessionFsm = "UNINITIALIZED" | "IDLE" | "ACTIVE" | "DRAINING";

export interface StoredPrompt {
  key: string;
  sessionID: string;
  messageID: string;
  delivery: Delivery;
  status: PromptStatus;
  /** Per-session input ordinal at admission (or at promotion from queue). */
  admissionOrdinal: number;
  created?: number;
  /** Turn this prompt currently belongs to; 0 means no turn has been opened. */
  turn: number;
  degraded: boolean;
  /** Step keys associated with this prompt (low-confidence ones included). */
  stepKeys: string[];
}

export interface StoredBinding {
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  promptKey: string | null;
  status: BindingStatus;
  confidence: Confidence;
  basis: string;
  candidates: string[];
  ordinal: number;
  turn: number;
}

export interface StoredSession {
  sessionID: string;
  fsm: SessionFsm;
  turn: number;
  turnOpen: boolean;
  /** Per-session input ordinal; the only causal ordering used by bindings. */
  ordinal: number;
  lastCreated?: number;
  /** Global sequence used only for LRU eviction, never for correlation. */
  lastTouch: number;
  degraded: boolean;
  /** Lineage references only: never used as prompt keys. */
  parentID?: string;
  boundaryMessageID?: string;
  prompts: Map<string, StoredPrompt>;
  promptOrder: string[];
  queue: string[];
  bindings: Map<string, StoredBinding>;
  bindingOrder: string[];
  /** Late steps after a closed turn; remembered so duplicates stay no-ops. */
  lateSteps: Set<string>;
  /** inboxID -> delivery from enqueued/delivery.changed (literal IDs only). */
  inboxDelivery: Map<string, Delivery>;
}

export interface CorrelatorConfig {
  maxSessions: number;
  maxPromptsPerSession: number;
  maxQueuePerSession: number;
  maxCandidates: number;
  maxBindingsPerSession: number;
  maxAgeMs: number;
}

export interface CorrelatorState {
  sessions: Map<string, StoredSession>;
  config: CorrelatorConfig;
  globalTouch: number;
  stopped: boolean;
  expired: number;
  corrections: number;
  /** Phase 4C bounded, content-free summary; factory-local, never a singleton. */
  summary: CorrelationSummaryState;
}

function clampInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

export function resolveOptions(options: CorrelatorOptions = {}): CorrelatorConfig {
  return {
    maxSessions: clampInt(options.maxSessions, 256),
    maxPromptsPerSession: clampInt(options.maxPromptsPerSession, 256),
    maxQueuePerSession: clampInt(options.maxQueuePerSession, 64),
    maxCandidates: clampInt(options.maxCandidates, 32),
    maxBindingsPerSession: clampInt(options.maxBindingsPerSession, 1024),
    maxAgeMs:
      typeof options.maxAgeMs === "number" && Number.isFinite(options.maxAgeMs) && options.maxAgeMs >= 0
        ? options.maxAgeMs
        : 3_600_000,
  };
}

export function createState(config: CorrelatorConfig): CorrelatorState {
  return {
    sessions: new Map(),
    config,
    globalTouch: 0,
    stopped: false,
    expired: 0,
    corrections: 0,
    summary: createSummaryState(),
  };
}

export function isOpenPrompt(status: PromptStatus): boolean {
  return status === "ADMITTED" || status === "ACTIVE" || status === "QUEUED"
    || status === "DELIVERED" || status === "AMBIGUOUS";
}

export interface RecordExtras {
  promptKey?: string | null;
  stepKey?: string;
  candidates?: string[];
  candidatesTruncated?: boolean;
}

export function makeRecord(
  sessionID: string,
  at: number,
  kind: CorrelationRecord["kind"],
  status: string,
  confidence: Confidence,
  basis: string,
  extras: RecordExtras = {},
): CorrelationRecord {
  return {
    kind,
    sessionID,
    ...(extras.promptKey !== undefined ? { promptKey: extras.promptKey } : {}),
    ...(extras.stepKey !== undefined ? { stepKey: extras.stepKey } : {}),
    status,
    confidence,
    basis,
    ...(extras.candidates !== undefined ? { candidates: extras.candidates } : {}),
    ...(extras.candidatesTruncated ? { candidatesTruncated: true } : {}),
    at,
  };
}

/**
 * Phase 4C: bounded correlation degradation summary state.
 *
 * Every value here is an ID, a closed basis key, a boolean or a saturating
 * integer. The state is allocated by `createState` per correlator factory;
 * no module-level mutable state is introduced.
 */
export const SUMMARY_COUNTER_CAP = 1024;

/** The six closed expiry basis keys, in contract order (§6). */
export const EXPIRY_BASIS_KEYS: readonly CorrelationExpiryBasis[] = [
  "session_cap_eviction",
  "age_cap",
  "prompt_cap_eviction",
  "queue_cap_eviction",
  "binding_cap_eviction",
  "stop_flush",
];

const EXPIRY_BASIS_SET: ReadonlySet<string> = new Set(EXPIRY_BASIS_KEYS);

export interface CorrelationSummaryState {
  sessions: Map<string, CorrelationSummarySession>;
  gapSignals: number;
  sessionsTruncated: boolean;
  expiryCounts: Partial<Record<CorrelationExpiryBasis, number>>;
}

export type SummarySignalField =
  | "conflictSignals"
  | "outOfOrderSignals"
  | "expiredWithStep"
  | "cancelledWithStep"
  | "correctionsWithStep";

export function createSummaryState(): CorrelationSummaryState {
  return { sessions: new Map(), gapSignals: 0, sessionsTruncated: false, expiryCounts: {} };
}

function makeSummarySession(sessionID: string): CorrelationSummarySession {
  return {
    sessionID,
    degraded: false,
    conflictSignals: 0,
    outOfOrderSignals: 0,
    expiredWithStep: 0,
    cancelledWithStep: 0,
    correctionsWithStep: 0,
    affectedStepKeys: [],
    truncated: false,
    saturated: false,
  };
}

/** Lazily creates a per-session entry; returns undefined when the cap is hit. */
export function ensureSummarySession(
  state: CorrelatorState,
  sessionID: string,
): CorrelationSummarySession | undefined {
  const existing = state.summary.sessions.get(sessionID);
  if (existing) return existing;
  if (state.summary.sessions.size >= state.config.maxSessions) {
    state.summary.sessionsTruncated = true;
    return undefined;
  }
  const entry = makeSummarySession(sessionID);
  state.summary.sessions.set(sessionID, entry);
  return entry;
}

/** Saturates at `SUMMARY_COUNTER_CAP`; `saturated` marks a dropped increment. */
export function bumpSummarySignal(session: CorrelationSummarySession, field: SummarySignalField): void {
  const current = session[field];
  if (current >= SUMMARY_COUNTER_CAP) {
    session[field] = SUMMARY_COUNTER_CAP;
    session.saturated = true;
    return;
  }
  session[field] = current + 1;
}

export function markSummaryDegraded(session: CorrelationSummarySession): void {
  session.degraded = true;
}

/** Sorted, deduplicated and capped at `cap`; `truncated` records overflow. */
export function addSummaryStepKeys(
  session: CorrelationSummarySession,
  stepKeys: readonly string[],
  cap: number,
): void {
  if (stepKeys.length === 0) return;
  const merged = new Set(session.affectedStepKeys);
  for (const key of stepKeys) merged.add(key);
  if (merged.size === session.affectedStepKeys.length) return;
  if (merged.size > cap) session.truncated = true;
  session.affectedStepKeys = [...merged].sort().slice(0, cap);
}

/** Diagnostic only: never feeds a finality reason. */
export function bumpGapSignals(state: CorrelatorState): void {
  if (state.summary.gapSignals < SUMMARY_COUNTER_CAP) state.summary.gapSignals += 1;
}

/** Counts all six closed expiry bases, even when no step was bound. */
export function recordExpiryBasis(state: CorrelatorState, basis: string): void {
  if (!EXPIRY_BASIS_SET.has(basis)) return;
  const key = basis as CorrelationExpiryBasis;
  const current = state.summary.expiryCounts[key] ?? 0;
  state.summary.expiryCounts[key] = current < SUMMARY_COUNTER_CAP ? current + 1 : SUMMARY_COUNTER_CAP;
}

/** Deterministic additive view: sorted sessions, sorted keys, fixed six bases. */
export function buildCorrelationSummary(state: CorrelatorState): CorrelationSummary {
  const sessions = [...state.summary.sessions.values()].sort((a, b) =>
    a.sessionID < b.sessionID ? -1 : a.sessionID > b.sessionID ? 1 : 0);
  const expiryBasisCounts = {} as Record<CorrelationExpiryBasis, number>;
  for (const key of EXPIRY_BASIS_KEYS) expiryBasisCounts[key] = state.summary.expiryCounts[key] ?? 0;
  return {
    sessions: sessions.map((entry) => ({ ...entry, affectedStepKeys: [...entry.affectedStepKeys].sort() })),
    gapSignals: state.summary.gapSignals,
    expiryBasisCounts,
    sessionsTruncated: state.summary.sessionsTruncated,
  };
}
