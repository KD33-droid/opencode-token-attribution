/**
 * M8.2 — MCP-only structural payload normalization for footprint estimation.
 *
 * OpenCode delivers `Tool.Error` as an Effect Schema class instance and
 * `Tool.Result.metadata` may contain non-plain objects. The shared content-free
 * byte serializer intentionally rejects non-plain objects, functions and
 * accessors, which made genuine MCP error results report
 * `result_serialization_failed` and lose their combined footprint.
 *
 * This module converts such payloads into plain data skeletons using
 * descriptor-based reads only: no getter or `toJSON` is invoked, no value is
 * retained, and no key or content string is emitted. Only the existing byte
 * serializer's integer output is persisted. Local tool payloads never pass
 * through here.
 */

const MAX_NESTING = 32;
const MAX_PROPERTIES = 10000;

/** Convert a payload into a plain, content-free structural skeleton. */
export function normalizeMcpPayload(value: unknown, depth = 0): unknown {
  if (value === undefined || value === null) return value;
  switch (typeof value) {
    case "string":
    case "number":
    case "boolean":
      return value;
    case "bigint":
    case "symbol":
    case "function":
      // Fixed-size atom; never a function or accessor reaches the serializer.
      return null;
    default:
      break;
  }
  if (depth > MAX_NESTING) return null;

  const object = value as object;
  if (Array.isArray(object)) {
    const source = object as readonly unknown[];
    const out: unknown[] = [];
    for (let index = 0; index < source.length && out.length < MAX_PROPERTIES; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(source, String(index));
      if (descriptor === undefined || !("value" in descriptor)) {
        out.push(null);
        continue;
      }
      out.push(normalizeMcpPayload(descriptor.value, depth + 1));
    }
    return out;
  }

  const plain: Record<string, unknown> = {};
  let count = 0;
  for (const key of Object.keys(object)) {
    if (count >= MAX_PROPERTIES) break;
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    plain[key] = normalizeMcpPayload(descriptor.value, depth + 1);
    count += 1;
  }
  return plain;
}
