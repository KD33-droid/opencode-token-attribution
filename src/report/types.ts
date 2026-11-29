/**
 * Phase 3D reporting data model boundary.
 *
 * This is a data model only: no UI, dashboard, visualization or exporter.
 * Every value is an ID, enum, derived ordinal, finite integer or reason code.
 *
 * Phase 4B: snapshot finality is computed by the pure builder in
 * `src/report/snapshot.ts` from explicit completeness signals. No timestamp,
 * wall-clock or `at` value is ever used as completeness evidence.
 */
import type { McpIdentity, McpRollup } from "../mcp/index.ts";
import type { ToolFootprint } from "../estimation/footprint.ts";
import type { AllocationResult, AllocationRow } from "../allocation/index.ts";
import type { SemanticOutcome, ToolLifecycle, ToolCorrelatorSnapshot } from "../tools/index.ts";
import type { CollectorStats } from "../collect/index.ts";
import type {
  LedgerSnapshot,
  MeasuredStepView,
  ReconciliationResult,
  SourceRef,
  Tokens,
} from "../ledger/index.ts";
import type { CorrelationSummary } from "../correlation/index.ts";

export interface ToolAttributionRecord {
  callID: string;
  sessionID: string;
  assistantMessageID: string;
  stepKey: string;
  promptKey: string | null;
  promptConfidence?: "high" | "medium" | "low";
  promptBasis?: string;
  toolName: string | null;
  lifecycle: ToolLifecycle;
  semanticOutcome: SemanticOutcome;
  identity: McpIdentity;
  /** Allocation is never measured. */
  allocation: {
    classification: "estimated" | "unavailable";
    row: AllocationRow | null;
    reason?: string;
  };
  corrections: number;
  reason?: string;
  /** Additive closed evidence codes; required to identify finalize-flush loss. */
  evidence?: string[];
  /** True only for an explicit bounded-capacity eviction (Phase 4B). */
  evicted?: boolean;
  /** Supplementary estimated argument/result footprint; never billed usage. */
  footprint?: ToolFootprint;
}

export interface StepAttributionRecord {
  stepKey: string;
  sessionID: string;
  assistantMessageID: string;
  /** Canonical user-prompt identity when verified; absent means unavailable. */
  promptKey?: string | null;
  /** Binding confidence attached by the correlator, when the snapshot carries it. */
  promptConfidence?: "high" | "medium" | "low";
  /** Closed binding-basis code attached by the correlator, when available. */
  promptBasis?: string;
  /** Measured source bucket; never overwritten by allocation. */
  measuredOutput: number;
  allocation: AllocationResult;
  toolCalls: ToolAttributionRecord[];
  conservation: {
    allocated: number;
    unallocated: number;
    equalsOutput: boolean;
    status: AllocationResult["status"];
  };
  /**
   * Supplementary native usage, preserved verbatim from the ledger's measured
   * step view. Additive and optional: absent means the runtime did not provide
   * a complete, validated bucket set. It is never an input to output allocation.
   */
  nativeUsage?: Tokens;
  /** Native runtime-reported cost for this step; never estimated or derived. */
  nativeCostUSD?: number;
}

/** A rank>=1 authoritative step that cannot enter measured allocation. */
export type UnavailableStepBasis = "conflict" | "malformed_authoritative_usage";

export interface UnavailableStepView {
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
  /** Additive discriminant; absent means `conflict` for older producers. */
  basis?: UnavailableStepBasis;
  /** Additive provenance; IDs/closed codes only. */
  source?: SourceRef;
}

/** Content-free bounded-state loss record. IDs + closed basis only. */
export interface EvictionRecord {
  sessionID?: string;
  assistantMessageID?: string;
  callID?: string;
  stepKey?: string;
  basis: string;
}

/** Closed, content-free reason codes for snapshot finality. */
export type FinalityReasonCode =
  | "collection_error"
  | "stream_abort"
  | "consumer_error"
  | "ephemeral_eviction_overlap"
  | "tool_call_capacity_eviction"
  | "tool_call_age_expiry"
  | "ledger_step_eviction_overlap"
  | "dropped_event"
  | "step_conflict"
  | "call_conflict"
  | "higher_seq_supersede_unresolved"
  | "allocation_incomplete"
  | "allocation_unavailable"
  | "assistant_fallback_unavailable"
  | "cleanup_incomplete"
  | "rollup_classification_conflict"
  | "zero_steps_no_terminal_evidence"
  | "legitimate_empty_session"
  /** Phase 4C additive codes (frozen in docs/phase-4c-contract.md §11). */
  | "authoritative_usage_unavailable"
  | "correlation_degraded";

export interface FinalityReason {
  code: FinalityReasonCode;
  sessions: string[];
  /** Closed detail code only; never raw content. */
  detail?: string;
}

export interface CollectionDiagnostics {
  errors: number;
  errorKinds: string[];
  abort: boolean;
  consumerTermination: "natural" | "cleanup_stop" | "unexpected_abort" | "error";
  /** Additive: true when `done` was never observed. Never an event count. */
  partialConsumption?: boolean;
}

export interface EvictionDiagnostics {
  collectorEphemeral: number;
  toolCalls: number;
  ledgerSteps: number;
  overlappingAttribution: boolean;
  /** Additive: sticky FIFO trim flag from the eviction record store (F-06). */
  recordsTruncated?: boolean;
}

export interface DroppedDiagnostics {
  unknownEvents: number;
  malformedEvents: number;
  droppedCalls: number;
  droppedSteps: number;
}

export interface ReconciliationDiagnostics {
  verdicts: Record<ReconciliationResult["verdict"], number>;
  negativeResidualSessions: string[];
  indeterminateSessions: string[];
}

export interface CleanupDiagnostics {
  completed: boolean;
  failedStages: string[];
}

export interface AssistantFallbackDiagnostics {
  attempted: boolean;
  availableSessions: string[];
  unavailableSessions: string[];
  /** Additive: an attribution-relevant session could not be recorded. */
  truncated?: boolean;
}

export interface SnapshotDiagnostics {
  collection: CollectionDiagnostics;
  evictions: EvictionDiagnostics;
  dropped: DroppedDiagnostics;
  reconciliation: ReconciliationDiagnostics;
  cleanup: CleanupDiagnostics;
  assistantFallback: AssistantFallbackDiagnostics;
  /** Phase 4C additive diagnostics; optional for v2 forward compatibility. */
  correlation?: CorrelationSummary;
  unavailableSteps?: { total: number; emitted: number; truncated: boolean };
}

export type SnapshotStatus = "final" | "incomplete" | "unavailable";

export interface ToolAttributionSnapshot {
  schemaVersion: 2;
  targetVersion: "2.4.1";
  status: SnapshotStatus;
  finalityReasons: FinalityReason[];
  diagnostics: SnapshotDiagnostics;
  measuredSteps: StepAttributionRecord[];
  /** Measured steps quarantined by conflict; explicit, never allocated. */
  unavailableSteps: UnavailableStepView[];
  unattributedOutput: number;
  mcpRollups: McpRollup[];
  /** One cumulative definition: tool correlator cumulative corrections only. */
  correctionCount: number;
  /** Ledger conflict events + tool correlator conflicts. */
  conflictCount: number;
  /** Ledger expiries + tool age expiries. */
  expiryCount: number;
  /** Explicit bounded-capacity evictions (never silently dropped). */
  evictionCount: number;
  limitations: string[];
}

/** Pure input to `buildAttributionSnapshot`. No OpenCode types cross here. */
export interface SnapshotInput {
  steps: MeasuredStepView[];
  calls: ToolAttributionRecord[];
  allocationResults: AllocationResult[];
  registry: { toolList: readonly unknown[]; mcpList: unknown };
  collectorStats: CollectorStats;
  toolSnapshot: ToolCorrelatorSnapshot;
  ledgerSnapshot: LedgerSnapshot;
  reconciliation: ReconciliationResult[];
  unavailableSteps: UnavailableStepView[];
  /** Additive: true total before per-session/global caps. */
  unavailableStepTotal?: number;
  diagnostics: SnapshotDiagnostics;
  /** Session IDs with an observed allowlisted terminal event. */
  terminalEvidenceSessions: string[];
  /** Content-free bounded loss records with IDs only. */
  evictionRecords: EvictionRecord[];
}
