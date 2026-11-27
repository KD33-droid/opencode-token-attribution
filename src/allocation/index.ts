/** Phase 3D-C allocation engine public surface. */
export type {
  WeightMeasurement,
  AllocationCall,
  AllocationInput,
  AllocationRow,
  AllocationResult,
  LedgerStepInput,
} from "./types.ts";

export {
  WIDTH,
  MAX_NAME_BYTES,
  MAX_ARG_BYTES,
  MAX_DEPTH,
  measureWeight,
} from "./serializer.ts";

export { allocateStepOutput, allocateLedgerSteps } from "./engine.ts";
