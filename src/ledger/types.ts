/**
 * Phase 3C public usage-ledger contract.
 *
 * Everything exposed here is an ID, an enum, a derived ordinal, a finite
 * number or a labelled token/cost value. No prompt text, tool payload, error
 * body, metadata, path or credential is ever represented.
 */
import type { NormalizedEvent } from "../collect/types.ts";
import type { CorrelationRecord } from "../correlation/types.ts";

export type Label = "measured" | "estimated" | "unavailable";
export type Confidence = "high" | "medium" | "low";

/** The five independently measured token buckets. Zero is a measured value. */
export interface Tokens {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
}

/**
 * Provenance of a UsageValue. Event sources name the allowlisted event type;
 * assistant sources name the assistant message; snapshot/derived sources are
 * opaque namespaces that must never be added to per-step usage.
 */
export interface SourceRef {
  kind: "event" | "assistant" | "snapshot" | "derived";
  eventType?: string;
  assistantMessageID?: string;
}

/** A number with exactly one classification and its provenance. */
export interface UsageValue<T> {
  value: T | null;
  label: Label;
  source: SourceRef;
  reason?: string;
}

/** Allowlisted model identity. Absent variant means no variant, never "". */
export interface ModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

/**
 * Strict, content-free projection of a finalized assistant message. Any extra
 * field (text/content/error/native/files/metadata/...) is rejected by
 * ingestAssistantMessage before state is mutated.
 */
export interface AssistantMessageProjection {
  sessionID: string;
  assistantMessageID: string;
  tokens: Tokens;
  costUSD: number;
  finish?: string;
  timeCompleted?: number;
  model?: ModelRef;
  retryAttempt?: number;
}

/**
 * Phase 3B binding attached by value, plus a bounded ledger-local version
 * used only for audit. Binding confidence is orthogonal to the token label.
 */
export interface StepBindingRef {
  stepKey: string;
  promptKey: string | null;
  status: string;
  confidence: Confidence;
  basis: string;
  candidates: string[];
  candidatesTruncated?: boolean;
  bindingVersion: number;
}

/**
 * Flattened ledger record emitted by every ingestion entry point.
 *
 * `status` holds the attached binding status when one exists (bound,
 * ambiguous, promptless, ...), otherwise a record status (finalized, failed,
 * unavailable, superseded, conflicted, snapshot, retry, ...). `basis` holds
 * the binding basis when bound, otherwise a source descriptor. Finality and
 * availability are always carried by `kind` and `label`.
 */
export type LedgerRecord = {
  kind: "step" | "failed_attempt" | "aux" | "snapshot" | "reconciliation" | "correction" | "expiry" | "error";
  sessionID: string;
  stepKey?: string;
  assistantMessageID?: string;
  promptKey?: string | null;
  status: string;
  label?: Label;
  tokens?: Tokens;
  costUSD?: number;
  confidence?: Confidence;
  basis?: string;
  reason?: string;
  at: number;
};

/** Diagnostic-only residual result. Never an accounting identity. */
export interface ReconciliationResult {
  sessionID: string;
  verdict: "indeterminate" | "consistent_diagnostic" | "negative_residual" | "missing_snapshot" | "invalid_inputs";
  /**
   * Cumulative snapshot tokens. Cost from the same snapshot is held
   * internally and used for the numeric residual; C itself is never an
   * addend.
   */
  C: UsageValue<Tokens>;
  /** Sum of authoritative primary cost (steps ranked 1 or 2). */
  P: UsageValue<number>;
  /** Sum of non-superseded failed-attempt cost. */
  F: UsageValue<number>;
  /** Sum of additive auxiliary cost (compaction/generate; title excluded). */
  A: UsageValue<number>;
  /** R = C.cost - (P + F + A). Always labelled unavailable. */
  residual: UsageValue<number>;
  reasons: string[];
  disjointness: { additiveSet: "enforced"; subsetOfC: "unproven" };
}

/** Read-only view of an authoritative measured step for flush-time allocation. */
export interface MeasuredStepView {
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  output: number;
  tokens: Tokens;
  costUSD: number | null;
  model?: ModelRef;
  binding?: StepBindingRef;
  /** Live snapshots may carry a prompt key without a full durable binding. */
  promptKey?: string | null;
  promptConfidence?: Confidence;
  promptBasis?: string;
  rank: 1 | 2;
  supersededBy?: string;
}

/**
 * A quarantined rank>=1 step whose authoritative usage is unresolved.
 * Structurally compatible with `UnavailableStepView` in `src/report/types.ts`.
 * Candidates carry only IDs, fingerprints and authority bases — no content.
 */
export interface ConflictedStepView {
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  rank: number;
  reason: string;
  conflictCount: number;
  candidates: Array<{
    seq?: number;
    aggregateID?: string;
    fingerprint: string;
    authority: string;
  }>;
}

/** Additive discriminant for the superset visibility view (Phase 4C). */
export type UnavailableStepBasis = "conflict" | "malformed_authoritative_usage";

/**
 * Superset of `ConflictedStepView`: every non-superseded rank>=1 step whose
 * authoritative usage cannot be allocated. Structurally compatible with the
 * shared `UnavailableStepView` in `src/report/types.ts`; no token or cost
 * magnitude is ever added, and malformed records carry no candidates.
 */
export interface UnavailableStepView extends ConflictedStepView {
  /** Absent means `conflict` for older producers. */
  basis?: UnavailableStepBasis;
  /** Content-free provenance; event ref for malformed, derived for conflict. */
  source?: SourceRef;
}

export interface LedgerSnapshot {
  sessions: number;
  stepRecords: number;
  auxRecords: number;
  snapshots: number;
  expired: number;
  corrections: number;
  conflicts: number;
  /** Additive: currently unresolved conflicted steps (F-03). */
  activeConflicts?: number;
  /** Additive: capacity evictions only; excludes age and stop_flush (F-06). */
  capacityExpired?: number;
}

export interface LedgerOptions {
  maxSessions?: number;
  maxStepRecordsPerSession?: number;
  maxAuxPerSession?: number;
  /** Age cap derived from event.created / snapshot.at only, never Date.now(). */
  maxAgeMs?: number;
}

export interface Ledger {
  ingestEvent(event: NormalizedEvent): LedgerRecord[];
  ingestBinding(binding: CorrelationRecord): void;
  ingestAssistantMessage(message: AssistantMessageProjection): LedgerRecord[];
  ingestSnapshot(sessionID: string, tokens: Tokens, costUSD: number, at: number): LedgerRecord[];
  reconcile(sessionID: string): ReconciliationResult;
  /** Authoritative finalized/partial measured steps. Never mutates state. */
  listMeasuredSteps(): MeasuredStepView[];
  /** Quarantined rank>=1 steps with unresolved authority; never allocated. */
  listConflictedSteps(): ConflictedStepView[];
  /**
   * Superset of the conflicted view: also exposes rank>=1 malformed usage.
   * Bounded to 16 records/session and 64 total, deterministic by identity.
   */
  listUnavailableSteps(): UnavailableStepView[];
  /** True number of unavailable steps before the visibility cap is applied. */
  unavailableStepTotal(): number;
  snapshot(): LedgerSnapshot;
  stop(): LedgerRecord[];
}

/** Re-exported for callers that already hold collector/correlator types. */
export type { NormalizedEvent, CorrelationRecord };
