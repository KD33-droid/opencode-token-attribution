/**
 * Internal bounded state for the Phase 3C usage ledger.
 *
 * Only IDs, enums, derived ordinals, finite numbers and already-projected
 * token/cost values live here. The collector's structural allowlist is the
 * privacy boundary; this module never re-reads raw event data.
 */
import type { DurableRef } from "../collect/types.ts";
import type {
  Confidence,
  Label,
  LedgerOptions,
  ModelRef,
  SourceRef,
  StepBindingRef,
  Tokens,
  UsageValue,
} from "./types.ts";

export interface LedgerConfig {
  maxSessions: number;
  maxStepRecordsPerSession: number;
  maxAuxPerSession: number;
  maxAgeMs: number;
}

/** Highest bindingVersion handed out; further updates keep this value. */
export const MAX_BINDING_VERSION = 1_000_000;

/** Small FIFO cap for content-free conflict candidates per step (Phase 4B). */
export const MAX_CONFLICT_ARTIFACTS = 16;

/** Bounded deterministic visibility of unavailable steps (Phase 4C). */
export const MAX_UNAVAILABLE_STEPS_PER_SESSION = 16;
export const MAX_UNAVAILABLE_STEPS_TOTAL = 64;

/** Content-free evidence for one conflicting authoritative occurrence. */
export interface StepConflictArtifact {
  source: SourceRef;
  durable?: DurableRef;
  fingerprint: string;
  at: number;
  authority: "equal_seq" | "unknown_seq" | "cross_aggregate";
}

export interface StoredStep {
  key: string;
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  /** 1 = step.ended, 2 = finalized assistant message, 3 = step.failed, 0 = identity only. */
  rank: 0 | 1 | 2;
  classification: "primary";
  tokens: UsageValue<Tokens>;
  costUSD: UsageValue<number>;
  status: string;
  binding?: StepBindingRef;
  agent?: string;
  model?: ModelRef;
  finish?: string;
  timeCompleted?: number;
  retryAttempt?: number;
  durable?: DurableRef;
  supersededBy?: string;
  /** Compatibility mirror of the first-source-per-conflict representation. */
  conflicts: SourceRef[];
  /** Bounded, content-free authority candidates for an unresolved conflict. */
  conflictArtifacts: StepConflictArtifact[];
  /** Normalized fingerprint of a malformed authoritative occurrence (F-04). */
  unavailableFingerprint?: string;
  at: number;
  order: number;
}

export interface StoredAttempt {
  key: string;
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  tokens: UsageValue<Tokens>;
  costUSD: UsageValue<number>;
  status: "failed" | "unavailable" | "superseded" | "conflicted";
  finish?: string;
  errorType?: string;
  durable?: DurableRef;
  supersededBy?: string;
  at: number;
  order: number;
}

export interface StoredAux {
  key: string;
  sessionID: string;
  source: "compaction" | "generate" | "title";
  tokens: UsageValue<Tokens>;
  costUSD: UsageValue<number>;
  status: "completed" | "failed" | "unavailable";
  model?: ModelRef;
  durable?: DurableRef;
  at: number;
  order: number;
}

export interface StoredSnapshot {
  key: string;
  sessionID: string;
  tokens: UsageValue<Tokens>;
  costUSD: UsageValue<number>;
  at: number;
}

export interface StoredSession {
  sessionID: string;
  steps: Map<string, StoredStep>;
  stepOrder: string[];
  attempts: Map<string, StoredAttempt>;
  attemptOrder: string[];
  aux: Map<string, StoredAux>;
  auxOrder: string[];
  /** Keyed by raw stepKey "<sessionID>:<assistantMessageID>". */
  bindings: Map<string, StepBindingRef>;
  bindingOrder: string[];
  /** Last binding version issued per stepKey (bounded, audit only). */
  bindingVersions: Map<string, number>;
  snapshot?: StoredSnapshot;
  lastCreated: number;
  lastTouch: number;
}

export interface LedgerState {
  sessions: Map<string, StoredSession>;
  config: LedgerConfig;
  globalTouch: number;
  globalOrder: number;
  stopped: boolean;
  expired: number;
  capacityExpired: number;
  corrections: number;
  conflicts: number;
}

function clampInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

export function resolveOptions(options: LedgerOptions = {}): LedgerConfig {
  return {
    maxSessions: clampInt(options.maxSessions, 256),
    maxStepRecordsPerSession: clampInt(options.maxStepRecordsPerSession, 1024),
    maxAuxPerSession: clampInt(options.maxAuxPerSession, 256),
    maxAgeMs:
      typeof options.maxAgeMs === "number" && Number.isFinite(options.maxAgeMs) && options.maxAgeMs >= 0
        ? options.maxAgeMs
        : 3_600_000,
  };
}

export function createState(config: LedgerConfig): LedgerState {
  return {
    sessions: new Map(),
    config,
    globalTouch: 0,
    globalOrder: 0,
    stopped: false,
    expired: 0,
    capacityExpired: 0,
    corrections: 0,
    conflicts: 0,
  };
}

export function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function isTokens(value: unknown): value is Tokens {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.cache === null || typeof candidate.cache !== "object" || Array.isArray(candidate.cache)) return false;
  const cache = candidate.cache as Record<string, unknown>;
  return finite(candidate.input) !== undefined
    && finite(candidate.output) !== undefined
    && finite(candidate.reasoning) !== undefined
    && finite(cache.read) !== undefined
    && finite(cache.write) !== undefined;
}

export function copyTokens(value: Tokens): Tokens {
  return { input: value.input, output: value.output, reasoning: value.reasoning, cache: { read: value.cache.read, write: value.cache.write } };
}

export function eventSource(eventType: string): SourceRef {
  return { kind: "event", eventType };
}

export function assistantSource(assistantMessageID: string): SourceRef {
  return { kind: "assistant", assistantMessageID };
}

export function snapshotSource(): SourceRef {
  return { kind: "snapshot" };
}

export function derivedSource(): SourceRef {
  return { kind: "derived" };
}

export function measured<T>(value: T, source: SourceRef): UsageValue<T> {
  return { value, label: "measured", source };
}

export function unavailable<T>(source: SourceRef, reason: string): UsageValue<T> {
  return { value: null, label: "unavailable", source, reason };
}

/** Stable fingerprint used only to detect conflicting authoritative values. */
export function usageFingerprint(
  tokens: UsageValue<Tokens>,
  cost: UsageValue<number>,
): string {
  if (tokens.label !== "measured" || tokens.value === null || cost.label !== "measured" || cost.value === null) {
    return `unavailable:${tokens.reason ?? ""}:${cost.reason ?? ""}`;
  }
  const t = tokens.value;
  return `${t.input}|${t.output}|${t.reasoning}|${t.cache.read}|${t.cache.write}|${cost.value}`;
}

/**
 * Append a content-free conflict candidate, bounded by FIFO trimming.
 * Repeats of the same (fingerprint, durable, authority) are ignored so a
 * replayed conflicting event cannot fill the cap with identical artifacts.
 */
export function pushConflictArtifact(step: StoredStep, artifact: StepConflictArtifact): void {
  const identity = (value: StepConflictArtifact): string =>
    `${value.fingerprint}|${value.durable?.aggregateID ?? ""}:${value.durable?.seq ?? ""}|${value.authority}`;
  if (step.conflictArtifacts.some((existing) => identity(existing) === identity(artifact))) return;
  step.conflictArtifacts.push(artifact);
  if (step.conflictArtifacts.length > MAX_CONFLICT_ARTIFACTS) {
    step.conflictArtifacts.splice(0, step.conflictArtifacts.length - MAX_CONFLICT_ARTIFACTS);
  }
}

export function nextBindingVersion(session: StoredSession, stepKey: string): number {
  const current = session.bindingVersions.get(stepKey) ?? 0;
  const next = current >= MAX_BINDING_VERSION ? MAX_BINDING_VERSION : current + 1;
  session.bindingVersions.set(stepKey, next);
  return next;
}

export function stepKeyOf(sessionID: string, assistantMessageID: string): string {
  return `${sessionID}:${assistantMessageID}`;
}

export function fullStepKey(sessionID: string, assistantMessageID: string): string {
  return `step:${sessionID}:${assistantMessageID}`;
}

export function attemptKey(
  sessionID: string,
  assistantMessageID: string,
  durable: DurableRef | undefined,
  ordinal: number,
): string {
  const tail = durable
    ? `${durable.aggregateID}:${durable.seq}`
    : `derived:${ordinal}`;
  return `attempt:${sessionID}:${assistantMessageID}:${tail}`;
}

export function auxKey(
  sessionID: string,
  source: StoredAux["source"],
  durable: DurableRef | undefined,
  ordinal: number,
): string {
  const tail = durable
    ? `${durable.aggregateID}:${durable.seq}`
    : `derived:${ordinal}`;
  return `aux:${sessionID}:${source}:${tail}`;
}

/** Binding fields copied by value; confidence never upgrades token labels. */
export function makeBindingRef(
  stepKey: string,
  status: string,
  confidence: Confidence,
  basis: string,
  promptKey: string | null,
  candidates: readonly string[],
  candidatesTruncated: boolean | undefined,
  bindingVersion: number,
): StepBindingRef {
  return {
    stepKey,
    promptKey,
    status,
    confidence,
    basis,
    candidates: [...candidates],
    ...(candidatesTruncated === true ? { candidatesTruncated: true } : {}),
    bindingVersion,
  };
}

export function labelOf(value: UsageValue<unknown>): Label {
  return value.label;
}
