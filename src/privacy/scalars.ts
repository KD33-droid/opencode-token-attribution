/**
 * Collection-boundary scalar filter.
 *
 * Only identifier/enum-like strings, finite numbers and booleans survive.
 * This is deliberately a duplicate of the observer's redactValue for Phase 3A;
 * reconciliation of the two implementations is deferred to Phase 3B.
 */
export type SafeScalar = string | number | boolean | null | undefined;

export const SAFE_SCALAR: RegExp = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}$/;

export function safeScalar(value: unknown): SafeScalar {
  try {
    if (typeof value === "string") return SAFE_SCALAR.test(value) ? value : null;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "boolean") return value;
    return null;
  } catch {
    return null;
  }
}
