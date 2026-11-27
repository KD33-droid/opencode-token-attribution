# Phase 4B report — P0 Attribution Integrity Remediation

## 1. Executive summary

Phase 4B remediated the five confirmed P0 attribution-integrity defects from Phase 4A. Gate 4B-0 froze a Nemotron-reviewed contract before any source change; Gate 4B-1 implemented the five fixes with dedicated regressions; Gate 4B-2 verified typecheck, 356 unit tests and all 11 credential-free runtime regression scripts. All five original reproductions were re-run and now pass. Scope remained limited to the five P0 defects and changes strictly necessary to implement and test them.

## 2. Baseline and preflight verification

- Git: branch `master`, no commits; all project files untracked at baseline.
- OpenCode `v2.4.1`; `@opencode/plugin@2.4.1`; TypeScript 5.9.3; `@types/node` 24.19.2.
- `npm run typecheck` PASS; `npm test` **316/316 PASS** at baseline.
- Global config mtime unchanged; no credentials, new dependencies or commits.
- Baseline reproductions (all confirmed before implementation): P0-01 `output:100` retained after conflict; P0-02 native/high -> `{sourceClass:"unresolved", minConfidence:"high", allocated:20}`; P0-03 higher-seq `99` discarded; P0-04 terminal call deleted by age cap; P0-05 `[] .every(...)` -> `final`.

## 3. Gate 4B-0 results

- Read the Phase 4A plan, Phase 3D/3E reports, methodology, API verification and all five P0 source sites.
- Four contract agents produced independent proposals (ledger, rollup, tool lifecycle, snapshot finality).
- Contract frozen in `docs/phase-4b-contract.md`. First Nemotron review flagged that current code did not yet satisfy the target; on clarification (the contract is the remediation target, not a description of current code) the reviewer returned **GATE 4B-0: PASS** and authorized implementation.
- Methodology changes were made explicitly (§3.3 supersession/conflict matrix; §6 Code Mode ineligibility; §8 MCP-only rollup), not silently.

## 4. Contract decisions

1. **Ledger:** authority is `durable.seq` only within the same `aggregateID`; `created` is never authority. Six-case C1–C6 matrix; conflicted steps quarantined as `unavailable`, excluded from allocation, reported via `listConflictedSteps()`; higher seq resolves conflicts.
2. **Rollup:** only four MCP classes contribute; filter before dedupe; preserve `sourceClass`; `unresolved:true` iff `mcp_unresolved`; unresolved confidence capped at `low`; non-MCP calls omitted from `mcpRollups` but retained per-call.
3. **Tools:** age cap applies only to open, non-finalized calls against a bounded per-session reference; terminal records retained until explicit capacity eviction; capacity eviction emits an explicit `evicted` record with separate counter; `expired` becomes age-only.
4. **Snapshot:** pure `buildAttributionSnapshot()`; status `final|incomplete|unavailable`; `schemaVersion:2`; closed reason codes; explicit diagnostics; reconciliation diagnostic-only; one cumulative correction definition; no timestamp completeness.
5. Ownership: Agents A–D owned disjoint modules; main owned shared types, plugin integration, runtime scripts, docs and verification.

## 5. Original defect reproductions (post-fix)

| Finding | Post-fix observation |
|---|---|
| P0-01 | `listMeasuredSteps()` excludes conflicted steps; equal-seq conflict yields 0 measured steps and 1 `listConflictedSteps()` entry. |
| P0-02 | Native identity stays `sourceClass:"native"`; `rollupMcpScoped([...native...])` returns `[]`. |
| P0-03 | seq2=100 then seq3=99 yields measured `output:99`, `conflicts:0`, `corrections:1`; reverse arrival stays 99 with `lower_seq_stale_ignored`. |
| P0-04 | Completed call at `created=0` survives a later `created=1000` event (`maxAgeMs:100`); `expired:0`, `evicted:0`. |
| P0-05 | Empty snapshot with no terminal evidence now returns `status:"unavailable"`, reason `zero_steps_no_terminal_evidence`. |

## 6. Remediation for F4A-P0-01

`src/ledger/state.ts` adds bounded conflict artifacts (`MAX_CONFLICT_ARTIFACTS=16`) with both content-free fingerprints; `src/ledger/types.ts` adds `ConflictedStepView` and `Ledger.listConflictedSteps()`; `src/ledger/ledger.ts` implements conflict quarantine: token/cost become a single `unavailable` label, emitted step records omit token/cost fields, `listMeasuredSteps()` excludes conflicts and unavailable labels. Conflicted steps get no allocation row, no clamping and no redistribution; a later authoritative supersede clears the conflict and re-admits the step. The plugin logs `kind:"unavailable_step"` records and the snapshot exposes `unavailableSteps`. Reconciliation keeps conflicted primaries `unavailable` with an indeterminate residual.

## 7. Remediation for F4A-P0-02

`src/mcp/types.ts` adds `MCP_IDENTITY_CLASSES`, `McpIdentityClass` and `isMcpIdentityClass()`. Both `rollupMcpScoped()` and the deprecated `rollupMcp()` skip non-MCP classes **before** consuming a dedupe slot, fail closed on malformed identity, preserve the real `sourceClass`, set `unresolved` only for `mcp_unresolved`, and cap unresolved `minConfidence` at `low`. `src/mcp/index.ts` exports the scoped helper. The pure snapshot builder applies the same closed-class filter before calling `rollupMcpScoped()` (defense in depth). Methodology §6 and §8 were corrected explicitly.

## 8. Remediation for F4A-P0-03

`handleStepEnded()` now computes `seqAuthority()` only when both durables exist and share `aggregateID`. C1 replay advances durable without a correction; C2 higher-seq well-formed usage supersedes and emits `higher_seq_supersede`; C3 lower-seq is stale-ignored with `lower_seq_stale_ignored` (arrival-order independent); C4 equal-seq conflicts (`equal_seq`); C5 incomparable durables conflict (`unknown_seq`/`cross_aggregate`); C6 higher-seq malformed usage supersedes to `unavailable` (`higher_seq_usage_absent`) instead of retaining stale measured data. Superseded usage is the sole reconciliation addend; replay does not double count.

## 9. Remediation for F4A-P0-04

`src/tools/correlator.ts` replaces the global reference clock with a bounded per-session map; `checkAge()` skips terminal (`isTerminal`, including `INTERRUPTED`) and finalized calls. Capacity eviction is separated from age expiry: it deletes the record, preserves lifecycle/semantic outcome, emits `EVICTED:call_cap_eviction`, sets `evicted:true`, increments a new `evicted` counter, and feeds finality. `expired` now counts age-only removals. `src/tools/types.ts` documents both paths; stale comments were corrected.

## 10. Remediation for F4A-P0-05

New pure `src/report/snapshot.ts` computes `classifyFinality()` and `buildAttributionSnapshot()` from explicit signals: collection errors/abort, overlapping evictions/drops, conflicts, allocation statuses, fallback availability, cleanup failures and zero-step evidence. Status is `final|incomplete|unavailable`; `schemaVersion:2`; closed `finalityReasons`; diagnostics for collection/evictions/dropped/reconciliation/cleanup/assistant-fallback. `correctionCount` uses one cumulative source (tool correlator), `conflictCount` includes ledger conflicts, and `evictionCount` is explicit. The plugin was reduced to gathering signals and cleanup ordering: `collector.stop` → hook dispose → consumer join → registry refresh → assistant fallback → `correlator.stop` → `ledger.stop` → reconciliation → `finalizeAttribution`.

## 11. Test coverage and evidence

- Baseline suite: 316 tests. After remediation: **356 tests, 356 passed, 0 failed**.
- New test files: `test/phase4-p0-02-rollup-classification.test.ts` (8 cases), `test/phase4-p0-04.test.ts` (6 cases), `test/phase4-p0-05-snapshot-finality.test.ts` (14 cases).
- Updated: `test/ledger-core.test.ts` (bug-encoding higher-seq test rewritten + 9 regressions), `test/ledger-reconcile.test.ts` (2 regressions), `test/mcp-rollup-scoped.test.ts`, `test/mcp-collision.test.ts`, `test/tools-lifecycle.test.ts`.
- All regressions reproduce the original failure scenario, not just a happy path.

## 12. Runtime verification results

All 11 credential-free scripts exit 0: `validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, `validate-phase3d-gate1.sh`, `validate-phase3d.sh`, `validate-phase3e-codemode.sh`, `validate-phase3e-mcp.sh`, `validate-phase3e-multi.sh`, `validate-phase3e.sh`, `validate-phase3e-subagent.sh`, `validate-usage-ledger.sh`, `validate-usage-probe.sh`.
`validate-phase3d.sh` was updated because its old assertion required an MCP rollup for a native tool — exactly the P0-02 defect. It now asserts that any emitted rollup carries a genuine MCP class and never `unresolved/high`. No runtime claim is made for scenarios covered only by unit fixtures.

## 13. Conservation verification

`src/allocation/engine.ts` was not changed. Runtime scripts assert `allocated + unallocated == output` and snapshot `unattributedOutput == allocation.unallocated`. Unit tests assert conservation for included steps; conflicted steps are excluded and reported as unavailable rather than assigned an invented number. Reconciliation remains diagnostic-only and never redistributes.

## 14. Snapshot finality semantics

- `final`: all inputs complete and consistent, including a legitimately empty session with observed allowlisted terminal evidence and no hard signals.
- `incomplete`: attribution produced but any hard signal fired; partial rows retained and labeled.
- `unavailable`: no authoritative measured step (and no legitimate-empty evidence) or every allocation unavailable.
- No `Date.now()`, `at`, ordinal or wall-clock value is used as completeness evidence; reasons are closed, content-free codes.

## 15. Privacy review

New records carry only IDs, enums, finite numbers and closed reason codes. Conflict artifacts store numeric fingerprints and SourceRefs, never prompts, arguments, results, errors, paths or credentials. Error kind names are normalized to alphanumeric class names only. Runtime scripts retain sentinel/path privacy scans and temp HOME isolation; global config untouched.

## 16. Reviewer findings and adjudication

NVIDIA Nemotron 3.5 Lightning Free reviewed every remediation, regression, the runtime evidence and the contract-freeze decisions with source-level checks (`docs/phase-4b-contract.md`, all changed modules, new tests and runtime scripts). Its verdict: **`PHASE 4B ACCEPTED`**.

| Area | Reviewer result | Evidence | Adjudication |
|---|---|---|---|
| F4A-P0-01/03 ledger C1–C6 | CONFIRMED | `src/ledger/ledger.ts:514-593`; `listMeasuredSteps()` exclusion `:1057-1081`; bounded artifacts `MAX_CONFLICT_ARTIFACTS=16` in `src/ledger/state.ts:31` | ACCEPT; no conservation violation, no timestamp authority |
| F4A-P0-02 rollup | CONFIRMED | filter before dedupe in `src/mcp/rollup-scoped.ts:76` and `src/mcp/resolver.ts:469`; source class preserved; `unresolved:true` iff `mcp_unresolved`; confidence cap `:125` | ACCEPT; native tokens cannot reach `mcpRollups` |
| F4A-P0-04 tools | CONFIRMED | `checkAge()` `src/tools/correlator.ts:533` skips terminal + finalized; per-session map `:101`; capacity eviction `:439` with preserved lifecycle, `evicted:true`, `EVICTED:call_cap_eviction`, separate counter | ACCEPT; reviewer judged `note()`-driven confidence lowering on eviction acceptable conservative degradation |
| F4A-P0-05 snapshot | CONFIRMED | `buildAttributionSnapshot()` `src/report/snapshot.ts:295`; pure signals only; empty => `unavailable` (test -09); counts single-defined (test -16); deterministic (test -14); `schemaVersion:2` | ACCEPT; no contradictory state |
| Integration / scope / privacy / regressions | CONFIRMED | cleanup order, reconciliation rows, `unavailable_step` logging, no new dependencies/config/commits, no raw content; 356/356 tests and 11/11 runtime scripts | ACCEPT; no overstated evidence |

No reviewer finding was rejected or downgraded. The only judgment call — eviction lowering a call's confidence — was explicitly classified as conservative degradation accompanying an explicit loss signal, and is disclosed in §17 rather than presented as a contract violation.

## 17. Remaining risks

- Capacity-eviction confidence: `note()` lowers an evicted record's confidence to `low`; this is conservative degradation accompanying an explicit loss signal, not a preservation claim. Documented rather than hidden.
- Rank-2 vs rank-2 ties remain arrival-order dependent (Phase 4A P1 scope).
- Collector dedup eviction counters are not yet exposed (`collectorEphemeral` is 0); P1 scope.
- Live duplicate/reordered delivery, SIGKILL cleanup, L0/high MCP confirmation and provider-parallel scheduling remain runtime-unverified and are documented as limitations.
- Cross-session MCP rollup pooling and rollup dedupe authority remain deferred P1 items.

## 18. Deferred P1 items

Unbounded dedup/plugin sets, arrival-order prompt terminals, retry promptless steps, cancelled queue head, eviction tombstones, duplicate-start state merge, cross-session rollup scoping, rollup dedupe authority, `at` semantics, confidence vocabulary unification, `session.generate`, report value labels, duplicate-callID allocation rows, bucket-wise residual alarms, cleanup idempotence, and stale top-level docs.

## 19. Files changed

- `src/ledger/state.ts`, `src/ledger/types.ts`, `src/ledger/ledger.ts`, `src/ledger/index.ts`
- `src/mcp/types.ts`, `src/mcp/resolver.ts`, `src/mcp/rollup-scoped.ts`, `src/mcp/index.ts`
- `src/tools/types.ts`, `src/tools/correlator.ts`
- `src/report/types.ts`, `src/report/index.ts`, `src/report/snapshot.ts` (new)
- `plugins/token-attribution-correlator/index.ts`
- `docs/attribution-methodology.md`, `docs/phase-4b-contract.md` (new), `docs/phase-4b-report.md` (new)
- Tests: `test/ledger-core.test.ts`, `test/ledger-reconcile.test.ts`, `test/mcp-rollup-scoped.test.ts`, `test/mcp-collision.test.ts`, `test/tools-lifecycle.test.ts`, `test/phase4-p0-02-rollup-classification.test.ts` (new), `test/phase4-p0-04.test.ts` (new), `test/phase4-p0-05-snapshot-finality.test.ts` (new)
- Runtime: `test/validate-phase3d.sh` (MCP-only rollup assertion corrected)

## 20. Final decision

**PHASE 4B ACCEPTED.**

All five P0 defects are remediated, each covered by a dedicated regression that reproduces the original failure scenario. `npm run typecheck` passes, `npm test` is 356/356, and all 11 Phase 3A–3E runtime regression scripts exit 0. Independent Nemotron review confirmed every remediation and recommended acceptance with no rejected or downgraded findings. No commits, new dependencies, global configuration changes or banned scope were introduced.
