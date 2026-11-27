export { createCorrelator } from "./correlator.ts";
export { applyCorrelationConfidenceFloor, correlationFinalityReasons } from "./summary-finality.ts";
export type {
  CorrelationFinalityCode,
  CorrelationFinalityReason,
  CorrelatorCallLike,
} from "./summary-finality.ts";
export type {
  BindingStatus,
  Confidence,
  CorrelationInput,
  CorrelationExpiryBasis,
  CorrelationRecord,
  CorrelationSnapshot,
  CorrelationSummary,
  CorrelationSummarySession,
  Correlator,
  CorrelatorOptions,
  Delivery,
  PromptAdmission,
  PromptStatus,
} from "./types.ts";
