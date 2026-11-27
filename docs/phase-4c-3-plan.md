# Frozen Phase 4C-3 plan — Deterministic replay validation

**Status:** FROZEN. This is the authoritative Phase 4C-3 implementation and test plan. It does not itself authorize implementation; a separate Build task is required.
**Project:** `<project>`. Baseline: Phase 4C-2 ACCEPTED, typecheck PASS, 487/487 tests PASS, 11 runtime scripts PASS, schema v2, 20 reason codes, no commits.

## 1. Executive summary

Phase 4C-3 is a validation phase: determine whether attribution output is reproducible when equivalent event histories are replayed with duplicate delivery, permutations, conflicting duplicates, retries, supersession, eviction, finalization and cleanup boundaries. It does not implement fixes unless a source-grounded blocking defect is adjudicated and a contract amendment is approved.

Four independent auditors produced 92 proposed replay tests (Agent A allocation/output 20, Agent B collection/ordering 24, Agent C ledger/finality 26, Agent D correlation/tool/MCP 22). Main adds 10 cross-layer integration tests (4C-M-01…10), for a catalog of **102 proposed tests**. Existing coverage directly reusable is approximately 28 determinism-focused tests; net new tests approximately 74.

Two P0 false-final paths were identified: ambiguous fallback fingerprint cannot invalidate an already-available session (contract §5.3), and correlation `sessionsTruncated` plus per-session `saturated` are never consumed by finality (contract §9 bounds table). Four P1 defects/gaps and numerous P2 classification/coverage gaps are documented in the preflight report. All require source-grounded adjudication before any remediation.

## 2. Frozen authority and classification

Authoritative: `docs/phase-4c-contract.md`, `docs/phase-4c-amendment.md`, `docs/phase-4c-2-plan.md`, `docs/phase-4c-2-report.md`, `<plan-dir>/phase-4c-plan.md` §8/§8.1.

Guarantee classes are preserved exactly:
- **[I]** byte-identical invariant: identical durable replay, allocation math/tie-break, serializer, tool terminal rank, duplicate-callID canonical, MCP class filter/cap/sort, snapshot reason order/status, sorted emitted arrays.
- **[O]** deterministic only for fixed delivery order: gap/out-of-order split, ephemeral LRU victim, correlation terminal authority/degradation overlay, rank-2 ties, tool reason/evidence strings, capacity victim, rollup first-occurrence dedupe (deferred F4C-11), cross-session pooling (deferred F4A-P1-10), conflict first-wins retained value.
- **[A]** timestamp metadata, never authority: `created`, `at`, age clocks, cumulative snapshot latest-wins.

Byte identity is asserted only for [I]. [O] cases assert declared invariants and record both observed outputs; [A] cases strip or normalize temporal metadata. Deferred behaviors are never converted into invariants.

**Taxonomy carve-out (Step 5 Preview condition 2):** Frozen `phase-4c-plan.md` §8 classifies "duplicate callID canonical" as [I] but "tool reason/evidence strings" as [O]. Therefore [I] for duplicate-callID tests applies to the **canonical projection** (native key, `startedOrdinal`, lifecycle/terminal facts, `weight`, `confidence`, conflict/correction counts, allocation row). Raw `reason`/`evidence` string order remains [O] and is compared as a sorted multiset or excluded from byte comparison. This preserves the frozen taxonomy; it does not reclassify either behavior.

## 3. Scope and exclusions

In scope: the 36 deterministic-replay scenarios in §5, all 102 test IDs in the detailed catalog, cross-layer integration, normalization rules, and adjudication of discovered defects.

Excluded: implementation of fixes without a new approved contract amendment, UI/pricing/tokenizer/telemetry/DB/dependencies/global config/commits, live authenticated probes, Firecrawl, forced determinism for deferred [O] behavior, and any Phase 4C-4 or later gate.

## 4. Findings requiring adjudication

| ID | Severity | Finding | Contract | Classification |
|---|---|---|---|---|
| F-01 | **P0** | The ambiguous-fingerprint path plus the cleanup available-session gate suppress `assistant_fallback_unavailable`: a duplicate assistant message with a different token fingerprint calls `markUnavailable()`, which early-returns when `available.has(sid)` (`fallback-availability.ts:150-154`), and cleanup also skips available sessions (`plugin:300-303`). Contract §5.3 contains a tension between "not already available" and "ambiguous duplicate IDs mark S unavailable"; this correction records the tension without weakening the P0 false-final classification. | §5.3 (tension recorded) | Confirmed source defect; false-final path |
| F-02 | **P0** | `sessionsTruncated` and per-session `saturated` are produced but never read by finality or the confidence floor; a dropped/saturated attributed session can remain `final`. Sources: `correlation/state.ts:213,225-227,233-238,285`; no consumer in `summary-finality.ts:52-91,108-121` or `snapshot.ts:294-301`. | §9 bounds table (`:103` conservative floor), §8 | Confirmed source defect; false-final path; scope broadened |
| F-03 | P1 | Resolved conflict still forces `step_conflict`: `state.conflicts` is cumulative and never decremented on C2/C6 resolution. | §12, 4B §1 | Confirmed source defect / metric-semantics ambiguity |
| F-04 | P1 | Replay of a C6-superseded malformed step creates a false C4 conflict because C6 rewrites reasons to `higher_seq_usage_absent`. | §4.5 | Confirmed source defect |
| F-05 | P1 | Post-merge `applyHookFields()` unconditionally writes higher-ordinal `codemode` (`tools/correlator.ts:664`) and conditionally fills `weight` when canonical weight is undefined (`:661`), defeating lowest-ordinal identity authority. | §22.2, §22.4 | Confirmed source defect; narrowed wording |
| F-06 | P1 (qualified) | Two backstop gaps: (a) `ledgerSnapshot.expired` is not consulted by eviction finality (`snapshot.ts:196-213`), and (b) `evictionStore.truncated()` (`tools/eviction-records.ts:87,139`) is not plumbed into `SnapshotInput` (`plugin:496` passes only `records()`), so FIFO-trimmed tool or ledger detail has no backstop. Exposure is limited to trim/overflow cases; `ledger:stop_flush` remains intentionally benign. | §3.5 (tool-only backstop), §9 | Contract ambiguity with qualified source gap; scope broadened |
| F-07…F-14 | P2 | Serializer fixture divergence, JSON key-order dependence, `unattributedOutput` scope/order, ephemeral eviction unobservability, stats accounting semantics, localeCompare portability, dead helpers, replay normalization gaps. | various | Coverage/docs/normalization gaps |

## 5. Required replay scenario matrix (36 scope items)

| # | Scenario | Class | Test IDs | Existing/proposed |
|---|---|---|---|---|
| 1 | Exact same-stream replay | [I] | 4C-B-01, 4C-D-01, 4C-M-01 | partial / add |
| 2 | Replay after reset/fresh init | [I] | 4C-B-14, 4C-B-21, 4C-M-02 | partial / add |
| 3 | Equivalent input permutations | [I]/[O] | 4C-A-01, 4C-B-19, 4C-C-18, 4C-D-21 | partial / add |
| 4 | Shuffled delivery order | [O] except canonical outputs | 4C-B-04, 4C-D-02 | existing partial |
| 5 | Identical durable replay | [I] | 4C-B-01, 4C-C-01 | existing |
| 6 | Conflicting duplicate events | [O] value, [I] signal | 4C-B-02, 4C-C-04, 4C-M-03 | existing / add |
| 7 | Sequence gaps | [O] | 4C-B-04, 4C-B-05 | existing |
| 8 | Out-of-order durable seq | [O] | 4C-B-05, 4C-D-09 | existing |
| 9 | Retry histories | [I]/[O] | 4C-D-10, 4C-M-04 | partial / add |
| 10 | Superseded usage | [I] | 4C-C-02, 4C-C-07 | partial / add |
| 11 | Reused assistant message IDs | [O] rank2 ties | 4C-C-09, 4C-B-18 | add |
| 12 | Reused tool call IDs | [I] canonical | 4C-D-07, 4C-D-08, 4C-C-10 | partial / add |
| 13 | Duplicate callID canonicalization | [I] | 4C-A-03, 4C-D-07/10 | existing / add |
| 14 | Tool lifecycle corrections | [I]/[O] | 4C-D-09, 4C-D-11 | existing / add |
| 15 | Terminal-state preservation | [I] canonical / [O] evidence | 4C-D-10, 4C-M-05 | existing / add |
| 16 | Missing-after evidence | [I] | 4C-D-11, 4C-M-06 | existing |
| 17 | Interruption | [I]/[O] | 4C-D-12, 4C-M-07 | existing / add |
| 18 | Age/capacity eviction | [I]/[O] | 4C-D-13, 4C-C-13/15 | existing / add |
| 19 | Unavailable-weight calls | [I] | 4C-A-04/05/18, 4C-C-21 | existing / add |
| 20 | MCP identity/rollup stability | [I]/[O] | 4C-D-14/15/16/17 | existing / add |
| 21 | Unresolved MCP identities | [I] | 4C-D-15, 4C-M-08 | existing |
| 22 | Code Mode exclusion | [I] | 4C-D-08/18, 4C-A-14 | existing / add |
| 23 | Subagent accounting isolation | [I] | 4C-D-19, 4C-M-09 | partial / add |
| 24 | Session isolation | [I]/[O] | 4C-B-06/22, 4C-D-19 | partial / add |
| 25 | Correlation degradation propagation | [O] signals/[I] reasons | 4C-B-12, 4C-D-05/06 | existing / add |
| 26 | Collector termination/partial consumption | [I] | 4C-B-13, 4C-M-10 | existing / add |
| 27 | Malformed authoritative usage | [I] | 4C-C-06/07/11, 4C-B-10 | existing / add |
| 28 | Fallback ingestion | [I]/[O] | 4C-B-17/18, 4C-C-09 | existing / add |
| 29 | Reconciliation consistency | [I] | 4C-C-22 | existing |
| 30 | Snapshot finality | [I] | 4C-A-10/11/12, 4C-C-20/24 | existing / add |
| 31 | Allocation conservation | [I] | 4C-A-05/17, 4C-C-23 | existing / add |
| 32 | Deterministic reason codes | [I] | 4C-A-11, 4C-C-19, 4C-D-21 | existing / add |
| 33 | Stable report output | [I]/normalization | 4C-A-10/13, 4C-D-21/22 | add |
| 34 | Replay with bounded state | [I] bound/[O] victim | 4C-B-15/16, 4C-C-10/11 | partial / add |
| 35 | Replay after saturation/eviction | [I] counters/[O] detail | 4C-B-03, 4C-C-13/15/16 | partial / add |
| 36 | Replay across finalization boundaries | [I]/[O] | 4C-D-11/12, 4C-M-06/07 | add |

## 6. Unified test catalog

Detailed specifications for all 92 agent tests are in `docs/phase-4c-3-test-catalog.md` (frozen catalog of record). Main cross-layer additions:

| ID | Scenario | Class | Type |
|---|---|---|---|
| 4C-M-01 | Whole-snapshot byte identity after two identical replays from fresh factories | [I] | integration |
| 4C-M-02 | Fresh-init boundary: no state survives across collector/ledger/tool factories | [I] | integration |
| 4C-M-03 | Conflicting duplicate across collector→correlation→ledger→snapshot; single reason code | [O] value/[I] reason | integration |
| 4C-M-04 | Retry/supersession permutation; final measured value invariant | [I] | integration |
| 4C-M-05 | Terminal preservation through duplicate merge into final allocation | [I] | integration |
| 4C-M-06 | Finalize boundary: missing-after vs age/cap/interruption channels not cross-labeled | [I] | integration |
| 4C-M-07 | Interruption before/after finalize; no stream reason; no token mutation | [I]/[O] | integration |
| 4C-M-08 | MCP unresolved/stable class under shuffled identities; no unresolved/high | [I] | integration |
| 4C-M-09 | Parent/child sessions with reused callID; no token pooling | [I] | integration |
| 4C-M-10 | Collector termination variants into finality; one cause one code | [I] | integration |

## 7. Normalization rules

1. Compare `JSON.stringify(buildAttributionSnapshot(input))` only when inputs are constructed with fixed property insertion order; otherwise compare field values with sorted arrays.
2. Strip `created`/`at`/`refreshedAt` from side-channel JSONL before replay comparison; snapshot contains no timestamp authority. For timestamp-sensitive bounded-state clocks (`ledger.ts:451-458,207`; `tools/correlator.ts:647`), hold `created` below any age/latest-wins boundary in [A] variants before asserting snapshot equality; otherwise the retained state legitimately changes.
3. [O] gap/out-of-order: assert equal `seenDurable` and max seq, not equal counter split.
4. [O] conflict first-wins: assert signal presence per permutation, not identical retained fingerprint.
5. [O] rollup duplicate pairs and cross-session pooling: assert closed bounds, not byte identity.
6. Unique `stepKey` inputs are assumed for step-pairing; duplicate `callID` is **not** out of byte scope because frozen §8 classifies its canonical projection as [I]. Apply the taxonomy carve-out above: canonical projection bytes [I], raw reason/evidence order [O]. Non-unique stepKeys remain [O]/input-invariant.
7. Cap counters (`truncated`, `saturated`, `sessionsTruncated`, `evictionCount`, `unavailableStepTotal`) are never normalized away.
8. Byte comparator `<`/`>` only; never `localeCompare` in replay assertions.

## 8. Ownership for potential Build (if authorized after amendment)

Main owns all production integration and verification: `src/report/**`, `plugins/**`, `test/phase4c-contract-helper.ts`, `test/phase4c-replay-integration.test.ts`, docs, contract amendments and final adjudication. Main also owns any production change needed by an agent-identified builder/plugin issue; agents submit a change request rather than editing those files.

Test-file ownership (disjoint):
- Agent A: `src/allocation/**` tests; owns `test/phase4c-replay-allocation.test.ts` (4C-A-01…20).
- Agent B: `src/collect/**` tests; owns `test/phase4c-replay-collection.test.ts` (4C-B-01…24).
- Agent C: `src/ledger/**` tests; owns `test/phase4c-replay-ledger.test.ts` (4C-C-01…26).
- Agent D: `src/correlation/**`, `src/tools/**`, `src/mcp/**` tests; owns `test/phase4c-replay-correlation.test.ts` and `test/phase4c-replay-mcp.test.ts` (4C-D-01…22).
- Main: `test/phase4c-replay-integration.test.ts` (4C-M-01…10) and frozen `4C-R-23` deferred documentation.

Approximately 25 catalog rows assemble or assert builder/plugin-shaped inputs; their **test fixtures** are owned by the agent above, while the shared helper, builder and plugin production files remain Main-owned. No agent edits another agent's test file. Conflict-resolution authority: Main. No implementation before a new approved contract amendment for P0/P1 defects.

## 9. Gate sequence and acceptance

- G4C3-0: contract freeze amendment for F-01…F-06 (if remediation authorized); otherwise validation-only catalog with defects documented as blockers.
- G4C3-1: isolated replay harnesses by owner.
- G4C3-2: unified catalog execution; all [I] byte-identical, all [O] normalized invariants.
- G4C3-3: cross-layer integration 4C-M-01…10.
- G4C3-4: typecheck, full 487+ suite, Phase 3A–3E and 4B regressions, credential-free runtime scripts; no new runtime claims.
- G4C3-5: Step 5 Preview independent review (user-designated reviewer after Nemotron provider limit); adjudicate; stop.

Acceptance requires: all 102 tests executed or explicitly adjudicated; no [O] forced to [I]; P0 defects resolved or formally accepted as blockers; schema v2/20 codes intact; conservation and no false finality; privacy bounds clean; runtime-unverified items labeled.

## 10. Runtime limitations and stop

Live duplicate/reordered delivery, provider-parallel ordinals, SIGKILL, dispose draining, host cleanup invocation, late MCP connect, L0/high MCP confirmation, live RSS/heap and fault injection remain runtime-unverified. No test may assert them as fact.

STOP after Phase 4C-3 implementation, verification and review. No Phase 4C-4 or later authorization.

## Appendix A — Complete scenario/test mapping (Step 5 Preview correction 2)

Every catalog ID has one primary mapping below; scenario coverage follows. Frozen `4C-R-23` is included as a deferred requirement. No IDs were invented.

### A.1 Per-ID primary mapping

| ID(s) | Primary scenario / justification |
|---|---|
| 4C-A-01 | S3 equivalent permutations |
| 4C-A-02 | S31 allocation conservation |
| 4C-A-03 | S13 duplicate callID canonicalization |
| 4C-A-04 | S19 unavailable-weight calls |
| 4C-A-05 | S31 allocation conservation |
| 4C-A-06 | S32 deterministic reason codes |
| 4C-A-07 | S33 stable report output (serializer) |
| 4C-A-08 | S33 stable report output (serializer fail-closed) |
| 4C-A-09 | S33 stable report output (fixture-vs-production byte count) |
| 4C-A-10 | S30 snapshot finality under shuffled signals |
| 4C-A-11 | S32 deterministic reason codes |
| 4C-A-12 | S30 snapshot finality under step permutation |
| 4C-A-13 | S33 stable report output (unavailable-step order) |
| 4C-A-14 | S22 Code Mode exclusion in rollups |
| 4C-A-15 | S20 MCP rollup stability [O] deferred F4C-11 |
| 4C-A-16 | S4 timestamp metadata normalization |
| 4C-A-17 | S31 allocation conservation |
| 4C-A-18 | S19 unavailable-weight calls |
| 4C-A-19 | S25 correlation degradation propagation |
| 4C-A-20 | S33 privacy-safe replay |
| 4C-B-01 | S1 exact same-stream replay |
| 4C-B-02 | S6 conflicting duplicate events |
| 4C-B-03 | S35 replay after saturation |
| 4C-B-04 | S7 sequence gaps |
| 4C-B-05 | S8 out-of-order durable seq |
| 4C-B-06 | S24 session isolation |
| 4C-B-07 | S34 bounded state / LRU [O] |
| 4C-B-08 | S33 privacy / no synthetic keys |
| 4C-B-09 | S3 deterministic projection under key-order permutation |
| 4C-B-10 | S27 malformed authoritative usage |
| 4C-B-11 | S34 accounting identity under bounded state |
| 4C-B-12 | S25 correlation degradation propagation |
| 4C-B-13 | S26 collector termination |
| 4C-B-14 | S2 replay after reset |
| 4C-B-15 | S34 cap saturation |
| 4C-B-16 | S34 fallback bounded state |
| 4C-B-17 | S28 fallback identity ingestion |
| 4C-B-18 | S11 reused assistant message ID / F-01 |
| 4C-B-19 | S3 shuffled signed signals |
| 4C-B-20 | S4 timestamp variants |
| 4C-B-21 | S2 restart isolation |
| 4C-B-22 | S24 deferred ephemeral ID reuse |
| 4C-B-23 | S34 deferred unbounded durable state |
| 4C-B-24 | S3 full-pipeline replay |
| 4C-C-01 | S10 C1 identical replay |
| 4C-C-02 | S10 C2 supersede / F-03 |
| 4C-C-03 | S10 C3 order independence |
| 4C-C-04 | S6 C4 equal-seq conflict |
| 4C-C-05 | S6 C5 incomparable conflict |
| 4C-C-06 | S27 C6 malformed authoritative usage |
| 4C-C-07 | S27 malformed replay / F-04 |
| 4C-C-08 | S11 rank1-over-rank2 |
| 4C-C-09 | S11 rank2 tie [O] |
| 4C-C-10 | S34 conflict-artifact caps |
| 4C-C-11 | S27 unavailable-step view caps |
| 4C-C-12 | S30 conflict+malformed shuffle |
| 4C-C-13 | S18 eviction finality |
| 4C-C-14 | S35 ledger overlap gate / stop_flush |
| 4C-C-15 | S34 eviction-record caps |
| 4C-C-16 | S35 ledger counter backstop / F-06 |
| 4C-C-17 | S35 benign stop_flush metric |
| 4C-C-18 | S3 fractional-order permutation |
| 4C-C-19 | S32 reason-code dedupe |
| 4C-C-20 | S30 finality mapping |
| 4C-C-21 | S19 unavailable-weight mapping |
| 4C-C-22 | S29 reconciliation consistency |
| 4C-C-23 | S31 conservation across authority events |
| 4C-C-24 | S30 multi-loss finality |
| 4C-C-25 | S10 F-03 red test |
| 4C-C-26 | S33 privacy-safe plugin-shaped replay |
| 4C-D-01 | S1 exact correlation replay |
| 4C-D-02 | S4 prompt-binding permutation |
| 4C-D-03 | S14 terminal authority [O] |
| 4C-D-04 | S25 cancellation degradation |
| 4C-D-05 | S25 degradation emits no records |
| 4C-D-06 | S25 F-02 sessionsTruncated |
| 4C-D-07 | S13 duplicate callID canonical codemode |
| 4C-D-08 | S22 Code Mode exclusion |
| 4C-D-09 | S14 terminal precedence rank |
| 4C-D-10 | S15 terminal preservation (canonical projection [I]; evidence [O]) |
| 4C-D-11 | S16 missing-after authority |
| 4C-D-12 | S17 interruption |
| 4C-D-13 | S18 age/capacity eviction |
| 4C-D-14 | S20 MCP resolver purity |
| 4C-D-15 | S20 MCP class filter/cap/sort |
| 4C-D-16 | S20 rollup first-occurrence [O] deferred |
| 4C-D-17 | S24 cross-session pooling [O] deferred |
| 4C-D-18 | S22 subagent/Code Mode exclusion |
| 4C-D-19 | S23 subagent separation |
| 4C-D-20 | S36 cleanup/finalization boundary |
| 4C-D-21 | S32 deterministic snapshot output |
| 4C-D-22 | S33 privacy-safe replay |
| 4C-M-01 | S1 whole-snapshot replay (Main) |
| 4C-M-02 | S2 fresh-init boundary (Main) |
| 4C-M-03 | S6 conflicting duplicate cross-pipeline (Main) |
| 4C-M-04 | S9 retry/supersession permutation (Main) |
| 4C-M-05 | S15 terminal preservation to allocation (Main) |
| 4C-M-06 | S16 finalize boundary (Main) |
| 4C-M-07 | S17 interruption boundary (Main) |
| 4C-M-08 | S21 MCP unresolved stability (Main) |
| 4C-M-09 | S23 parent/child isolation (Main) |
| 4C-M-10 | S26 termination one-code (Main) |
| 4C-R-23 | S24 frozen deferred colon-stepKey collision (documented, not new) |

### A.2 Scenario coverage

| Scenario | Test IDs |
|---|---|
| S1 | 4C-B-01, 4C-D-01, 4C-M-01 |
| S2 | 4C-B-14, 4C-B-21, 4C-M-02 |
| S3 | 4C-A-01, 4C-A-09, 4C-B-09, 4C-B-19, 4C-B-24, 4C-C-18 |
| S4 | 4C-A-16, 4C-B-20, 4C-D-02 |
| S5 | 4C-B-01, 4C-C-01 |
| S6 | 4C-B-02, 4C-C-04, 4C-C-05, 4C-C-25, 4C-M-03 |
| S7 | 4C-B-04 |
| S8 | 4C-B-05 |
| S9 | 4C-D-10, 4C-M-04 |
| S10 | 4C-C-01, 4C-C-02, 4C-C-03, 4C-C-08, 4C-C-25 |
| S11 | 4C-B-18, 4C-C-08, 4C-C-09 |
| S12 | 4C-D-07, 4C-D-08 |
| S13 | 4C-A-03, 4C-D-07, 4C-D-08 |
| S14 | 4C-D-03, 4C-D-09 |
| S15 | 4C-D-10, 4C-M-05 |
| S16 | 4C-D-11, 4C-M-06 |
| S17 | 4C-D-12, 4C-M-07 |
| S18 | 4C-C-13, 4C-D-13 |
| S19 | 4C-A-04, 4C-A-18, 4C-C-21 |
| S20 | 4C-A-15, 4C-D-14, 4C-D-15, 4C-D-16 |
| S21 | 4C-D-15, 4C-M-08 |
| S22 | 4C-A-14, 4C-D-08, 4C-D-18 |
| S23 | 4C-D-19, 4C-M-09 |
| S24 | 4C-B-06, 4C-B-22, 4C-D-17, 4C-D-19, 4C-R-23 |
| S25 | 4C-A-19, 4C-B-12, 4C-D-04, 4C-D-05, 4C-D-06 |
| S26 | 4C-B-13, 4C-M-10 |
| S27 | 4C-B-10, 4C-C-06, 4C-C-07, 4C-C-11 |
| S28 | 4C-B-17, 4C-B-18 |
| S29 | 4C-C-22 |
| S30 | 4C-A-10, 4C-A-12, 4C-C-12, 4C-C-20, 4C-C-24 |
| S31 | 4C-A-02, 4C-A-05, 4C-A-17, 4C-C-23 |
| S32 | 4C-A-06, 4C-A-11, 4C-C-19, 4C-D-21 |
| S33 | 4C-A-07, 4C-A-08, 4C-A-09, 4C-A-13, 4C-A-20, 4C-B-08, 4C-C-26, 4C-D-22 |
| S34 | 4C-B-07, 4C-B-11, 4C-B-15, 4C-B-16, 4C-B-23, 4C-C-10, 4C-C-15 |
| S35 | 4C-B-03, 4C-C-14, 4C-C-16, 4C-C-17 |
| S36 | 4C-D-20, 4C-M-06, 4C-M-07 |

Coverage verification: 92 catalog IDs (A20+B24+C26+D22) + 10 Main IDs + frozen 4C-R-23 all accounted for; all 36 scenarios have at least one test ID.

