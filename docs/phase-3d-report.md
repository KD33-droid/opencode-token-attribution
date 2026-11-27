# Phase 3D completion report — Tool/MCP Attribution & Estimated Token Allocation

**Status:** complete. **Mode:** Build. **Target:** OpenCode v2.4.1, `@opencode/plugin@2.4.1`.
Authoritative plan: `<plan-dir>/phase-3d-plan.md`. Gate 1 report: `docs/phase-3d-gate1-report.md` (CONDITIONAL, approved with restrictions).

---

## 1. Stage-by-stage implementation summary

- **3D-A Tool lifecycle:** pure correlator in `src/tools/*` — strict hook projection, native-ID merge, lifecycle states, conflicts/corrections, retry metadata, bounded expiry, read-only `listCalls()` added at integration time.
- **3D-B MCP identity:** pure resolver in `src/mcp/*` — L0–L4 evidence ladder, canonical `(rawServerName, normalizedTool)` identity, two name forms, collisions/unresolved as first-class, rollup with min confidence.
- **3D-C Allocation:** pure engine in `src/allocation/*` — corrected structural serializer, nominal-weight largest remainder, exact conservation, deterministic tie-break, zero/invalid/overflow/unavailable handling.
- **3D-D Ledger integration:** read-only `listMeasuredSteps()` added to Phase 3C ledger; plugin finalizes allocations only at cleanup/flush and writes derived records to a separate attribution log.
- **3D-E Reporting data model:** `src/report/types.ts` defines measured steps, estimated/unavailable allocations, MCP rollups, conservation and limitations — no UI, dashboard or exporter.
- **3D-F Runtime validation:** isolated `test/validate-phase3d.sh` plus static config/script tests; all prior runtime scripts re-run as regressions.

## 2. Tool lifecycle attribution model

Identity: `(sessionID, assistantMessageID, callID)` from native hook/durable IDs only. States: `BEFORE_ONLY`, `RUNNING`, `COMPLETED_LIFECYCLE`, `FAILED_LIFECYCLE`, `UNKNOWN_TOOL_FAILED`, `MISSING_AFTER`, `INTERRUPTED`. Terminal precedence: `after.error > durable.failed > after.completed > durable.success`. Hook `status:"completed"` stays `lifecycle_completed_unknown`; non-zero exit compatibility retained. Duplicates are no-ops; conflicts and lower-seq observations emit additive corrections; retries add `attempt` metadata only and higher durable seq supersedes. State bounded (4096 calls default) with explicit `EXPIRED` corrections.

## 3. MCP identity methodology and evidence

L0 resolved (HIGH): unique namespace→server plus unique tool-list match. L1 probable (MEDIUM): unique server, no tool confirmation. L2 inferred (LOW–MEDIUM): prefix recompute unique. L3 unresolved: zero candidates (LOW) or collision (>1, NONE, sorted candidates, no winner). L4 unknown: missing/unsafe name or list failure. Canonical key is `${rawServerName}|${normalizedTool}`; normalized names are matching hints only. Native/custom/codemode-container/nested/subagent/unknown-tool-failed classes are distinct. Server status is availability, never identity or success. Rollups dedupe by callID, keep unresolved calls in a null-server bucket, and report `minConfidence`.

## 4. Allocation methodology and conservation

Only the producing step's measured `tokens.output` is eligible. Weight = capped raw tool-name UTF-8 bytes + structurally serialized argument bytes + 16; arguments are measured once at `execute.before` with no user-code invocation and discarded immediately. Ineligible nested Code Mode calls are not targets; eligible calls with unavailable weights receive nominal WIDTH whose share stays unallocated. Largest remainder distributes fractional units by frac-desc → callID-asc → ordinal-asc. Exact invariant: `sum(allocated) + unallocated == O` for every final result; no clamping or redistribution. Invalid output/overflow → `unavailable`; zero output → all zero/`final`; no eligible calls → `incomplete` with all output unallocated. All per-call and per-server token figures are `estimated` or `unavailable` — never `measured`. Cost allocation is `unavailable` in V1. Input/reasoning/cache buckets remain unattributed at tool level.

## 5. Finality, cleanup and late corrections

Gate 1 restriction enforced: `step.ended` exposes measured output but is **not** an all-calls barrier. The plugin allocates only in `finalizeAttribution()` during cleanup: it flushes open tool calls, lists all retained calls, builds per-step inputs from the ledger's authoritative measured steps, allocates, resolves MCP identities, computes rollups and writes a `ToolAttributionSnapshot`. No timestamp is used for completeness. Late durable lifecycle records already arrive as tool-correlator corrections and are included in the retained records flushed at cleanup.

## 6. Retry and attempt semantics

`session.retry.scheduled` adds attempt metadata only; no token counter changes. A retried `assistantMessageID` is a finality/usage scope with supersede-by-durable-seq, not an attempt key. Repeated callIDs allocate once to the first authoritative occurrence. Gate 1 retry evidence (four `step.started` sharing one `assistantMessageID`, attempts 2/3/4, only final attempt measured) is preserved; no per-attempt tokens are invented.

## 7. Code Mode and subagent accounting boundaries

Outer `execute` (`codemode:false`) is the sole allocation target for its step. Nested calls (`codemode:true`) are recorded with identity but `tokens:unavailable` (`nested_codemode_not_model_emitted`) and excluded from allocations and MCP token rollups. `parentCallID` is never fabricated. Subagent child sessions remain separate accounting domains; parent `subagent` call is allocated from parent output only; no parent/child token combination.

## 8. Privacy audit

No prompt text, tool arguments, serialized argument strings, tool results, error bodies/messages, paths, credentials, server config, native payloads or raw model responses are retained. Hook projector reads only allowlisted ID/enum fields; MCP resolver retains only SAFE_SCALAR-gated names and reason codes; serializer retains only integer bytes and closed reasons. Error logging uses `error.name` only. Runtime scans across attribution/correlator/ledger logs for sentinel, `NEVER_REVEAL`, `command`, `printf`, `Bearer`, `eyJ`, `sk-`, PEM headers, runtime paths and `metadata` are clean. Existing privacy projector/collector were not weakened.

## 9. Test results

- **Typecheck:** PASS (exit 0).
- **Unit tests:** 254 tests total, **254 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo** (includes 24 tool lifecycle, 37 MCP identity, 38 allocation, serializer, strict projector and static harness tests).
- **Fixture/integration:** allocation generated cases, collision tables, serializer edge cases, strict key-set tests, lifecycle fixtures — all pass.
- **Actual OpenCode runtime:** `./test/validate-phase3d.sh` → `PHASE3D_RUNTIME_VALIDATION_PASS` with `{"output":20,"allocated":20,"unallocated":0,"status":"final"}` and `snapshotStatus:"final"`.
- **Regressions:** `PHASE3D_GATE1_PROBE_PASS`, `USAGE_PROBE_VALIDATION_PASS`, `NATIVE_TOOL_HOOK_VALIDATION_PASS`, `CORRELATOR_RUNTIME_VALIDATION_PASS`, `USAGE_LEDGER_VALIDATION_PASS`.

## 10. Nemotron review and adjudication

Stage gate review: all three stages READY, no must-fix. Final audit: **PHASE 3D: ACCEPT**, no must-fix items. It confirmed Gate 1 restrictions, measured/estimated separation, lifecycle semantics, MCP ladder, allocation conservation, reporting boundary, plugin wiring, and honest test categorization. No disagreements remained.

## 11. Known limitations and runtime-unverified scenarios

- Live MCP namespace/effective-name behavior, MCP collisions, Code Mode nested hooks, subagent hooks, multi-tool/parallel uniqueness, `execute.after.status:"error"`, duplicate/reordered delivery, multi-location visibility and SIGKILL cleanup remain runtime-unverified; each has an explicit unresolved/ambiguous fallback and unit/integration coverage.
- Step↔assistant token equality remains fixture-scoped; rank-based mutual exclusion retained.
- v1 state is in-memory/session-local; no durable history or analytics store.
- No reporting UI/dashboard, pricing table, tokenizer or networked estimation.
- `input`, `reasoning` and `cache` buckets remain unattributed at tool level by design.

## 12. Files created and modified

**Created:** `src/tools/{types,hook,correlator,index}.ts`, `src/mcp/{types,resolver,index}.ts`, `src/allocation/{types,serializer,engine,index}.ts`, `src/report/{types,index}.ts`, `test/tools-*.test.ts`, `test/mcp-*.test.ts`, `test/allocation-*.test.ts`, `test/phase3d-runtime.test.ts`, `test/fixtures/opencode.phase3d.jsonc`, `test/validate-phase3d.sh`, this report.
**Modified:** `plugins/token-attribution-correlator/index.ts` (tool hooks + attribution integration), `src/ledger/{types,ledger,index}.ts` (read-only `listMeasuredSteps`), `src/tools/{types,correlator}.ts` (read-only `listCalls` added at integration), `AGENTS.md` (phase note).
**Unchanged:** observer plugin, Phase 3A collector/dedup/scalars, `package.json`, `tsconfig.json`, global config. No dependencies added, no commits.

## 13. Explicit remaining work

Phase 3E / future only: report model expansion and UI/dashboard, durable state, priced cost allocation, live MCP/Code Mode/subagent runtime probes, tokenizer-based estimation (requires separate approval). None of these were started.

## 14. Acceptance decision

**Phase 3D: ACCEPTED.** Typecheck, all tests, runtime validation, all regressions, privacy audit and independent review passed. No fabrications, no scope creep, no global config changes, no commits. Stop here; Phase 3E not started.
