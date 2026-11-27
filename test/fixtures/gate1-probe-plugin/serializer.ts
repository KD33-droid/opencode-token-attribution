/**
 * Gate 1 fixture-only structural byte counter.
 *
 * Never returns or retains content; only an integer byte count and a reason
 * enum survive. Deliberately invokes no user-defined serialization methods.
 */
export const WIDTH = 16;
export const MAX_NAME_BYTES = 4096;
export const MAX_ARG_BYTES = 1 << 20;
export const MAX_DEPTH = 32;

export interface WeightMeasurement {
  bytes: number;
  ok: boolean;
  reason?: "arg_serialization_failed" | "name_invalid";
  nameBytes?: number;
  argBytes?: number;
}

const encoder = new TextEncoder();

function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

function isPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

interface Budget {
  n: number;
}

function add(budget: Budget, amount: number): boolean {
  budget.n += amount;
  return budget.n <= MAX_ARG_BYTES;
}

function jsonBytes(value: unknown, budget: Budget, depth = 0): number | null {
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
    default:
      break;
  }

  if (Array.isArray(value)) {
    if (!add(budget, 2)) return null; // []
    let bytes = 2;
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor)) return null;
      const part = jsonBytes(descriptor.value, budget, depth + 1);
      if (part === null) return null;
      const separator = index ? 1 : 0;
      if (!add(budget, separator)) return null;
      bytes += part + separator;
    }
    return bytes;
  }

  if (!isPlainObject(value)) return null;

  const keys = Object.keys(value).sort();
  if (!add(budget, 2)) return null; // {}
  let bytes = 2;
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return null;
    const keyBytes = utf8Length(JSON.stringify(key)) + 1; // "key":
    if (!add(budget, keyBytes)) return null;
    const part = jsonBytes(descriptor.value, budget, depth + 1);
    if (part === null) return null;
    const separator = index ? 1 : 0;
    if (!add(budget, separator)) return null;
    bytes += keyBytes + part + separator;
  }
  return bytes;
}

export function measureWeight(name: unknown, input: unknown): WeightMeasurement {
  try {
    if (typeof name !== "string") return { bytes: 0, ok: false, reason: "name_invalid" };
    const nameBytes = Math.min(MAX_NAME_BYTES, utf8Length(name));
    const argBytes = jsonBytes(input, { n: 0 });
    if (argBytes === null) return { bytes: 0, ok: false, reason: "arg_serialization_failed", nameBytes };
    return { bytes: nameBytes + argBytes + WIDTH, ok: true, nameBytes, argBytes };
  } catch {
    return { bytes: 0, ok: false, reason: "arg_serialization_failed" };
  }
}
