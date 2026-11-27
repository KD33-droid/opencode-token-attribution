export { createToolCorrelator } from "./correlator.ts";
export { projectAfterHook, projectBeforeHook } from "./hook.ts";
export type {
  SemanticOutcome,
  ToolCallRecord,
  ToolConfidence,
  ToolCorrelator,
  ToolCorrelatorOptions,
  ToolCorrelatorSnapshot,
  ToolHookPayload,
  ToolLifecycle,
  ToolWeight,
} from "./types.ts";

// Phase 4C F4C-01: bounded, content-free eviction-loss channel.
export {
  EVICTION_BASES,
  createEvictionRecordStore,
  evictionDedupeKey,
  evictionFinalityReasons,
  normalizeEvictionRecord,
} from "./eviction-records.ts";
export type {
  EvictionAttribution,
  EvictionBasis,
  EvictionFinalityReason,
  EvictionFinalityResult,
  EvictionRecordStore,
} from "./eviction-records.ts";
