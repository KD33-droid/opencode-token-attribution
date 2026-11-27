# Agent B evidence — Phase 3D Gate 1 serialization, byte-weight, edge-case and privacy audit

**Role:** independent auditor (Agent B). **Mode:** review + owned tests only.
**Owned files:** `test/gate1-serialization.test.ts`, `docs/gate1-agent-b-evidence.md`.
No production source, fixture source, main probe script, config, dependency or commit was touched.

## Sources consulted (local first)

- `<plan-dir>/phase-3d-plan.md` §8–§9, §12, §16, §18–§19.
- `src/privacy/scalars.ts` (SAFE_SCALAR allowlist).
- `src/collect/allowlist.ts` (structural allowlist projector; error-name-only discipline).
- `test/fixtures/fake-model-server.mjs` (`arguments: JSON.stringify({ command })` on the wire, line 89).
- `docs/smoke-test.md` §Phase 2A, `docs/api-verification.md` §Phase 2A/3C.
- Pinned `node_modules/@opencode/plugin/dist/promise/tool.d.ts:35-45,63-71`.
- Pinned `node_modules/@opencode/schema/dist/tool.d.ts:8,22-35,52-54,86-98`.
- Fixture under audit (created by the main agent during this audit):
  `test/fixtures/gate1-probe-plugin/serializer.ts` and `.../index.ts`.
- No external docs were fetched; Firecrawl was not used.

## 1. Is the plan's weight formula implementable? — YES (with one concrete defect in the fixture)

`W_c = min(nameBytes_c, 4096) + argBytes_c + 16` is deterministic and integer-safe:

- `nameBytes` is `TextEncoder.encode(rawName).length` (UTF-8 bytes, integer), capped at 4096.
  Measurement of the raw name is deliberately **not** SAFE_SCALAR-gated (§8); storage of
  `toolName` must remain gated by the caller, which the probe does (`safeString(event.tool)`).
- `argBytes` is the structural serializer's UTF-8 byte integer with `undefined → 0`,
  `null → 4`, non-finite number → 4, invalid structures → no weight.
- Upper bound `4096 + 1_048_576 + 16 = 1_052_688`, well inside `Number.MAX_SAFE_INTEGER`.
- `TextEncoder` semantics verified directly: ASCII 1 byte, `é` 2, `中` 3, `😀` 4,
  lone surrogate 3 (normalised to U+FFFD). JSON escaping adds bytes, e.g. `"\n"` → 4 bytes,
  `"\u0000"` → 8 bytes, `"\ud800"` → 8 bytes (well-formed JSON.stringify).

**Verified fixture constants:** `WIDTH=16`, `MAX_NAME_BYTES=4096`, `MAX_ARG_BYTES=1<<20`,
`MAX_DEPTH=32` — exact match to plan §9.

**VERIFIED implementable** for canonical byte counting, depth cap, type rejection,
determinism and privacy projection. **DEFECT F1 (blocking for a faithful 1 MiB budget):**
the fixture's byte budget double-counts (see Findings).

## 2. Test coverage and exact results

File: `test/gate1-serialization.test.ts` (new, Agent B-owned).
Runner: `node --test test/gate1-serialization.test.ts`.

| Group | Tests | Pass | Fail | Coverage |
|---|---:|---:|---:|---|
| Formula / constants / UTF-8 | 6 | 6 | 0 | constants, TextEncoder widths, max-weight integer, formula across cases, uncapped raw name bytes, one-arg signature mismatch |
| Primitives, strings, containers | 6 | 6 | 0 | all primitives incl. non-finite and `-0`, unicode/escapes/lone surrogate, empty containers, nested objects/arrays vs local canonical reference, sorted-key determinism, array order, 100-repeat stability |
| Invalid inputs / no user code | 9 | 9 | 0 | BigInt, Symbol, function, Map, Set (top-level + nested), circular array/object, getter spy, `toJSON` spy, class/prototype spy, null-prototype object, sparse array |
| Caps | 3 | 2 | 1 | depth cap at `MAX_DEPTH`, exact 1 MiB flat-string boundary, 22 KB nested-object budget regression (**fails**) |
| Privacy boundary | 6 | 6 | 0 | sentinel scan, console/stdout/stderr spy, export-surface check, Proxy `get` trap spy, throwing-trap fail-closed, invalid-name enum |
| **Total** | **30** | **29** | **1** | |

**Exact command output:** `ℹ tests 30`, `ℹ pass 29`, `ℹ fail 1`, `ℹ skipped 0`, `ℹ todo 0`.
The single failing test is `REGRESSION: budget must count canonical bytes once (22 KB under 1 MiB cap)`.

**Typecheck:** `npx tsc --noEmit` → **PASS** (exit 0, no diagnostics).

Additional observed fixture behaviours (all asserted where safe):

- `null → 4`, `undefined → 0`, `NaN`/`±Infinity → 4`, `true → 4`, `false → 5`.
- `{}` and `[] → 2`; `"abc" → 5`; `"é中😀" → 11`; nested `{b:2,a:[1,"x",null]} → 24`.
- Depth chain of 32 accepted, 33 rejected; no throw on cycles or hostile proxies.
- 2000-key object has 22,891 canonical bytes but is rejected (F1).
- Failure results carry `bytes:0` and reason `"arg_serialization_failed"` or `"name_invalid"`;
  on argument failure `nameBytes` may still be present (an integer), which is safe.

## 3. Privacy audit — can raw content leak?

**Boundary rules (explicit):**

1. **Input lifetime:** `execute.before.input` is measured once and never stored. The serializer
   retains no module-level reference; its exported surface is constants + one function.
2. **Output shape:** only `{bytes:int, ok:bool, reason?:enum, nameBytes?:int, argBytes?:int}`
   leaves the boundary. Tests assert an exact allowed-key set and integer/enum types.
3. **Reason enum:** closed set `{"arg_serialization_failed","name_invalid"}`, matching
   `/^[a-z][a-z0-9_]*$/`. No value from the input is interpolated into a reason.
4. **Error paths:** hostile proxies that throw are caught; only the enum reason survives,
   never `error.message` (consistent with plan §16 and the probe's `error.name` discipline).
5. **Logging:** tests spy on `console.log/error/warn/info/debug` and both process write
   streams during measurement; zero writes were observed.
6. **Fixtures / test output:** only synthetic sentinels (`GATE1_SENTINEL_arg_secret_9f3c2a`)
   are used; assertions compare integers, booleans and enum tokens, never raw objects, so
   test failure output cannot print argument content. The probe log records `inputKind`
   (typeof only), integer byte fields and SAFE_SCALAR-gated identifiers/enums.
7. **Names:** raw name bytes may contribute weight even when the name is unsafe, but the
   stored `toolName` must stay SAFE_SCALAR-gated. Verified that measurement with an unsafe
   name returns no name string in its result.

**Residual risks / limitations:**

- **R1 (low, UNVERIFIED):** structural introspection calls `Object.getPrototypeOf`,
  `ownKeys` and `getOwnPropertyDescriptor`, so a hostile **Proxy** input can execute trap
  code. Property *reads* (`get`) never occur, and decoded JSON objects are not proxies, but
  "invokes no user code" is only true for methods/getters, not for Proxy traps. Runtime
  input shape is unverified (§4).
- **R2 (low):** JSON.stringify well-formed escaping of lone surrogates means the byte count
  reflects the escaped form, not raw UTF-16 input. This is a proxy metric, not a tokenizer,
  so acceptable, but it must not be described as exact wire bytes.
- **R3 (low):** symbol-keyed own properties are ignored by `Object.keys` and therefore do
  not contribute bytes (under-count only, no leak). Not pinned by the plan.
- **R4 (informational):** exact canonical formatting (separators, `undefined` object values,
  array holes) is not specified in §9. Tests use a local canonical reference consistent
  with the fixture; byte parity with any future production serializer is **UNVERIFIED**.

**Verdict:** no raw argument/serialized-string/error-content leak was found through the
serializer's result, logs, exported surface or test output. Privacy boundary holds for the
fixture under the rules above.

## 4. Runtime representation of `execute.before.input`

- Pinned `ToolHooks["execute.before"].input: unknown` (mutable) at
  `@opencode/plugin/dist/promise/tool.d.ts:44`.
- `@opencode/schema/dist/tool.d.ts:8` notes that even `Freeform`'s wire string encoding
  still delivers **the object** to execution; `:53,96` show `execute` receives the
  decoded `InputValue<S>`, not the raw JSON text.
- `test/fixtures/fake-model-server.mjs:89` emits `arguments: JSON.stringify({ command })`,
  and the Phase 2A hook marker `docs/smoke-test.md:63-69` confirms the call fires — but the
  observer never recorded `typeof event.input`, so no direct runtime observation exists.

**Conclusion:** the decoded-object reading makes the methodology **implementable in
principle** (no raw JSON parse needed, structural traversal is meaningful). It is
**UNVERIFIED at runtime**: no Gate 1 log yet exists (`docs/*gate1*`, `.smoke/*gate1*` absent
at the time of this audit). The probe records `inputKind`, which is a necessary but not
sufficient check; to close this, Gate 1 evidence must show `inputKind` for a real native
call and confirm it is `"object"` rather than `"string"`. If runtime `input` turns out to
be a JSON string, the proxy would count the string literal's bytes (quote/escape overhead)
and the methodology would be **limited** — still an estimate, but no longer representative
of argument structure. This must remain marked UNVERIFIED until that log is recorded.

## 5. Findings

- **F1 — HIGH (fixture defect, test failure).** Byte budget is double-counted. In
  `serializer.ts`, leaf cases call `add(budget, bytes)` and containers then call
  `add(budget, bytes)` again with cumulative partial totals (`serializer.ts:49-50,53,57,76,93`).
  A 2000-key object with **22,891 canonical bytes** (2.2% of the 1 MiB cap) is rejected as
  `arg_serialization_failed`; cost grows roughly quadratically with key count. Fix: add each
  node's final byte length to the accumulator exactly once (post-order), then check the cap
  once at the top. Flattened single-string arguments are unaffected (verified at exactly
  1,048,576 bytes accepted and 1,048,577 rejected).
- **F2 — MEDIUM (contract mismatch).** The audit brief specified `measureWeight(input)`;
  the fixture exports `measureWeight(name, input)` and returns extra `nameBytes`/`argBytes`.
  A one-argument call with an object input yields `name_invalid`. Downstream callers must use
  the two-argument form (the main probe does). Documented by a dedicated passing test.
- **F3 — LOW (documented residual risk).** Proxy introspection traps execute user code
  (R1). No property read trap fires; decoded JSON inputs are expected not to be proxies.
- **F4 — LOW (UNVERIFIED).** Canonical serialization details are not pinned by the plan;
  byte parity with a future production serializer is not established by this audit.
- **F5 — INFO.** Cycle rejection is implemented via stack overflow caught by the outer
  `try/catch` (no explicit visited set). It is fail-closed and does not throw, but a deeply
  cyclic adversarial input can consume stack before rejection; an explicit cycle set is
  more robust.

## 6. Commands and reproducibility

```sh
cd <project>
npx tsc --noEmit
node --test test/gate1-serialization.test.ts
```

No global config, dependency, commit or unrelated file was modified. Gate 1 runtime
probe execution and `docs/api-verification.md` updates remain the main agent's ownership.
