# Phase 4B Gate 4B-0 — Remediation Contract (frozen pending review)

**Mode:** Build. **Phase:** Gate 4B-0 contract freeze. No implementation until Nemotron reviews this document.
Baseline: OpenCode v2.4.1; `@opencode/plugin@2.4.1`; typecheck PASS; `npm test` 316/316 PASS; git no commits; global config unchanged.

All five P0 defects were reproduced read-only on the current baseline:
- P0-01: `listMeasuredSteps()` returned `output:100` after a conflicting seq3 `output:99`.
- P0-02: native/high identity produced `{sourceClass:"unresolved", minConfidence:"high", allocated:20}`.
- P0-03: higher-seq corrected value `99` was discarded; stale `100` retained.
- P0-04: completed call at `created=0` disappeared after unrelated `created=1000` with `maxAgeMs=100`.
- P0-05: `[].every(...)` is `true`, so zero-step snapshots could be `final`.

---

## 1. Ledger conflict and supersession (P0-01, P0-03)

Authority is `durable.seq` **only within the same `aggregateID`**. `event.created` and `timeCompleted` are never authority. Rank authority remains rank1 (`step.ended`) > rank2 (finalized assistant message) > rank3 (`step.failed`); rank1 always supersedes rank2.

Authority matrix for two rank1 records with the same `(sessionID, assistantMessageID)`:
1. **Identical fingerprint:** no state change; advance stored `durable` if seq higher; no correction.
2. **Higher seq, same aggregate, differing fingerprint, well-formed:** supersede tokens/cost, clear unresolved conflict artifacts, emit a `step` record with new values plus additive `correction` `status:"higher_seq_supersede"`, `state.corrections += 1`.
3. **Lower seq, same aggregate, differing fingerprint:** stale-ignore; retain highest-seq value; emit additive `correction` `status:"lower_seq_stale_ignored"`; no conflict. This makes outcome arrival-order independent.
4. **Equal seq, same aggregate, differing fingerprint:** conflict/quarantine; keep candidate; `status:"conflict"`, `reason:"first_authoritative_retained"`, `basis:"equal_seq"`, `state.conflicts += 1`.
5. **Incomparable** (missing durable, different aggregate): conflict/quarantine with `basis:"unknown_seq"|"cross_aggregate"`; never cross-aggregate seq comparison.
6. **Higher seq but malformed usage:** supersede to `unavailable` with `reason:"higher_seq_usage_absent"`; never keep stale measurement as final.

Conflict representation:
- Conflicted step's `tokens`/`costUSD` become `unavailable` (single label per number); no `measured` label on a conflicted value.
- Store bounded content-free conflict artifacts (SourceRef, durable, fingerprint, authority basis, at).
- `listMeasuredSteps()` excludes conflicted/unavailable steps (defense in depth).
- Add `Ledger.listConflictedSteps(): ConflictedStepView[]`; plugin emits `kind:"unavailable_step"` records and snapshot includes `unavailableSteps`.
- No clamping, redistribution, or fabricated value for excluded steps.
- `reconcile()` continues to mark conflicted primaries `unavailable`; superseded value is the sole additive in `P`.
- `conflictCount` = ledger conflicts + tool conflicts (single definition).
- Existing `ledger-core.test.ts` higher-seq-vs-first-retained test encodes the bug and must be rewritten.

## 2. Rollup classification (P0-02)

Only four MCP source classes may contribute to MCP rollups: `mcp_resolved|mcp_probable|mcp_inferred|mcp_unresolved`. The filter runs **before** dedupe so non-MCP rows cannot consume a dedupe slot. Non-MCP classes (`native`, `native_subagent`, `codemode_container`, `custom_namespaced`, `nested`, `unknown_tool_failed`, generic `unresolved`) are omitted entirely from `mcpRollups`; their per-call records remain in `measuredSteps[].toolCalls[]` with real class and allocation.

`sourceClass` is authoritative and preserved verbatim in rollup output. Generic `"unresolved"` is never emitted. `unresolved:true` iff `sourceClass === "mcp_unresolved"`. `minConfidence` is the ordinal minimum over MCP contributors; an `mcp_unresolved` bucket is capped at `low` — `unresolved/high` is forbidden. Determinism and `(sessionID,callID)` dedupe remain unchanged. Cross-session server pooling is explicitly deferred to F4A-P1-10; P0 does not change grouping.

Both `rollupMcpScoped()` and the public `rollupMcp()` receive the same class filter and confidence cap. The plugin filters rollup inputs by MCP class as defense in depth. Methodology line 115 (stale claim that nested calls are allocation targets for MCP rollup) is corrected explicitly: nested calls are ineligible and excluded from allocation and rollups.

## 3. Tool lifecycle retention (P0-04)

Age cap applies only to open, non-finalized calls. Use existing `isTerminal()` (includes `INTERRUPTED`) and skip `finalized` records. Age reference becomes per-session (`referenceCreatedBySession`), advanced from event `created` keyed by sessionID and from hook `created` where available; strict `>` boundary; no timestamp enters lifecycle authority.

Terminal calls remain in `state.calls` until explicit capacity eviction — no unlimited terminal store. Capacity eviction uses existing LRU `touch` victim, deletes the record, **preserves** lifecycle/semantic outcome/confidence, sets `evicted:true`, reason suffix `;EVICTED:call_cap_eviction`, evidence `evicted`/`call_cap_eviction`, increments new cumulative counter `snapshot().evicted`, emits one record via `emitTool()`. `expired` becomes age-only; `evicted` becomes capacity-only. Both counters feed P0-05 finality. `finalize()` unchanged. Explicit regression: completed call at created=0 survives later created=1000 with maxAgeMs=100.

## 4. Snapshot finality (P0-05)

Replace `status = results.every(final) ? final : provisional` with a pure builder:
`buildAttributionSnapshot(input): ToolAttributionSnapshot` in `src/report/snapshot.ts`; plugin becomes a thin adapter. Status enum becomes `final | incomplete | unavailable` (remove `provisional`). `schemaVersion` bumps to **2** because diagnostic fields and `unavailableSteps` are required.

Status rules (no timestamps, no `at` sorting):
- `unavailable`: no authoritative measured step and no explicit terminal evidence of a legitimate empty session, or all allocations unavailable.
- `incomplete`: attribution produced but any hard signal fired (collection error, unexpected abort/consumer error, overlapping eviction/drop, conflicted step/call, allocation incomplete, assistant fallback unavailable for a step with calls, cleanup stage failure, rollup classification conflict, or any tool `evicted`/`expired` loss overlapping attribution).
- `final`: all inputs complete/consistent, including a legitimately empty session with observed terminal evidence (`session.idle`/`execution.*`) and no hard signals.
- `legitimate_empty_session` is informational only.

Reason codes are closed, content-free: `collection_error`, `stream_abort`, `consumer_error`, `ephemeral_eviction_overlap`, `tool_call_capacity_eviction`, `tool_call_age_expiry`, `ledger_step_eviction_overlap`, `dropped_event`, `step_conflict`, `call_conflict`, `higher_seq_supersede_unresolved`, `allocation_incomplete`, `allocation_unavailable`, `assistant_fallback_unavailable`, `cleanup_incomplete`, `rollup_classification_conflict`, `zero_steps_no_terminal_evidence`, `legitimate_empty_session`.

Snapshot diagnostics: `collection` (errors/errorKinds/abort/consumerTermination), `evictions` (collector/tool/ledger counts + overlap flag), `dropped` (unknown/malformed/droppedCalls/droppedSteps), `reconciliation` (verdict counts + alarm sessions), `cleanup` (completed/failedStages), `assistantFallback` (attempted/available/unavailable sessions), `unavailableSteps`, `finalityReasons`. Reconciliation remains diagnostic-only (does not by itself change status). `correctionCount` = one cumulative tool-correlator count (no double add). `conflictCount` includes ledger conflicts.

## 5. Cross-cutting and ownership

- `src/allocation/engine.ts` math is unchanged; conservation for included steps remains `allocated + unallocated == output`.
- No external telemetry, pricing, tokenizer, durable DB, UI, global config, dependencies, or commits.
- File ownership during remediation: Agent A owns `src/ledger/**` + ledger tests; Agent B owns `src/mcp/{types,resolver,rollup-scoped,index}.ts` + rollup tests; Agent C owns `src/tools/**` + tool tests; Agent D owns new `src/report/snapshot.ts` + snapshot-builder tests; main owns `src/report/types.ts`, `src/report/index.ts`, plugin integration, runtime scripts, docs and final verification. No overlapping edits.
- Gate order: contract review (4B-0) → P0 fixes + regressions (4B-1) → full verification/Nemotron audit (4B-2) → report/decision (4B-3). No P0 fix may be claimed complete without its regression and cross-integration check.
- Stale methodology text will be corrected explicitly after review, not silently.

## 6. Deferred (not in this phase)

P1 backlog: unbounded dedup/plugin sets, arrival-order prompt terminals, retry promptless, queue cancellation, eviction tombstones, duplicate-start state merge, cross-session rollup scoping, rollup dedupe authority, `at` semantics, confidence vocab, `session.generate`, finalization seam (partly pulled forward), report labels, duplicate-call rows, bucket residuals, cleanup idempotence. These remain documented risks; only changes strictly required for P0 are in scope.
