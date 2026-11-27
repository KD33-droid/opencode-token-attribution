/**
 * Phase 3B prompt-correlator public contract.
 *
 * Identity only: no token numbers, no prompt text, no tool payloads, no
 * metadata. All keys are derived from the native (sessionID, messageID) and
 * (sessionID, assistantMessageID) pairs; no promptID/turnID/stepID exists.
 */
import type { NormalizedEvent } from "../collect/types.ts";

export type Delivery = "steer" | "queue";

export interface PromptAdmission {
  sessionID: string;
  messageID: string;
  delivery: Delivery;
  /**
   * Optional projection timestamp used for the age cap. When absent the
   * admission has no age basis; wall-clock time is never consulted.
   */
  created?: number;
}

export type CorrelationInput =
  | { source: "prompt"; admission: PromptAdmission }
  | { source: "event"; event: NormalizedEvent };

export type Confidence = "high" | "medium" | "low";

export type PromptStatus =
  | "ADMITTED"
  | "ACTIVE"
  | "QUEUED"
  | "DELIVERED"
  | "COMPLETED"
  | "FAILED"
  | "INTERRUPTED"
  | "CANCELLED"
  | "AMBIGUOUS"
  | "EXPIRED";

export type BindingStatus = "bound" | "ambiguous" | "promptless" | "unbound" | "conflicted";

/**
 * `at` is the input's created value when one is available, otherwise the
 * per-session input ordinal. It is never Date.now().
 *
 * Confidence convention used by the correlator:
 * - bound / confirmed completion / literal inbox match -> high
 * - queue-head promotion / promptless / unconfirmed idle completion -> medium
 * - ambiguous / degraded / corrections / expiries -> low
 */
export type CorrelationRecord = {
  kind: "prompt" | "binding" | "correction" | "expiry" | "error";
  sessionID: string;
  promptKey?: string | null;
  stepKey?: string;
  status: PromptStatus | BindingStatus | string;
  confidence: Confidence;
  basis: string;
  candidates?: string[];
  candidatesTruncated?: boolean;
  at: number;
};

/**
 * `sessions` / `prompts` / `bindings` / `queued` are current live counts.
 * `degraded` is the number of sessions currently carrying a degraded overlay.
 * `expired` and `corrections` are cumulative emitted-record counters.
 */
export interface CorrelationSummarySession {
  sessionID: string;
  degraded: boolean;
  conflictSignals: number;
  outOfOrderSignals: number;
  expiredWithStep: number;
  cancelledWithStep: number;
  correctionsWithStep: number;
  affectedStepKeys: string[];
  truncated: boolean;
  saturated: boolean;
}

export type CorrelationExpiryBasis =
  | "session_cap_eviction"
  | "age_cap"
  | "prompt_cap_eviction"
  | "queue_cap_eviction"
  | "binding_cap_eviction"
  | "stop_flush";

/**
 * Phase 4C additive bounded summary. All counters saturate; all arrays are
 * sorted and capped. No raw event data or timestamp is present.
 */
export interface CorrelationSummary {
  sessions: CorrelationSummarySession[];
  gapSignals: number;
  expiryBasisCounts: Partial<Record<CorrelationExpiryBasis, number>>;
  sessionsTruncated: boolean;
}

export interface CorrelationSnapshot {
  sessions: number;
  prompts: number;
  bindings: number;
  queued: number;
  degraded: number;
  expired: number;
  corrections: number;
  /** Phase 4C additive summary; optional for compatibility. */
  correlation?: CorrelationSummary;
}

export interface CorrelatorOptions {
  maxSessions?: number;
  maxPromptsPerSession?: number;
  maxQueuePerSession?: number;
  maxCandidates?: number;
  maxBindingsPerSession?: number;
  /** Default 3600000; computed from event.created / admission.created only. */
  maxAgeMs?: number;
}

export interface Correlator {
  /** Ingest one canonical prompt admission or one normalized collector event. */
  ingest(input: CorrelationInput): CorrelationRecord[];
  /** Flush all open prompts as EXPIRED. Idempotent. */
  stop(): CorrelationRecord[];
  snapshot(): CorrelationSnapshot;
}
