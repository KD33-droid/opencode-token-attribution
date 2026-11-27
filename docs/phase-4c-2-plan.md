# Frozen revised Phase 4C-2 plan — loss propagation validation and bounded remediation

**Status:** FROZEN. Authoritative implementation plan for Gate 4C-2. It references the frozen amendment `docs/phase-4c-amendment.md` (Nemotron verdict: AMENDMENT READY FOR APPROVAL). No implementation is authorized by this document; explicit user Build authorization is required.
**Project:** `<project>`. Baseline: Phase 4C-1 ACCEPTED, 415/415 tests, 11 runtime scripts PASS.

## 1. Gate scope and preservation

Gate 4C-2 remains the loss-propagation gate from `<plan-dir>/phase-4c-plan.md` §7/§7.1/§14. The original catalog `4C-L-01`…`4C-L-25` is preserved. Only the acceptance semantics of `4C-L-14`, `4C-L-15`, `4C-L-16` and `4C-L-17` are amended by the proposed contract amendment. `4C-L-25` remains conditional: pass only with a real credential-free fault-injection probe; otherwise record runtime-unverified.

No Phase 4C-1 accepted change may be weakened. No Phase 4B/3A–3E regression assertion may be altered. Schema remains `schemaVersion:2` with 20 closed reason codes.

## 2. Preflight (re-run before Build)

Verify git state, versions, global config mtime, `npm run typecheck`, `npm test` 415/415, presence of the approved amendment and the frozen contract. Stop if any prerequisite fails.

## 3. Ownership map (non-overlapping for Build)

| Owner | Files | Scope |
|---|---|---|
| Main (orchestrator) | `plugins/token-attribution-correlator/index.ts` (MISSING_AFTER eligibility), `src/report/snapshot.ts` (MISSING_AFTER + interruption reasons; rollup filter), `test/phase4c-contract-helper.ts` (test-only invariant), `test/phase4c2-cross-finding.test.ts`, `docs/**`, runtime scripts | shared integration, finality classification, cross-finding tests, verification, reports |
| Agent A (tool lifecycle) | `src/tools/correlator.ts`, `test/phase4c2-tool-lifecycle.test.ts` | `4C-L-15` deterministic duplicate merge only; tool invariants preserved |
| Agent B (collection/correlation) | `test/phase4c2-collection-loss.test.ts`, `test/phase4c2-correlation-loss.test.ts` | `4C-L-01`…`03`, `05`…`08` validation tests; no production edits unless a frozen test proves a gap |
| Agent C (ledger/fallback) | `test/phase4c2-ledger-loss.test.ts`, `test/phase4c2-fallback-loss.test.ts` | `4C-L-09`…`11`, `21`, `22` validation tests; no production edits |
| Agent D (allocation) | `src/allocation/engine.ts` (class expression only), `src/allocation/types.ts` (JSDoc only), `test/phase4c2-allocation-loss.test.ts` | `4C-L-17` classification and conservation/rollup tests |
| Nemotron | review only | amendment, source, tests, cross-finding integration, finality, privacy, scope |

No overlapping edits. Main coordinates any integration dependency before edits.

## 4. Gate sequence

1. **G4C2-0 — Freeze/review.** Nemotron approves amendment; user authorizes Build. Stop otherwise.
2. **G4C2-1 — Isolated remediations.** Agent A merge; Agent D class rule; Main plugin/builder wiring. Dedicated tests must be red on baseline before fixes.
3. **G4C2-2 — Gate-specific validation.** Run all `4C-L-01`…`25` (25 = conditional runtime-unverified if no probe).
4. **G4C2-3 — Cross-finding integration.** Main runs combined scenarios; no false final, no duplicate reason, conservation intact.
5. **G4C2-4 — Full verification.** typecheck, full suite, Phase 3A–3E scripts, Phase 4B regressions, all 11 runtime scripts, privacy scans.
6. **G4C2-5 — Independent review.** Nemotron source-level review; adjudicate findings; report.

A gate may not be skipped. A blocking failure stops the phase.

## 5. Gate-specific test catalog

All tests are content-free, deterministic, use `assertSnapshotV2()`, and record expected status/reason codes. Test type: unit (U), integration (I), synthetic runtime (SR), live runtime conditional (LR-C).

| ID | Owner | Scenario | Expected after amendment | Type |
|---|---|---|---|---|
| `4C-L-01` | B | 1 unknown + 1 non-record + 1 malformed step + 1 valid | counts exact, `incomplete`, `dropped_event` | U |
| `4C-L-02` | B | stream throws, `onError` throws | `errors=1`, no escape | U |
| `4C-L-03` | B | clean stop vs natural end | `cleanup_stop` vs `natural`; `partialConsumption` true/false | U |
| `4C-L-04` | Main | consumer error with `errors=1,abort=true` | `consumer_error` only | U |
| `4C-L-05` | B | derived gap after binding | no reason; `gapSignals` diagnostics only | U+I |
| `4C-L-06` | B | post-binding conflict/out_of_order | `correlation_degraded`, confidence floor, non-final | U |
| `4C-L-07` | B | cap expiry with bound step | `allocation_incomplete`, no token mutation | U |
| `4C-L-08` | B | cancellation after binding | `allocation_incomplete`, no stale high confidence | U |
| `4C-L-09` | C | malformed step + terminal evidence | `unavailable`, `authoritative_usage_unavailable` | U |
| `4C-L-10` | C | ledger cap eviction propagation | `ledger_step_eviction_overlap`, counts exact | U+I |
| `4C-L-11` | C | `stop_flush` rank-0 only | no eviction reason | U |
| `4C-L-12` | Main | all calls age-expired | `tool_call_age_expiry`, non-final | U |
| `4C-L-13` | Main | capacity eviction absent from `calls` | `tool_call_capacity_eviction`, counter backstop | U+I |
| `4C-L-14` (+ `4C-L14-01…05`) | Main | finalize-flush missing-after + measured step | `incomplete`, `allocation_incomplete`, row `unavailable`/0 | U+I |
| `4C-L-15` (+ `4C-L15-01…10`) | A | before(5)+after completed(6)+before(2) | canonical ordinal2, terminal/weight/evidence preserved, `call_conflict` | U+I |
| `4C-L-16` (+ `4C-L16-01…06`) | Main | interrupted estimated call | `incomplete`, single `allocation_incomplete`, tokens unchanged | U+I |
| `4C-L-17` (+ `4C-L17-R1…F01`) | D | A no weight, B weight 20, output 100 | A `unavailable`/0, B `estimated`/55, rollup calls=1 | U+I |
| `4C-L-18` | D | zero eligible vs all weights unavailable | `allocation_incomplete`/`allocation_unavailable` mapping | U |
| `4C-L-19` | Main | reconciliation verdicts diagnostic-only | `final`, verdict diagnostics present | U |
| `4C-L-20` | Main | cleanup failure | `incomplete`, `cleanup_incomplete` | U |
| `4C-L-21` | C | fallback unavailable for attributed session | `incomplete`, `assistant_fallback_unavailable` | U |
| `4C-L-22` | C | in-progress then finalized message | key not burned pre-acceptance | I |
| `4C-L-23` | Main | multi-loss composition | unique sorted reasons, single definitions | U |
| `4C-L-24` | Main | invisible malformed + terminal evidence | non-final, explicit reasons | U |
| `4C-L-25` | Main | live stream failure/abort | non-final with hard reason **if** fault injection exists; else runtime-unverified | LR-C |

Detailed sub-ID scenarios are in the frozen amendment §5 and the four source investigations recorded during reconciliation; they are binding acceptance examples, not optional.

## 6. Cross-finding tests (`test/phase4c2-cross-finding.test.ts`, Main)

| ID | Scenario | Expected |
|---|---|---|
| `4C-LX-01` | MISSING_AFTER + legitimate terminal evidence | `incomplete`, `allocation_incomplete`, never `legitimate_empty_session` |
| `4C-LX-02` | duplicate terminal preservation + MISSING_AFTER attempt | terminal retained, no missing-after reason; `call_conflict` only |
| `4C-LX-03` | interruption + zero-step session + eviction record | `unavailable` via eviction, no interruption stream reason |
| `4C-LX-04` | unavailable weight + eviction + rollup | row `unavailable`/0, rollup excludes it, eviction reason retained |
| `4C-LX-05` | all four signals simultaneously with steps | single `incomplete`, unique sorted codes, merged sessions, conservation |
| `4C-LX-06` | shuffled inputs, timestamp-only variants | byte-identical snapshots; 20-code union; no timestamp authority |

## 7. Regression requirements

- All 415 Phase 4C-1 tests remain green, including `test/phase4-p0-05-snapshot-finality.test.ts`, `test/phase4-p0-04.test.ts`, allocation engine/codemode tests after their documented class-rule updates, and all tool lifecycle invariants (MT-05/05b, tests 7/8/8b/10/11).
- No assertion may be deleted or weakened to accommodate new behavior; where the frozen assertion encodes the defect (`allocationClass === eligible ? estimated : unavailable`), replace it with the amended rule and record the change in the report.
- Runtime scripts must be run in isolated environments with no credentials; no new runtime claim from unit tests.

## 8. Verification commands

`npm run typecheck`; `npm test`; `node --test test/phase4c2-*.test.ts`; all `test/validate-*.sh` with isolated HOME; privacy sentinel scans over all new tests and emitted records.

## 9. Runtime-unverified assumptions

Live duplicate/reordered delivery, SIGKILL cleanup, `Registration.dispose()` draining, provider-parallel ordinal assignment, host cleanup invocation, L0/high MCP confirmation, real `ctx.session.context()` message completeness, live RSS/heap. These remain in `limitations`; no test may assert them as fact.

## 10. Review and acceptance

Nemotron must independently verify the four findings against source, amendment correctness, boundedness, reason-code reuse, conservation, schema v2, test coverage, ownership, and scope creep. Phase 4C-2 may be accepted only if all acceptance criteria in amendment §6 hold and no critical reviewer finding remains unresolved.

## 11. Stop condition

STOP after Phase 4C-2 review and report. No Phase 4C-3 or later gate is authorized. No commit.
