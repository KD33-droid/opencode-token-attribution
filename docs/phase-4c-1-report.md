# Phase 4C-1 report — Frozen reliability remediations

**Status:** implementation complete; independently reviewed and ACCEPTED.
**Authority:** `docs/phase-4c-contract.md` (FROZEN, Nemotron-approved). Build only; no commit.

## 1. Executive summary

F4C-01 through F4C-05 were implemented according to the frozen contract. Bounded loss channels replace silent signal loss; snapshot finality now treats eviction, malformed authoritative usage, fallback failure, correlation degradation and termination errors honestly. Schema v2 is retained with two additive reason codes and optional diagnostics. All 415 unit tests, typecheck and 11 credential-free runtime scripts pass. Cross-finding regressions cover the contract's required combinations.

## 2. Baseline and preflight

- Git `master`, no commits; global config unchanged; OpenCode v2.4.1 / plugin v2.4.1 / TypeScript 5.9.3.
- Baseline typecheck PASS; `npm test` 356/356 PASS.
- Frozen contract read in full; disjoint ownership established before edits; no implementation was done during contract freeze.

## 3. Contract decisions honored

- F4C-01: evicted calls remain deleted from `listCalls()`; bounded `EvictionRecord` channel; tool losses hard without overlap; counter backstop; `ledger:stop_flush` benign; legacy `ledger:age_expiry` alias retained for the Phase 4B regression.
- F4C-02: additive `listUnavailableSteps()` superset; malformed-basis unavailable records with no token/cost magnitude; normalized malformed fingerprints; C1–C6 preserved.
- F4C-03: explicit call-site session identity; fail-closed conflicts; `seenAssistant` burned only after accepted finalized ingestion; bounded availability tracker; `assistant_fallback_unavailable` reused.
- F4C-04: bounded per-session correlation summary; gap metadata-only; builder-only confidence floor; `correlation_degraded` + `allocation_incomplete` reasons; no mutation of measured values.
- F4C-05: one-shot collector termination enum + `partialConsumption`; four-way plugin mapping; one-cause-one-code precedence; expected abort neither natural nor error.

## 4. F4C-01 implementation

New pure helper `src/tools/eviction-records.ts`: `createEvictionRecordStore()` (NUL-key dedupe, 64/session and 4096 global FIFO caps, sticky `truncated`) and `evictionFinalityReasons()` (tool-origin hard without overlap, `ledger:stop_flush` carve-out, seen-but-unretained session rule, unknown-basis fail-closed, counter backstop, deterministic sorted reasons). Snapshot builder composes it with retained-call IDs and `seenSessions()`; plugin `emitTool()`/`writeLedger()` feed the bounded store. No evicted call is restored to active rows; `maxCalls` unchanged.

## 5. F4C-02 implementation

`src/ledger/**`: additive `listUnavailableSteps()` (rank>=1, non-superseded, conflict-artifact or malformed basis; one record/step; 16/session and 64/global caps; deterministic sort) and `unavailableStepTotal()`. Malformed fingerprints in `handleStepEnded()` now match `usageFingerprint()`'s unavailable form, so identical malformed replays are no-ops rather than false C4 conflicts. `listMeasuredSteps()` and `listConflictedSteps()` semantics unchanged. Builder emits `authoritative_usage_unavailable` for malformed basis and `step_conflict` only for conflict basis.

## 6. F4C-03 implementation

`projectAssistantMessage(input, sessionID?)` uses the authoritative call-site ID and fails closed on conflicting identity; one-argument legacy behavior preserved. New `src/collect/fallback-availability.ts` provides collision-safe length-prefixed keys, 4096-key FIFO `seenAssistant`, 256-entry sorted session arrays, `needsFallback()` against rank-1 coverage, and `truncated`. Plugin passes the session ID explicitly, burns keys only after accepted finalized ingestion, resolves availability after flushes, and maps the helper snapshot directly into diagnostics.

## 7. F4C-04 implementation

`src/correlation/**`: factory-local bounded summary state with saturating counters (1024), capped affected step keys (32) and sessions (256), fixed six-key expiry-basis counts, and instrumentation at degrade/expiry/cancel/correction/terminal-downgrade sites. `src/correlation/summary-finality.ts` derives attributed-session reasons and applies the builder-only confidence floor. Plugin reads `correlator.snapshot().correlation` at finalize; builder floors `promptConfidence` to `low` and sets `promptBasis:"correlation_degraded"` without touching promptKey, tokens, allocation or conservation.

## 8. F4C-05 implementation

`Collector.termination()` returns a one-shot `{state, partialConsumption}`; `natural` is set only on observed `done`, `abort` on abort race/early stop, `error` on stream failure. Plugin maps collector state plus `consumerError` to the four-value `consumerTermination`, sets `abort` only for unexpected aborts, and exposes `partialConsumption`. Builder applies one-cause-one-code precedence (`consumer_error` wins over `collection_error`; no `stream_abort` from a consumer error). Expected cleanup abort is not a hard reason by itself.

## 9. Test coverage and evidence

- New dedicated files: `test/phase4c-f4c01-eviction-records.test.ts` (12), `test/phase4c-f4c02-malformed-step.test.ts` (10), `test/phase4c-f4c03-fallback.test.ts` (10), `test/phase4c-f4c04-correlation-summary.test.ts` (9), `test/phase4c-f4c05-termination.test.ts` (5), `test/phase4c-cross-finding.test.ts` (13). Total 59 new tests; baseline 356 → **415**.
- `npm run typecheck`: PASS. `npm test`: **415/415 PASS, 0 fail**.
- Cross-finding tests cover: eviction + terminal evidence; malformed + terminal evidence; fallback failure + tool calls; degradation + measured attribution; natural/zero-step; natural/incomplete; expected abort vs unexpected/consumer error; multiple simultaneous signals; cleanup failure + loss diagnostics; eviction trimming + counter backstop; malformed conflict/supersession; degraded stale high-confidence binding; termination reason-code dedupe.
- Original false-final reproductions re-run read-only post-fix: eviction → `unavailable`/`tool_call_capacity_eviction`; malformed step → `unavailable`/`authoritative_usage_unavailable`; natural empty → `final`/`legitimate_empty_session`; consumer error → `unavailable`/`consumer_error`.

## 10. Runtime evidence

All 11 credential-free scripts exit 0 under isolated environments: `validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, `validate-phase3d-gate1.sh`, `validate-phase3d.sh`, `validate-phase3e-codemode.sh`, `validate-phase3e-mcp.sh`, `validate-phase3e-multi.sh`, `validate-phase3e.sh`, `validate-phase3e-subagent.sh`, `validate-usage-ledger.sh`, `validate-usage-probe.sh`. No new runtime claim is made beyond these scripts; synthetic/mock-ctx coverage is labeled as such.

## 11. Conservation and schema

`src/allocation/engine.ts` unchanged. Every `assertSnapshotV2()` check passes: `schemaVersion:2`, 20-code closed union, unique sorted reasons, sorted diagnostics, disjoint measured/unavailable steps, MCP-only rollups, and `allocated + unallocated == measuredOutput`. Additive fields are optional; no schema bump.

## 12. Privacy and bounds

New records carry only safe-scalar IDs, closed codes, booleans and finite integers. Dedicated sentinel/path scans pass for every new module. Caps: eviction 64/session + 4096 global; unavailable steps 16/session + 64 total + 16 candidates; correlation 256 sessions + 32 step keys + 1024 saturation; fallback 4096 keys + 256 sessions; termination enum + boolean. No module-level mutable state introduced.

## 13. Documentation updates

`docs/attribution-methodology.md` gained section F4C.1. `<plan-dir>/phase-4c-plan.md` was updated for the 415-test count and Phase 4C-1 ownership. No Phase 4B contract or report was altered.

## 14. Reviewer findings and adjudication

NVIDIA Nemotron 3.5 Lightning Free independently reviewed the changed source, the frozen contract, the new tests, cross-finding integration, finality semantics, diagnostic bounds, privacy and schema v2 compatibility. All review areas returned **CONFIRMED** and all five findings returned **ACCEPT**: F4C-01 bounded eviction channel and counter backstop; F4C-02 unavailable-step visibility and fingerprint normalization; F4C-03 explicit fallback identity and bounded availability; F4C-04 bounded correlation summary with builder-only confidence floor; F4C-05 one-shot termination and one-cause-one-code precedence. The reviewer also confirmed deterministic sorted/deduped reasons, schema v2 with 20 codes and optional additive fields, conservation, no raw content, no unbounded state, no weakened existing assertions, no overstated runtime claims, and strict scope within the frozen contract. No finding was rejected, downgraded or left unresolved.

Reviewer verdict: **ACCEPT Phase 4C-1**.

## 15. Remaining risks

- Live runtime assumptions remain unverified: `Registration.dispose()` draining, host cleanup invocation, SIGKILL, real provider parallel scheduling, L0/high MCP confirmation, live duplicate/reordered delivery, `ctx.session.context()` message availability beyond pinned declarations.
- Deferred P1/P2 items unchanged: unbounded dedup/plugin sets, `MISSING_AFTER` finality, double-labeled loss metrics, cleanup idempotence, rollup dedupe authority, cross-session rollup pooling.
- Legacy alias `ledger:age_expiry` retained in the eviction basis allowlist to preserve a valid Phase 4B regression; documented as backward compatibility.

## 16. Files changed

- `src/report/types.ts`, `src/report/index.ts`, `src/report/snapshot.ts`
- `src/collect/types.ts`, `src/collect/index.ts`, `src/collect/collector.ts`, `src/collect/assistant-message.ts`, `src/collect/fallback-availability.ts` (new)
- `src/correlation/types.ts`, `src/correlation/index.ts`, `src/correlation/state.ts`, `src/correlation/correlator.ts`, `src/correlation/summary-finality.ts` (new)
- `src/ledger/types.ts`, `src/ledger/index.ts`, `src/ledger/state.ts`, `src/ledger/ledger.ts`
- `src/tools/index.ts`, `src/tools/eviction-records.ts` (new)
- `plugins/token-attribution-correlator/index.ts`
- Tests: six new `test/phase4c-*.test.ts` files plus `test/phase4c-contract-helper.ts`
- Docs: `docs/phase-4c-contract.md` (frozen at Gate 4C-0), `docs/phase-4c-1-report.md`, `docs/attribution-methodology.md`, plan updates
- No runtime scripts or fixtures modified.

## 17. Final decision

**PHASE 4C-1 ACCEPTED.** All five frozen findings are remediated, 59 dedicated/cross-finding tests pass (415/415 total), typecheck passes, all 11 runtime scripts pass, schema v2 remains valid, finality is honest under every tested loss scenario, and independent Nemotron review returned ACCEPT with no unresolved critical finding. No commit was made.

Stop here: no automatic progression to Phase 4C-2 through 4C-6.
