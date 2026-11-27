/**
 * Content-free structural byte proxy for tool arguments (plan §8–§9).
 *
 * The serializer traverses decoded objects structurally. It never reads a
 * property value through `get`, never invokes `toJSON`, getters, accessors or
 * any other user code, and never returns or retains content: the only output
 * is an integer byte count plus a closed reason enum.
 *
 * Budget accounting is post-order and incremental: each atom (leaf bytes,
 * key overhead, structural brackets and separators) is added to the shared
 * accumulator exactly once. The subtree byte total returned to a parent is
 * used only for that parent's own arithmetic and is never added again. This
 * is the corrected accounting required by Gate 1 (Agent B finding F1).
 */
import type { WeightMeasurement } from "./types.ts";

export const WIDTH = 16;
export const MAX_NAME_BYTES = 4096;
export const MAX_ARG_BYTES = 1 << 20;
export const MAX_DEPTH = 32;

const encoder = new TextEncoder();

function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

interface Budget {
  /** Sum of canonical atom bytes counted so far. */
  total: number;
}

/** Add one atom exactly once; refuse as soon as the 1 MiB cap is exceeded. */
function add(budget: Budget, amount: number): boolean {
  const next = budget.total + amount;
  if (!Number.isSafeInteger(next) || next > MAX_ARG_BYTES) return false;
  budget.total = next;
  return true;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Canonical byte count of one subtree, or `null` when invalid.
 * `ancestors` is an explicit cycle set — no reliance on stack overflow.
 */
function countBytes(
  value: unknown,
  budget: Budget,
  depth: number,
  ancestors: Set<object>,
): number | null {
  if (depth > MAX_DEPTH) return null;

  if (value === undefined) return 0;
  if (value === null) return 4;

  switch (typeof value) {
    case "string": {
      const bytes = utf8Length(JSON.stringify(value));
      return add(budget, bytes) ? bytes : null;
    }
    case "number": {
      const bytes = Number.isFinite(value) ? String(value).length : 4;
      return add(budget, bytes) ? bytes : null;
    }
    case "boolean": {
      const bytes = value ? 4 : 5;
      return add(budget, bytes) ? bytes : null;
    }
    case "bigint":
    case "symbol":
    case "function":
      return null;
    case "object":
      break;
    default:
      return null;
  }

  const object = value as object;
  if (ancestors.has(object)) return null;
  const array = Array.isArray(object);
  if (!array && !isPlainObject(object)) return null;

  ancestors.add(object);
  try {
    if (array) {
      const elements = object as unknown[];
      let bytes = 2; // []
      if (!add(budget, 2)) return null;
      for (let index = 0; index < elements.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(elements, String(index));
        if (!descriptor || !("value" in descriptor)) return null;
        const part = countBytes(descriptor.value, budget, depth + 1, ancestors);
        if (part === null) return null;
        const separator = index === 0 ? 0 : 1;
        if (separator !== 0 && !add(budget, separator)) return null;
        bytes += part + separator;
      }
      return bytes;
    }

    const record = object as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    let bytes = 2; // {}
    if (!add(budget, 2)) return null;
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (!descriptor || !("value" in descriptor)) return null;
      const keyBytes = utf8Length(JSON.stringify(key)) + 1; // "key":
      if (!add(budget, keyBytes)) return null;
      const part = countBytes(descriptor.value, budget, depth + 1, ancestors);
      if (part === null) return null;
      const separator = index === 0 ? 0 : 1;
      if (separator !== 0 && !add(budget, separator)) return null;
      bytes += keyBytes + part + separator;
    }
    return bytes;
  } finally {
    ancestors.delete(object);
  }
}

/**
 * Measure a raw tool name and its decoded input once. Returns only integers
 * and a closed reason enum; raw name/input content is never retained.
 */
export function measureWeight(name: unknown, input: unknown): WeightMeasurement {
  try {
    if (typeof name !== "string") return { bytes: 0, ok: false, reason: "name_invalid" };
    const nameBytes = Math.min(MAX_NAME_BYTES, utf8Length(name));
    const argBytes = countBytes(input, { total: 0 }, 0, new Set<object>());
    if (argBytes === null) {
      return { bytes: 0, ok: false, reason: "arg_serialization_failed", nameBytes };
    }
    return { bytes: nameBytes + argBytes + WIDTH, ok: true, nameBytes, argBytes };
  } catch {
    // Fail closed; never surface an error message (which could carry content).
    return { bytes: 0, ok: false, reason: "arg_serialization_failed" };
  }
}
