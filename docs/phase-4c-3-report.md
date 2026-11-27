# Phase 4C-3 report — Frozen contract implementation

**Status:** implementation and verification complete; final adjudication below. No reviewer was invoked, per explicit task configuration.
**Mode:** BUILD. Project: `<project>`. No commit.

## 1. Implementation summary

All frozen findings F-01…F-14 were addressed under `docs/phase-4c-3-contract.md`, `docs/phase-4c-3-plan.md`, `docs/phase-4c-3-test-catalog.md` and `docs/phase-4c-3-freeze-report.md`. Production changes were Main-owned; four agents implemented disjoint test partitions in parallel. All 103 frozen test IDs were implemented (92 agent + 10 Main + `4C-R-23` documentation), covering all 36 replay scenarios.

## 2. Findings F-01…F-14 resolution

| ID | Severity | Status | Resolution |
|---|---|---|---|
| F-01 | P0 | Resolved | Added `FallbackAvailability.markAmbiguous()` force path and wired plugin ambiguity branch to it; cleanup miss rule remains unchanged. |
| F-02 | P0 | Resolved | `correlationFinalityReasons()` emits a backstop `allocation_incomplete` for `sessionsTruncated`/per-session `saturated`; confidence floor now covers truncated/saturated summaries. |
| F-03 | P1 | Resolved | Added `LedgerSnapshot.activeConflicts`; builder finality and `conflictCount` use current conflicts while cumulative `conflicts` remains auditable. |
| F-04 | P1 | Resolved | Stored `unavailableFingerprint` on malformed/C6 steps; C1 replay gate accepts normalized same-event replay without a false C4. |
| F-05 | P1 | Resolved | Duplicate merge no longer re-applies discarded higher-ordinal payload; after-first ordinal handling canonicalizes the first `before`; lowest-ordinal codemode/weight preserved with terminal-aware weight inheritance. |
| F-06 | P1 | Resolved | Added `LedgerSnapshot.capacityExpired` (excludes age/stop_flush) and plumbed `evictionStore.truncated()` via `diagnostics.evictions.recordsTruncated`; eviction finality backstop covers both. |
| F-07 | P2 | Resolved | Differential serializer test `4C-A-09` added; production serializer unchanged. |
| F-08 | P2 | Resolved (documented) | Normalization NR-1 applied in replay harness; tests compare field values/sorted arrays for caller-shaped key-order differences. |
| F-09 | P2 | Resolved | `unattributedOutput` now includes fallback/orphan step unallocated amounts without fabricating tokens. |
| F-10 | P2 | Resolved | Unallocated values are sorted before summation; byte-identical under permutation. |
| F-11 | P2 | Resolved (documented) | Ephemeral eviction remains a documented limitation; no false cap assertion. |
| F-12 | P2 | Resolved (documented) | Accounting normalization distinguishes primary emissions from derived signals. |
| F-13 | P2 | Resolved | MCP prefix ordering uses byte comparator instead of `localeCompare`. |
| F-14 | P2 | Resolved | Dead/divergent eviction helpers removed from `src/report/snapshot.ts`. |

## 3. Test ID accounting and scenario coverage

- `test/phase4c-replay-allocation.test.ts` — `4C-A-01…20` (20).
- `test/phase4c-replay-collection.test.ts` — `4C-B-01…24` (24).
- `test/phase4c-replay-ledger.test.ts` — `4C-C-01…26` (26).
- `test/phase4c-replay-correlation.test.ts` and `test/phase4c-replay-mcp.test.ts` — `4C-D-01…22` (22).
- `test/phase4c-replay-integration.test.ts` — `4C-M-01…10` and `4C-R-23` (11).
- **103/103 IDs accounted for; no test silently skipped; all 36 scenarios covered.**

Two integration-side test assertions were aligned during integration: Agent B's F-01 test now calls `markAmbiguous()` (the frozen force path); Agent C's F-03 tests assert `activeConflicts===0` plus cumulative `conflicts===1` (frozen current-state boundary); Agent D's D-08 over-broad JSON "estimated" scan was narrowed to allocation classifications. No frozen assertion was weakened.

## 4. Ownership and integration

Main owned all production files: `src/report/**`, `plugins/**`, shared helpers, integration tests, docs and adjudication. Agents owned only their disjoint replay test files. Main validated each partition independently before integration. No overlapping production edits occurred.

## 5. Typecheck and full test results

- `npm run typecheck`: **PASS**.
- `npm test`: **590/590 PASS, 0 fail** (487 accepted baseline + 103 new replay tests).
- Individual partitions: A 20/20, B 24/24, C 26/26, D 22/22, Main 11/11.

## 6. Runtime validation

All 11 credential-free scripts exit 0: `validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, `validate-phase3d-gate1.sh`, `validate-phase3d.sh`, `validate-phase3e-codemode.sh`, `validate-phase3e-mcp.sh`, `validate-phase3e-multi.sh`, `validate-phase3e.sh`, `validate-phase3e-subagent.sh`, `validate-usage-ledger.sh`, `validate-usage-probe.sh`. No new runtime claim was made; live fault injection remains unavailable by frozen condition.

## 7. Privacy and integrity verification

- Privacy sentinel/path/credential scans in replay tests and runtime scripts pass.
- Schema v2 and the 20-code reason union are preserved; no new reason code, no dependency change.
- Bounded-state caps and counters retained; no unbounded state added.
- Conservation is exact for retained measured steps; unavailable weights allocate 0; no redistribution or fabricated token value.
- Final source/test fingerprint: `d79ae7e7bf86f…a7bf703c` (changed only by declared production fixes). Global config mtime unchanged.

## 8. Files modified

Production: `src/collect/fallback-availability.ts`, `src/correlation/summary-finality.ts`, `src/ledger/types.ts`, `src/ledger/state.ts`, `src/ledger/ledger.ts`, `src/tools/correlator.ts`, `src/tools/eviction-records.ts`, `src/report/types.ts`, `src/report/snapshot.ts`, `src/mcp/resolver.ts`, `plugins/token-attribution-correlator/index.ts`.
Tests: six new `test/phase4c-replay-*.test.ts` files.
Docs: `docs/phase-4c-3-report.md` (new). Frozen planning/review history unchanged.

## 9. Dependencies/configuration changes

None. `package.json` unchanged; no global or plugin configuration change; no credentials.

## 10. Remaining issues

- Blockers: none from implementation/test results.
- Deferred: F4C-06/07/09/10/11/12 and F-08/F-11/F-12 documentation items remain deferred per frozen contract.
- Unavailable: independent reviewer invocation was explicitly prohibited by task configuration; frozen acceptance criterion 9 (Step 5 Preview implementation review) is therefore not satisfied. No reviewer verdict is claimed.

## 11. Working-tree and commit status

Git `master`, no commits; all project paths untracked. Global OpenCode config mtime unchanged (`2026-11-25 12:52:34 +0530`).

## 12. Final adjudication against frozen acceptance criteria

All implementation, catalog, taxonomy, ownership, conservation, privacy, bounded-state, typecheck, full-suite and runtime criteria are satisfied. The frozen criterion requiring independent Step 5 Preview implementation review is **unavailable by explicit instruction**, so this gate is **PHASE 4C-3 CONDITIONALLY ACCEPTED**: implementation is complete and verified, with independent review waived by configuration rather than performed. No Phase 4C-4 progression is authorized.
