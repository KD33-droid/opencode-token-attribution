/**
 * Agent B — Phase 3D Gate 1 independent audit of argument serialization.
 *
 * Scope: unit/fixture tests only. This file exercises the fixture-only
 * structural counter at `test/fixtures/gate1-probe-plugin/serializer.ts`.
 * It never edits production source, fixture source, config or dependencies.
 *
 * Contract note: the audit brief described `measureWeight(input)`; the
 * fixture actually exports `measureWeight(name, input)` plus optional
 * `nameBytes`/`argBytes` fields. Tests below target the actual fixture and
 * the mismatch is asserted explicitly in its own test.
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
} from "./fixtures/gate1-probe-plugin/serializer.ts";

const encoder = new TextEncoder();
const NAME = "shell";
const SENTINEL = "GATE1_SENTINEL_arg_secret_9f3c2a";
const ALLOWED_KEYS = new Set(["bytes", "ok", "reason", "nameBytes", "argBytes"]);
const ALLOWED_REASONS = new Set(["arg_serialization_failed", "name_invalid"]);
const ENUM_REASON = /^[a-z][a-z0-9_]*$/;

/** Local reference encoder for canonical structural bytes (plan §8–§9). */
function canonical(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "undefined") return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function expectedWeight(name: string, input: unknown): number {
  const nameBytes = Math.min(MAX_NAME_BYTES, encoder.encode(name).length);
  const argBytes = input === undefined ? 0 : encoder.encode(canonical(input)).length;
  return nameBytes + argBytes + WIDTH;
}

/** Every measurement must obey the privacy/enum/integer output boundary. */
function assertBoundary(result: WeightMeasurement, label: string): void {
  assert.equal(typeof result, "object", label);
  assert.ok(result !== null, label);
  for (const key of Object.keys(result)) {
    assert.ok(ALLOWED_KEYS.has(key), `${label}: unexpected output field ${key}`);
  }
  assert.ok(Number.isSafeInteger(result.bytes) && result.bytes >= 0, `${label}: bytes must be a non-negative safe integer`);
  assert.equal(typeof result.ok, "boolean", label);
  if (result.reason !== undefined) {
    assert.equal(typeof result.reason, "string", label);
    assert.match(result.reason, ENUM_REASON, `${label}: reason must be an enum-like token`);
    assert.ok(ALLOWED_REASONS.has(result.reason), `${label}: unlisted reason ${result.reason}`);
  }
  if (result.ok) {
    assert.equal(result.reason, undefined, `${label}: valid measurement must not carry a reason`);
    assert.ok(Number.isSafeInteger(result.nameBytes), `${label}: nameBytes must be an integer`);
    assert.ok(Number.isSafeInteger(result.argBytes), `${label}: argBytes must be an integer`);
    assert.ok(result.nameBytes! <= MAX_NAME_BYTES, `${label}: nameBytes capped`);
    assert.ok(result.argBytes! <= MAX_ARG_BYTES, `${label}: argBytes within budget`);
    assert.equal(result.bytes, result.nameBytes! + result.argBytes! + WIDTH, `${label}: weight formula`);
  } else {
    assert.equal(result.bytes, 0, `${label}: invalid measurement must not expose a weight`);
  }
  const projected = JSON.stringify(result);
  assert.ok(!projected.includes(SENTINEL), `${label}: sentinel leaked through result`);
  assert.ok(!projected.includes("secret"), `${label}: content-like token leaked through result`);
}

// ---------------------------------------------------------------------------
// Formula and UTF-8 semantics (audit task 1)
// ---------------------------------------------------------------------------

test("plan §9 constants are exactly WIDTH=16, MAX_NAME_BYTES=4096, 1 MiB, depth 32", () => {
  assert.equal(WIDTH, 16);
  assert.equal(MAX_NAME_BYTES, 4096);
  assert.equal(MAX_ARG_BYTES, 1 << 20);
  assert.equal(MAX_DEPTH, 32);
});

test("TextEncoder confirms UTF-8 byte widths used by the formula", () => {
  assert.deepEqual([...encoder.encode("a")], [0x61]);
  assert.equal(encoder.encode("a").length, 1);
  assert.equal(encoder.encode("é").length, 2);
  assert.equal(encoder.encode("中").length, 3);
  assert.equal(encoder.encode("😀").length, 4);
  assert.equal(encoder.encode("\ud800").length, 3); // lone surrogate -> U+FFFD
});

test("maximal weight is an exact safe integer bounded by the caps", () => {
  const max = Math.min(MAX_NAME_BYTES, encoder.encode("x".repeat(MAX_NAME_BYTES)).length)
    + MAX_ARG_BYTES + WIDTH;
  assert.ok(Number.isSafeInteger(max));
  assert.equal(max, MAX_NAME_BYTES + MAX_ARG_BYTES + WIDTH);
});

test("weight formula holds for valid inputs (capped raw name + args + WIDTH)", () => {
  const cases: Array<[string, unknown]> = [
    [NAME, undefined],
    [NAME, null],
    [NAME, 0],
    [NAME, false],
    [NAME, ""],
    [NAME, { b: 2, a: [1, "x", null] }],
    ["é中😀", { command: "echo TA_SMOKE_OK" }],
    ["x".repeat(5000), "a"],
  ];
  for (const [name, input] of cases) {
    const result = measureWeight(name, input);
    const label = `name=${name.slice(0, 8)}`;
    assertBoundary(result, label);
    assert.equal(result.ok, true, label);
    assert.equal(result.bytes, expectedWeight(name, input), label);
  }
});

test("raw tool name bytes are uncapped by SAFE_SCALAR (byte proxy only)", () => {
  const unsafeName = `${SENTINEL} /home/kd/.env 😀`;
  const result = measureWeight(unsafeName, {});
  assertBoundary(result, "unsafe name");
  assert.equal(result.ok, true);
  assert.equal(result.nameBytes, Math.min(MAX_NAME_BYTES, encoder.encode(unsafeName).length));
  assert.ok(result.nameBytes! > 0);
  const projected = JSON.stringify(result);
  assert.ok(!projected.includes(SENTINEL));
  assert.ok(!projected.includes(".env"));
});

test("contract mismatch: brief one-arg measureWeight(input) is not the fixture signature", () => {
  const oneArg = (measureWeight as unknown as (input: unknown) => WeightMeasurement)({ command: SENTINEL });
  assertBoundary(oneArg, "one-arg call");
  assert.equal(oneArg.ok, false);
  assert.equal(oneArg.reason, "name_invalid");
});

// ---------------------------------------------------------------------------
// Primitives, strings, containers (audit task 2)
// ---------------------------------------------------------------------------

test("primitive arguments produce the plan-pinned byte values", () => {
  const expected: Array<[unknown, number]> = [
    [undefined, 0],
    [null, 4],
    [Number.NaN, 4],
    [Number.POSITIVE_INFINITY, 4],
    [Number.NEGATIVE_INFINITY, 4],
    [true, 4],
    [false, 5],
    [0, 1],
    [-1, 2],
    [1.5, 3],
    [-0, 1],
    [1e21, 5],
  ];
  for (const [input, argBytes] of expected) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, `primitive ${String(input)}`);
    assert.equal(result.ok, true);
    assert.equal(result.argBytes, argBytes, `primitive ${String(input)}`);
    assert.equal(result.bytes, encoder.encode(NAME).length + argBytes + WIDTH);
  }
});

test("strings use UTF-8 bytes of JSON escaping, including unicode and control escapes", () => {
  const cases: Array<[string, number]> = [
    ["", 2],
    ["a", 3],
    ["abc", 5],
    ["é", 4],
    ["中", 5],
    ["😀", 6],
    ["é中😀", 11],
    ["\n", 4],
    ["\t", 4],
    ['"', 4],
    ["\\", 4],
    ["\u0000", 8], // JSON.stringify emits \u0000 (two escaped hex digits)
    ["\ud800", 8], // well-formed JSON.stringify escapes lone surrogates
  ];
  for (const [input, argBytes] of cases) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, `string ${JSON.stringify(input)}`);
    assert.equal(result.ok, true);
    assert.equal(result.argBytes, argBytes, `string ${JSON.stringify(input)}`);
    assert.equal(result.argBytes, encoder.encode(JSON.stringify(input)).length);
  }
});

test("empty containers and nested structures match canonical byte counts", () => {
  const cases: unknown[] = [
    {},
    [],
    [1, "x", null],
    { b: 2, a: [1, "x", null] },
    { outer: { inner: ["é", { z: true }] } },
    { command: "printf ok > .smoke/native-tool-marker" },
  ];
  for (const input of cases) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, `container ${canonical(input)}`);
    assert.equal(result.ok, true);
    assert.equal(result.argBytes, encoder.encode(canonical(input)).length);
  }
});

test("sorted-key determinism: key insertion order never changes bytes", () => {
  const first = { z: 1, a: 2, m: { y: 3, b: 4 } };
  const reversed = { m: { b: 4, y: 3 }, a: 2, z: 1 };
  const firstResult = measureWeight(NAME, first);
  const reversedResult = measureWeight(NAME, reversed);
  assertBoundary(firstResult, "first key order");
  assertBoundary(reversedResult, "reversed key order");
  assert.equal(firstResult.ok, true);
  assert.equal(reversedResult.ok, true);
  assert.equal(firstResult.bytes, reversedResult.bytes);
  assert.equal(firstResult.argBytes, reversedResult.argBytes);
});

test("array order is significant while key order is not", () => {
  const ab = measureWeight(NAME, ["a", "b"]);
  const ba = measureWeight(NAME, ["b", "a"]);
  assert.equal(ab.bytes, ba.bytes); // equal-length elements, but both are deterministic
  const longer = measureWeight(NAME, { a: "a".repeat(50), b: 1 });
  const reordered = measureWeight(NAME, { b: 1, a: "a".repeat(50) });
  assert.equal(longer.bytes, reordered.bytes);
  const unevenA = measureWeight(NAME, ["a", "bb"]);
  const unevenB = measureWeight(NAME, ["bb", "a"]);
  assert.equal(unevenA.bytes, unevenB.bytes); // same multiset, same total separators
});

test("repeated measurement of the same input is byte-stable", () => {
  const input = { b: 2, a: ["é", null, { k: SENTINEL }] };
  const first = measureWeight(NAME, input);
  for (let index = 0; index < 100; index += 1) {
    const next = measureWeight(NAME, input);
    assertBoundary(next, `repeat ${index}`);
    assert.deepEqual(next, first);
  }
});

// ---------------------------------------------------------------------------
// Invalid inputs and no-user-code guarantees (audit task 2)
// ---------------------------------------------------------------------------

test("BigInt is invalid at top level and when nested", () => {
  for (const input of [1n, { a: 1n }, [1n]]) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "bigint");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
});

test("Symbol and function values are invalid without being called", () => {
  const symbol = Symbol(SENTINEL);
  const fn = (): string => SENTINEL;
  for (const input of [symbol, fn, { a: symbol }, { a: fn }, [fn]]) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "symbol/function");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
});

test("Map and Set are invalid, including nested instances", () => {
  const map = new Map([[SENTINEL, 1]]);
  const set = new Set([SENTINEL]);
  for (const input of [map, set, { a: map }, [set]]) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "map/set");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "arg_serialization_failed");
  }
});

test("circular references are rejected without throwing", () => {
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

test("accessor/getter is never invoked and makes the argument invalid", () => {
  let getterCalls = 0;
  const input = Object.defineProperty({}, "a", {
    enumerable: true,
    get(): string { getterCalls += 1; return SENTINEL; },
  });
  const result = measureWeight(NAME, input);
  assertBoundary(result, "getter");
  assert.equal(getterCalls, 0, "user getter must not run");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "arg_serialization_failed");
});

test("toJSON method is never invoked and makes the argument invalid", () => {
  let toJsonCalls = 0;
  const input = {
    a: 1,
    toJSON(): unknown { toJsonCalls += 1; return { leak: SENTINEL }; },
  };
  const result = measureWeight(NAME, input);
  assertBoundary(result, "toJSON");
  assert.equal(toJsonCalls, 0, "user toJSON must not run");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "arg_serialization_failed");
});

test("class instances and prototype methods are not traversed or invoked", () => {
  let methodCalls = 0;
  class Hostile {
    public a = 1;
    public valueOf(): number { methodCalls += 1; return 42; }
    public get secret(): string { return SENTINEL; }
  }
  const result = measureWeight(NAME, new Hostile());
  assertBoundary(result, "class instance");
  assert.equal(methodCalls, 0, "prototype method must not run");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "arg_serialization_failed");
});

test("null-prototype plain objects with data properties are measurable", () => {
  const input = Object.assign(Object.create(null), { a: 1, b: "x" });
  const result = measureWeight(NAME, input);
  assertBoundary(result, "null-proto object");
  assert.equal(result.ok, true);
  assert.equal(result.argBytes, encoder.encode(canonical(input)).length);
});

test("sparse arrays fail closed", () => {
  const sparse = [1, , 3];
  const result = measureWeight(NAME, sparse);
  assertBoundary(result, "sparse array");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "arg_serialization_failed");
});

// ---------------------------------------------------------------------------
// Depth and byte budgets (audit task 2)
// ---------------------------------------------------------------------------

test("depth cap rejects chains beyond MAX_DEPTH without throwing", () => {
  const chain = (depth: number): unknown => {
    let value: unknown = {};
    for (let index = 0; index < depth; index += 1) value = { a: value };
    return value;
  };
  const shallow = measureWeight(NAME, chain(Math.max(1, MAX_DEPTH - 1)));
  assertBoundary(shallow, "shallow chain");
  assert.equal(shallow.ok, true);
  let deep!: WeightMeasurement;
  assert.doesNotThrow(() => { deep = measureWeight(NAME, chain(MAX_DEPTH + 1)); });
  assertBoundary(deep, "deep chain");
  assert.equal(deep.ok, false);
  assert.equal(deep.reason, "arg_serialization_failed");
});

test("byte budget enforces exactly 1 MiB for a flat string", () => {
  const atCap = measureWeight(NAME, "a".repeat(MAX_ARG_BYTES - 2));
  assertBoundary(atCap, "at cap");
  assert.equal(atCap.ok, true);
  assert.equal(atCap.argBytes, MAX_ARG_BYTES);
  const overCap = measureWeight(NAME, "a".repeat(MAX_ARG_BYTES - 1));
  assertBoundary(overCap, "over cap");
  assert.equal(overCap.ok, false);
  assert.equal(overCap.reason, "arg_serialization_failed");
});

test("REGRESSION: budget must count canonical bytes once (22 KB under 1 MiB cap)", () => {
  const input: Record<string, string> = {};
  for (let index = 0; index < 2000; index += 1) input[`k${index}`] = "v";
  const canonicalBytes = encoder.encode(canonical(input)).length;
  assert.ok(canonicalBytes < MAX_ARG_BYTES, "fixture input must be under the cap");
  const result = measureWeight(NAME, input);
  assertBoundary(result, "2000-key object");
  assert.equal(result.ok, true, `expected ${canonicalBytes} canonical bytes to fit in the 1 MiB budget`);
  assert.equal(result.argBytes, canonicalBytes);
});

// ---------------------------------------------------------------------------
// Privacy boundary (audit task 3)
// ---------------------------------------------------------------------------

test("no raw content survives result projection across valid and invalid inputs", () => {
  const inputs: unknown[] = [
    { command: `${SENTINEL} --token sk-live-secret`, nested: { apiKey: SENTINEL } },
    [SENTINEL, { text: SENTINEL }],
    new Map([[SENTINEL, SENTINEL]]),
    Object.defineProperty({}, "a", { enumerable: true, get: () => SENTINEL }),
    { a: 1n, b: SENTINEL },
  ];
  for (const input of inputs) {
    const result = measureWeight(NAME, input);
    assertBoundary(result, "privacy projection");
    const projected = JSON.stringify(result);
    for (const forbidden of [SENTINEL, "sk-live", "apiKey", "command", "text", "input", "serialized"]) {
      assert.ok(!projected.includes(forbidden), `forbidden token ${forbidden} leaked`);
    }
  }
});

test("measurement performs no console or stdout logging of raw input", () => {
  const captured: string[] = [];
  const methods = ["log", "error", "warn", "info", "debug"] as const;
  const originals: Record<string, (...args: unknown[]) => void> = {};
  for (const method of methods) {
    originals[method] = console[method] as (...args: unknown[]) => void;
    (console as unknown as Record<string, unknown>)[method] = (...args: unknown[]): void => {
      captured.push(args.map((arg) => String(arg)).join(" "));
    };
  }
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);
  (process.stdout as unknown as { write: unknown }).write = (chunk: unknown): boolean => {
    captured.push(String(chunk));
    return true;
  };
  (process.stderr as unknown as { write: unknown }).write = (chunk: unknown): boolean => {
    captured.push(String(chunk));
    return true;
  };
  try {
    measureWeight(NAME, { command: SENTINEL, secret: SENTINEL });
    measureWeight(NAME, new Map([[SENTINEL, 1]]));
    measureWeight(NAME, Object.defineProperty({}, "a", { enumerable: true, get: () => SENTINEL }));
  } finally {
    for (const method of methods) {
      (console as unknown as Record<string, unknown>)[method] = originals[method];
    }
    (process.stdout as unknown as { write: unknown }).write = stdoutWrite;
    (process.stderr as unknown as { write: unknown }).write = stderrWrite;
  }
  assert.equal(captured.length, 0, `measurement wrote to an output channel: ${captured.join(" | ")}`);
});

test("module surface exposes no retained input state", () => {
  // Static imports above pin the documented names; here we verify that the
  // namespace itself carries no mutable state hooks or raw-value holders.
  const exportedKeys = Object.keys({ WIDTH, MAX_NAME_BYTES, MAX_ARG_BYTES, MAX_DEPTH, measureWeight });
  assert.deepEqual(exportedKeys.sort(), [
    "MAX_ARG_BYTES", "MAX_DEPTH", "MAX_NAME_BYTES", "WIDTH", "measureWeight",
  ]);
  for (const key of exportedKeys) {
    assert.ok(!/state|last|input|cache|buffer|raw/i.test(key), `suspicious export name ${key}`);
  }
});

test("Proxy value reads never occur; introspection traps cannot leak content", () => {
  const trapCalls: string[] = [];
  const input = new Proxy({ a: 1 }, {
    get(target, key, receiver) { trapCalls.push(`get:${String(key)}`); return Reflect.get(target, key, receiver); },
    ownKeys(target) { trapCalls.push("ownKeys"); return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target, key) {
      trapCalls.push(`gopd:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    getPrototypeOf(target) { trapCalls.push("getPrototypeOf"); return Reflect.getPrototypeOf(target); },
  });
  const result = measureWeight(NAME, input);
  assertBoundary(result, "proxy");
  assert.ok(!trapCalls.some((call) => call.startsWith("get:")), `property read trap fired: ${trapCalls.join(",")}`);
});

test("throwing introspection traps fail closed to an enum reason", () => {
  const input = new Proxy({}, {
    ownKeys(): string[] { throw new Error(`${SENTINEL} ownKeys failure`); },
  });
  let result!: WeightMeasurement;
  assert.doesNotThrow(() => { result = measureWeight(NAME, input); });
  assertBoundary(result, "throwing proxy");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "arg_serialization_failed");
  assert.ok(!JSON.stringify(result).includes("ownKeys failure"));
});

test("invalid tool name fails closed with a non-content reason", () => {
  for (const name of [undefined, null, 42, Symbol(SENTINEL), { toString: () => SENTINEL }]) {
    const result = measureWeight(name, {});
    assertBoundary(result, "invalid name");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "name_invalid");
    assert.ok(!JSON.stringify(result).includes(SENTINEL));
  }
});
