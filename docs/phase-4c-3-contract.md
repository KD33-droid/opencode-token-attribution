# Frozen Phase 4C-3 contract — Deterministic replay validation

**Status:** FROZEN. Authoritative contract for Phase 4C-3. This document does not authorize implementation; a separate Build task is required.
**Project:** `<project>`.
**Authority chain:** `docs/phase-4c-contract.md`, `docs/phase-4c-amendment.md`, `docs/phase-4c-2-plan.md`, `docs/phase-4c-2-report.md`, `<plan-dir>/phase-4c-plan.md` §8/§8.1, corrected artifacts `<plan-dir>/phase-4c-3-*.md`, Step 5 Preview independent review and review-driven re-verification.

## 1. Scope

Phase 4C-3 is a validation gate: establish whether equivalent event histories produce reproducible attribution output under replay, permutations, duplicate delivery, conflicting duplicates, retries, supersession, eviction, finalization and cleanup boundaries. It is not a feature phase.

In scope: the 36 replay scenarios, 103 accounted-for test IDs (92 agent + 10 Main + frozen `4C-R-23`), the assertion taxonomy and normalization rules, cross-layer integration, and adjudication of the active findings below.

Excluded: implementation of fixes without a separate approved contract amendment, UI/dashboard, pricing, tokenizer, external telemetry, durable DB, new dependencies, global config changes, commits, live authenticated probes, Firecrawl, forced determinism for deferred behavior, and any Phase 4C-4 or later gate.

## 2. Assertion taxonomy (frozen; from frozen plan §8)

- **[I] invariant / byte-identical:** identical durable replay, allocation math and tie-break, serializer canonical byte count, tool terminal rank, duplicate-callID canonical projection, MCP class filter/cap/sort, snapshot reason order/status, sorted emitted arrays.
- **[O] fixed-order deterministic:** gap/out-of-order split, ephemeral LRU victim, correlation terminal authority and degradation overlay, rank-2 ties, tool `reason`/`evidence` strings, capacity victim, rollup first-occurrence dedupe (deferred F4C-11), cross-session pooling (deferred F4A-P1-10), conflict first-wins retained value.
- **[A] timestamp metadata, never authority:** `created`, `at`, age clocks, cumulative snapshot latest-wins.

**Carve-out:** duplicate-callID **[I]** applies to the canonical projection only (native key, `startedOrdinal`, terminal facts, `weight`, `confidence`, conflict/correction counts, allocation row). Raw `reason`/`evidence` string order is **[O]** and must be normalized as a sorted multiset or excluded from byte comparison. No deferred **[O]** behavior may be promoted to **[I]**.

## 3. Active findings and required semantics

| ID | Severity | Frozen semantics / required handling | Evidence | Contract reference |
|---|---|---|---|---|
| F-01 | P0 | The ambiguous-fingerprint path plus cleanup available-session gate suppress `assistant_fallback_unavailable`. P0 false-final retained. Contract §5.3 tension between "not already available" and "ambiguous duplicate IDs mark S unavailable" is recorded; no new interpretation invented. | `fallback-availability.ts:150-154`; `plugin:273-278,300-303`; `snapshot.ts:287-292`. | §5.3, §8 |
| F-02 | P0 | Both `sessionsTruncated` and per-session `saturated` are produced but never consumed by finality or confidence floor; dropped/saturated attributed sessions can remain `final`. P0 false-final retained; conservative truncation floor required. | `correlation/state.ts:213,225-227,233-238,285`; no finality consumer in `summary-finality.ts:52-91,108-121` or `snapshot.ts:294-301`. | §9 bounds (`:103`), §8 |
| F-03 | P1 | Resolved conflicts still force `step_conflict` because cumulative `state.conflicts` is never decremented on C2/C6 resolution. Reviewer's P2 counter-argument recorded but P1 retained. | `ledger.ts:403,549-550,585-586`; `snapshot.ts:219-227`. | §12, 4B §1 |
| F-04 | P1 | Replay of the same C6-superseded malformed event creates a false C4 conflict after C6 rewrites reasons to `higher_seq_usage_absent`. Narrowed to same-C6-event replay only. | `ledger.ts:517-519,532-535,579-597`. Contract's cited `:508-510` is stale. | §4.5 |
| F-05 | P1 | Post-merge `applyHookFields()` unconditionally writes higher-ordinal `codemode` (`:664`) and conditionally fills `weight` when canonical weight is undefined (`:661`), defeating lowest-ordinal identity authority. Narrowed wording frozen. | `tools/correlator.ts:651-666,721`. | §22.2, §22.4 |
| F-06 | P1 qualified | Two backstop gaps: `ledgerSnapshot.expired` not consulted by eviction finality, and `evictionStore.truncated()` not plumbed into `SnapshotInput`. Exposure limited to FIFO-trim/overflow; `ledger:stop_flush` intentionally benign. Contract ambiguity §3.5/§9 recorded. | `eviction-records.ts:87,139,211-213`; `snapshot.ts:196-213`; `plugin:496`. | §3.5, §9 |
| F-07 | P2 | Serializer fixture diverges from production serializer. | `test/gate1-serialization.test.ts:15-22`; production `serializer.ts`. | Coverage drift |
| F-08 | P2 | Snapshot JSON byte identity depends on caller object key order (builder spreads inputs). | `snapshot.ts:375,384,387-388,415,489-491,500`. | NR-1 |
| F-09 | P2 | `unattributedOutput` excludes fallback/orphan allocations; reporting ambiguity, not fabricated usage. | `snapshot.ts:480`, fallback at `:355-366`. | Conservation reporting |
| F-10 | P2 | `unattributedOutput` float-order dependence with fractional tokens. | `snapshot.ts:480`. | §18.6 |
| F-11 | P2 | Ephemeral dedup eviction unobservable; `collectorEphemeral` hardcoded 0. | `dedup.ts:84-103`; `plugin:506`. | Methodology F1.1.4 accepts limitation |
| F-12 | P2 | `stats.emitted` counts derived signals; naive accounting identity unachievable. | `collector.ts:115-127`; `dedup.ts:76-78`. | Plan 4C-S-03 clarification |
| F-13 | P2 | `localeCompare` in MCP prefix sorting is ICU-locale dependent. | `resolver.ts:224,241`. | Cross-environment byte identity |
| F-14 | P2 | Dead helpers diverge from authoritative eviction mapping. | `snapshot.ts:92-104,118-134`. | Maintenance |

No finding is implementation-authorized by this contract; P0/P1 remediation requires a separate approved amendment and Build task.

## 4. Normalization rules (frozen)

1. Compare `JSON.stringify(buildAttributionSnapshot(input))` only with fixed property insertion order; otherwise compare field values with sorted arrays.
2. Strip `created`/`at`/`refreshedAt` from side-channel JSONL before comparison. For timestamp-sensitive bounded-state clocks, hold `created` below age/latest-wins boundaries before asserting [A] snapshot equality.
3. [O] gap/out-of-order: assert equal `seenDurable` and max seq, not equal counter split.
4. [O] conflict first-wins: assert signal presence per permutation, not identical retained fingerprint.
5. [O] rollup duplicate pairs and cross-session pooling: assert closed bounds, not byte identity.
6. Duplicate `callID` canonical projection is [I]; raw reason/evidence order is [O]. Non-unique `stepKey` inputs remain [O]/input-invariant.
7. Cap counters (`truncated`, `saturated`, `evictionCount`, `unavailableStepTotal`, `sessionsTruncated`) are never normalized away.
8. Byte comparator `<`/`>` only; never `localeCompare` in replay assertions.

## 5. Test catalog and mapping

Authoritative catalog: `docs/phase-4c-3-test-catalog.md`. Authoritative mapping: `docs/phase-4c-3-plan.md` Appendix A.

- 92 agent IDs (A20/B24/C26/D22) + 10 Main IDs (`4C-M-01…10`) + frozen `4C-R-23` = **103 accounted-for IDs**.
- All **36** required scenarios have at least one test ID.
- No dangling or undefined finding/test identifiers.
- Byte identity is asserted only for [I]; [O] cases assert declared invariants; [A] cases normalize time metadata.

## 6. Ownership (frozen)

Main owns all production integration and verification: `src/report/**`, `plugins/**`, `test/phase4c-contract-helper.ts`, `test/phase4c-replay-integration.test.ts`, docs, contract amendments, `4C-M-01…10`, frozen `4C-R-23` documentation and final adjudication. Main owns any production change required by an agent-identified builder/plugin issue; agents submit change requests.

Disjoint test ownership:
- Agent A: `test/phase4c-replay-allocation.test.ts` (4C-A-01…20).
- Agent B: `test/phase4c-replay-collection.test.ts` (4C-B-01…24).
- Agent C: `test/phase4c-replay-ledger.test.ts` (4C-C-01…26).
- Agent D: `test/phase4c-replay-correlation.test.ts` and `test/phase4c-replay-mcp.test.ts` (4C-D-01…22).

No agent edits another agent's test file. Conflict-resolution authority: Main.

## 7. Acceptance criteria

1. All 102 proposed tests plus `4C-R-23` documented handling are executed or explicitly adjudicated.
2. All [I] byte-identical assertions hold; all [O] normalized invariants hold; no deferred behavior forced to [I].
3. P0 findings F-01/F-02 are resolved or formally recorded as blockers before any attribution-integrity claim.
4. P1 findings F-03…F-06 are addressed under a separately approved amendment or recorded as accepted limitations.
5. Schema v2 and the 20-code reason union remain intact; no new reason codes are added by validation.
6. Conservation is exact for retained steps; no fabricated tokens, no redistribution, no false finality, no false legitimacy of empty sessions.
7. Privacy sentinel/path/credential scans pass; bounded-state caps and counters are preserved.
8. Typecheck, full suite, Phase 3A–3E and Phase 4B regressions, and all credential-free runtime scripts pass; runtime-unverified items remain labeled.
9. Step 5 Preview independently reviews implementation and no critical finding remains unresolved.
10. No commit, global config change, dependency addition or Phase 4C-4 progression.

## 8. Runtime-unverified assumptions and deferred issues

Runtime-unverified: live duplicate/reordered delivery, provider-parallel ordinal assignment, SIGKILL, `Registration.dispose()` draining, host cleanup invocation, late MCP connect, L0/high MCP confirmation, live RSS/heap and fault injection (`4C-L-25`). No test may assert these as fact.

Deferred: F4C-06 derived-key collisions, F4C-07 unbounded state, F4C-09 double-labeled metrics, F4C-10 cleanup idempotence, F4C-11/12 order-dependent rollup and correlation behavior, plus all P2 findings above.

## 9. Build gate

This freeze authorizes only the contract and plan artifacts. Phase 4C-3 implementation requires explicit user authorization after this freeze. No Phase 4C-4 progression is authorized.
