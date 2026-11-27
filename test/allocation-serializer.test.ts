/**
 * Phase 3D-C structural serializer / weight-proxy tests.
 *
 * Targets the production module at `src/allocation/serializer.ts` via the
 * public barrel. No raw content is ever compared in assertions: only integer
 * byte counts, booleans and reason enums are inspected.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ARG_BYTES,
  MAX_DEPTH,
  MAX_NAME_BYTES,
  WIDTH,
  measureWeight,
  type WeightMeasurement,
} from "../src/allocation/index.ts";

const encoder = new TextEncoder();
const NAME = "shell";
const SENTINEL = "ALLOC_SENTINEL_arg_secret_C3f9";
const ALLOWED_KEYS = new Set(["bytes", "ok", "reason", "nameBytes", "argBytes"]);
const ALLOWED_REASONS = new Set(["arg_serialization_failed", "name_invalid"]);

/** Independent canonical reference; undefined contributes zero bytes (plan §9). */
function canonical(value: unknown): string {
  if (value === undefined) return "";
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(",")}}`;
}

function expectedWeight(name: string, input: unknown): number {
  return Math.min(MAX_NAME_BYTES, encoder.encode(name).length)
    + encoder.encode(canonical(input)).length
    + WIDTH;
}

/** Every result must satisfy the content-free output boundary. */
function assertBoundary(result: WeightMeasurement, label: string): void {
  assert.equal(typeof result, "object", label);
  assert.ok(result !== null, label);
  for (const key of Object.keys(result)) {
    assert.ok(ALLOWED_KEYS.has(key), `${label}: unexpected field ${key}`);
  }
  assert.ok(Number.isSafeInteger(result.bytes) && result.bytes >= 0, `${label}: bytes integer`);
  assert.equal(typeof result.ok, "boolean", label);
  if (result.reason !== undefined) {
    assert.ok(ALLOWED_REASONS.has(result.reason), `${label}: reason ${result.reason}`);
  }
  if (result.ok) {
    assert.equal(result.reason, undefined, `${label}: valid result has no reason`);
    assert.equal(result.bytes, result.nameBytes! + result.argBytes! + WIDTH, `${label}: formula`);
    assert.ok(result.nameBytes! <= MAX_NAME_BYTES, `${label}: name cap`);
    assert.ok(result.argBytes! <= MAX_ARG_BYTES, `${label}: arg cap`);
  } else {
    assert.equal(result.bytes, 0, `${label}: invalid result has zero bytes`);
  }
  const projected = JSON.stringify(result);
  assert.ok(!projected.includes(SENTINEL), `${label}: sentinel leaked`);
  assert.ok(!/secret|apiKey|command|text|input|serialized/.test(projected), `${label}: content leaked`);
}

// ---------------------------------------------------------------------------
// Constants and primitives
// ---------------------------------------------------------------------------

test("plan §9 constants are exact", () => {
  assert.equal(WIDTH, 16);
  assert.equal(MAX_NAME_BYTES, 4096);
  assert.equal(MAX_ARG_BYTES, 1 << 20);
  assert.equal(MAX_DEPTH, 32);
});

test("primitives: undefined->0, null/non-finite->4, booleans and numbers", () => {
  const cases: Array<[unknown, number]> = [
    [undefined, 0],
    [null, 4],
    [Number.NaN, 4],
    [Number.POSITIVE_INFINITY, 4],
    [Number.NEGATIVE_INFINITY, 4],
    [true, 4],
    [false, 5],
    [0, 1],
    [-0, 1],
    [-1, 2],
    [1.5, 3],
    [1e21, 5],
  ];
  for (const [input, argBytes] of cases) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, `primitive ${String(input)}`);
    assert.equal(result.ok, true);
    assert.equal(result.argBytes, argBytes);
  }
});

test("unicode strings use UTF-8 bytes of JSON escaping", () => {
  const cases: Array<[string, number]> = [
    ["", 2],
    ["abc", 5],
    ["é", 4],
    ["中", 5],
    ["😀", 6],
    ["é中😀", 11],
    ["\n", 4],
    ["\u0000", 8],
    ["\ud800", 8],
  ];
  for (const [input, argBytes] of cases) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, `string ${JSON.stringify(input)}`);
    assert.equal(result.argBytes, argBytes);
    assert.equal(result.argBytes, encoder.encode(JSON.stringify(input)).length);
  }
});

test("raw name bytes are UTF-8, uncapped by SAFE_SCALAR but capped at 4096", () => {
  const unsafeName = `${SENTINEL} /home/kd/.env 😀`;
  const result = measureWeight(unsafeName, {});
  assertBoundary(result, "unsafe name");
  assert.equal(result.nameBytes, Math.min(MAX_NAME_BYTES, encoder.encode(unsafeName).length));
  const long = measureWeight("é".repeat(5000), {});
  assert.equal(long.ok, true);
  assert.equal(long.nameBytes, MAX_NAME_BYTES);
  assert.ok(!JSON.stringify(result).includes(".env"));
});

// ---------------------------------------------------------------------------
// Nested structures and determinism
// ---------------------------------------------------------------------------

test("nested objects and arrays match canonical byte counts", () => {
  const cases: unknown[] = [
    {},
    [],
    [1, "x", null],
    { b: 2, a: [1, "x", null] },
    { outer: { inner: ["é", { z: true }] } },
    { a: undefined, b: null },
    { command: SENTINEL },
  ];
  for (const input of cases) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, `nested ${canonical(input)}`);
    assert.equal(result.ok, true);
    assert.equal(result.argBytes, encoder.encode(canonical(input)).length);
    assert.equal(result.bytes, expectedWeight(NAME, input));
  }
});

test("sorted keys make measurement independent of insertion order", () => {
  const first = measureWeight(NAME, { z: 1, a: 2, m: { y: 3, b: 4 } });
  const reversed = measureWeight(NAME, { m: { b: 4, y: 3 }, a: 2, z: 1 });
  assertBoundary(first, "first");
  assertBoundary(reversed, "reversed");
  assert.deepEqual(first, reversed);
});

test("repeated measurement is byte-stable", () => {
  const input = { b: 2, a: ["é", null, { k: SENTINEL }] };
  const initial = measureWeight(NAME, input);
  for (let index = 0; index < 100; index += 1) {
    assert.deepEqual(measureWeight(NAME, input), initial);
  }
});

test("null-prototype plain objects are measurable; sparse arrays fail closed", () => {
  const plain = Object.assign(Object.create(null), { a: 1, b: "x" });
  const good = measureWeight(NAME, plain);
  assert.equal(good.ok, true);
  assert.equal(good.argBytes, encoder.encode(canonical(plain)).length);
  const sparse = measureWeight(NAME, [1, , 3]);
  assertBoundary(sparse, "sparse");
  assert.equal(sparse.ok, false);
  assert.equal(sparse.reason, "arg_serialization_failed");
});

// ---------------------------------------------------------------------------
// Invalid structures and no-user-code guarantee
// ---------------------------------------------------------------------------

test("BigInt, Symbol and function values are rejected at any depth", () => {
  const symbol = Symbol(SENTINEL);
  const fn = (): string => SENTINEL;
  for (const input of [1n, { a: 1n }, [1n], symbol, fn, { a: symbol }, { a: fn }, [fn]]) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "invalid scalar");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
});

test("Map, Set and class instances are rejected without running user code", () => {
  let calls = 0;
  class Hostile {
    public a = 1;
    public valueOf(): number { calls += 1; return 42; }
    public get secret(): string { return SENTINEL; }
  }
  const inputs: unknown[] = [
    new Map([[SENTINEL, 1]]),
    new Set([SENTINEL]),
    { a: new Map() },
    [new Set()],
    new Hostile(),
  ];
  for (const input of inputs) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "non-plain object");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
  assert.equal(calls, 0, "prototype method must not run");
});

test("getters/accessors and toJSON are never invoked", () => {
  let getterCalls = 0;
  let toJsonCalls = 0;
  const withGetter = Object.defineProperty({}, "a", {
    enumerable: true,
    get(): string { getterCalls += 1; return SENTINEL; },
  });
  const withToJson = {
    a: 1,
    toJSON(): unknown { toJsonCalls += 1; return { leak: SENTINEL }; },
  };
  for (const input of [withGetter, withToJson]) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "accessor");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
  assert.equal(getterCalls, 0);
  assert.equal(toJsonCalls, 0);
});

test("circular object and array references fail closed", () => {
  const cycle: Record<string, unknown> = { a: 1 };
  cycle.self = cycle;
  const arrayCycle: unknown[] = [1];
  arrayCycle.push(arrayCycle);
  for (const input of [cycle, arrayCycle]) {
    let result!: WeightMeasurement;
    assert.doesNotThrow(() => { result = measureWeight(NAME, input); });
    assertBoundary(result, "cycle");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
});

test("depth cap accepts 32 levels and rejects beyond MAX_DEPTH", () => {
  const chain = (depth: number): unknown => {
    let value: unknown = {};
    for (let index = 0; index < depth; index += 1) value = { a: value };
    return value;
  };
  const accepted = measureWeight(NAME, chain(MAX_DEPTH));
  assertBoundary(accepted, "at depth cap");
  assert.equal(accepted.ok, true);
  let deep!: WeightMeasurement;
  assert.doesNotThrow(() => { deep = measureWeight(NAME, chain(MAX_DEPTH + 1)); });
  assertBoundary(deep, "beyond depth cap");
  assert.equal(deep.ok, false);
  assert.equal(deep.reason, "arg_serialization_failed");
});

// ---------------------------------------------------------------------------
// 1 MiB budget (post-order incremental accounting; Gate 1 F1 regression)
// ---------------------------------------------------------------------------

test("flat string enforces exactly the 1 MiB arg budget", () => {
  const atCap = measureWeight(NAME, "a".repeat(MAX_ARG_BYTES - 2));
  assert.equal(atCap.ok, true);
  assert.equal(atCap.argBytes, MAX_ARG_BYTES);
  const overCap = measureWeight(NAME, "a".repeat(MAX_ARG_BYTES - 1));
  assertBoundary(overCap, "over cap");
  assert.equal(overCap.ok, false);
  assert.equal(overCap.reason, "arg_serialization_failed");
});

test("REGRESSION: 22 KB nested object counts canonical bytes once", () => {
  const input: Record<string, string> = {};
  for (let index = 0; index < 2000; index += 1) input[`k${index}`] = "v";
  const canonicalBytes = encoder.encode(canonical(input)).length;
  assert.ok(canonicalBytes > 20_000 && canonicalBytes < MAX_ARG_BYTES);
  const result = measureWeight(NAME, input);
  assertBoundary(result, "2000-key object");
  assert.equal(result.ok, true, `expected ${canonicalBytes} bytes to fit under 1 MiB`);
  assert.equal(result.argBytes, canonicalBytes);
});

test("invalid names fail closed with name_invalid and no content", () => {
  for (const name of [undefined, null, 42, Symbol(SENTINEL), { toString: () => SENTINEL }]) {
    const result = measureWeight(name, { a: SENTINEL });
    assertBoundary(result, "invalid name");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "name_invalid");
  }
});

// ---------------------------------------------------------------------------
// Privacy boundary
// ---------------------------------------------------------------------------

test("no raw content survives valid or invalid measurement", () => {
  const inputs: unknown[] = [
    { command: `${SENTINEL} --token sk-live-secret`, nested: { apiKey: SENTINEL } },
    [SENTINEL, { text: SENTINEL }],
    new Map([[SENTINEL, SENTINEL]]),
    Object.defineProperty({}, "a", { enumerable: true, get: () => SENTINEL }),
    { a: 1n, b: SENTINEL },
  ];
  for (const input of inputs) {
    assertBoundary(measureWeight(NAME, input), "privacy");
  }
});

test("measurement performs no console or stream logging", () => {
  const captured: string[] = [];
  const methods = ["log", "error", "warn", "info", "debug"] as const;
  const originals = new Map<string, (...args: unknown[]) => void>();
  for (const method of methods) {
    originals.set(method, console[method] as (...args: unknown[]) => void);
    (console as unknown as Record<string, unknown>)[method] = (...args: unknown[]): void => {
      captured.push(args.map(String).join(" "));
    };
  }
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  (process.stdout as unknown as { write: unknown }).write = (chunk: unknown): boolean => {
    captured.push(String(chunk));
    return true;
  };
  (process.stderr as unknown as { write: unknown }).write = (chunk: unknown): boolean => {
    captured.push(String(chunk));
    return true;
  };
  try {
    measureWeight(NAME, { command: SENTINEL });
    measureWeight(NAME, new Map([[SENTINEL, 1]]));
    measureWeight(NAME, Object.defineProperty({}, "a", { enumerable: true, get: () => SENTINEL }));
  } finally {
    for (const [method, original] of originals) {
      (console as unknown as Record<string, unknown>)[method] = original;
    }
    (process.stdout as unknown as { write: unknown }).write = stdout;
    (process.stderr as unknown as { write: unknown }).write = stderr;
  }
  assert.equal(captured.length, 0, `unexpected output: ${captured.join(" | ")}`);
});

test("property reads never occur through a Proxy get trap; traps fail closed", () => {
  const trapCalls: string[] = [];
  const proxy = new Proxy({ a: 1 }, {
    get(target, key, receiver) {
      trapCalls.push(`get:${String(key)}`);
      return Reflect.get(target, key, receiver);
    },
  });
  const result = measureWeight(NAME, proxy);
  assertBoundary(result, "proxy");
  assert.ok(!trapCalls.some((call) => call.startsWith("get:")), `get trap fired: ${trapCalls.join(",")}`);

  const throwing = new Proxy({}, {
    ownKeys(): string[] { throw new Error(`${SENTINEL} ownKeys failure`); },
  });
  let failed!: WeightMeasurement;
  assert.doesNotThrow(() => { failed = measureWeight(NAME, throwing); });
  assertBoundary(failed, "throwing proxy");
  assert.equal(failed.ok, false);
  assert.ok(!JSON.stringify(failed).includes("ownKeys failure"));
});
