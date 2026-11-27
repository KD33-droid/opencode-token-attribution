# Frozen Phase 4C contract amendment — Gate 4C-2 reconciliation

**Status:** FROZEN. Independently reviewed by Nemotron (`AMENDMENT READY FOR APPROVAL`) and formally frozen by document-only Gate 4C-2 freeze. This amendment is authoritative for the four authorized items below; it does not itself authorize implementation. A separate explicit Build authorization is required.
**Project:** `<project>`.
**Authority chain:** frozen `docs/phase-4c-contract.md` (Gate 4C-0, approved), accepted `docs/phase-4c-1-report.md`, stopped `docs/phase-4c-2-report.md`, frozen plan `<plan-dir>/phase-4c-plan.md`.

---

## 1. Scope and decision

This document freezes a **narrowly scoped amendment** to the frozen contract, authorizing exactly four remediation items that Gate 4C-2 requires but contract §19 defers:

| Test ID | Authorized item | Prior status | Severity class |
|---|---|---|---|
| `4C-L-14` | `MISSING_AFTER` finality / eligibility | deferred `F4C-08` | P1 false-final + misleading allocation |
| `4C-L-15` | Duplicate-callID replacement preserves terminal state | deferred order-dependent tool behavior (`F4C-11/12`) | P1 representation loss (non-final already via `call_conflict`) |
| `4C-L-16` | Interruption representation in finality | not previously authorized | P1 false-final over uncertain work |
| `4C-L-17` | Unavailable-weight allocation classification | deferred P1 representation issue | P1 misleading `estimated` label |

All other deferred items remain deferred. Phase 4C-1 implementation and acceptance are preserved. The 20-code closed `FinalityReasonCode` union and `schemaVersion:2` are preserved. No new reason code is introduced.

This is **report §6 option 1**: amend the frozen contract to authorize bounded remediation, then re-freeze and resume Gate 4C-2.

## 2. Source verification evidence (independently checked)

### 2.1 `4C-L-14` — MISSING_AFTER
- `src/tools/correlator.ts:320-323` derives `MISSING_AFTER` / `semanticOutcome:"unavailable"` / `finalize_flush_no_terminal`; `:855-865` flushes open calls and is idempotent.
- `plugins/token-attribution-correlator/index.ts:374` computes eligibility only from `codemodeConfirmed ? !codemode : false`; lifecycle is ignored.
- `src/allocation/engine.ts:93` labels any eligible row `estimated`; `src/report/snapshot.ts:144-296` never inspects `call.lifecycle`.
- Consequence: a call whose terminal was never observed receives an `estimated` allocation and snapshot can be `final`.
- Distinguish from age expiry (`EXPIRED:` reason, call deleted, `tool:age` loss channel) and capacity eviction (`evicted:true`, call deleted, `tool:capacity` channel). Those must not be double-labeled as missing-after.

### 2.2 `4C-L-15` — duplicate callID
- `src/tools/correlator.ts:490-509` `canonicalForDuplicate()` deletes the existing record and calls `makeCall()` (`:444-482`) when a lower-ordinal start arrives.
- Lost facts: `hookStatus`, `durableTerminal`, `maxSeq`, `durable`, `endedOrdinal`, `terminalSource`, `finalized`, `weight`, `evidence`, `notedBases`, `confidence`, `lifecycle`, `codemodeConfirmed`, `touch`, `lastCreated`.
- Consequence: accepted `COMPLETED_LIFECYCLE` can become `BEFORE_ONLY`, then `MISSING_AFTER`; weight becomes absent; stale-seq guard is disabled. `call_conflict` already forces non-final, so this is not a false-final defect.
- `src/allocation/engine.ts:43-68,126-153` independently uses lowest ordinal; it consumes the damaged record.

### 2.3 `4C-L-16` — interruption
- `src/tools/correlator.ts:166-169` treats `INTERRUPTED` as terminal; `:294-338` derives it from `call.interrupted`; `:791-815` marks only calls already open; `:533-542` and `:855-865` skip terminal calls.
- `plugins/token-attribution-correlator/index.ts:127-132` adds interruption to `terminalEvidenceSessions`; `:374` still marks interrupted hook-confirmed calls eligible.
- `src/report/snapshot.ts` has no interruption check; closed reason union has no interruption code (`src/report/types.ts:94-116`).
- Consequence: an interrupted call can receive an `estimated` row and the snapshot can be `final`; zero-step interrupted sessions can be `legitimate_empty_session`.

### 2.4 `4C-L-17` — unavailable weight
- `src/allocation/engine.ts:93` sets `allocationClass: entry.eligible ? "estimated" : "unavailable"`.
- `:158` turns invalid weight into `null`; `:170-173` sets reason `weight_unavailable`; `:180,216` still uses nominal `WIDTH=16` in denominator; `:234-240` forces `allocated=0`; `:279-280` keeps mixed steps `final`.
- Consequence: an eligible call with no usable weight is reported as `estimated`/0 and, because `eligible===true`, is counted by the builder rollup filter (`src/report/snapshot.ts:408-425`).
- `docs/attribution-methodology.md:133` already requires `classification:"unavailable"` for unavailable weight; this is a drift correction, not a new feature.

## 3. Contract amendments (exact proposed insertions)

### 3.1 Supersede §19 deferrals — only these four

Replace in §19 the phrases "`F4C-08 `MISSING_AFTER` finality;`" and the general tool-ordering deferral with:

> The following four items are **removed from deferral solely by the Gate 4C-2 reconciliation amendment** (`docs/phase-4c-amendment.md`), subject to a new Nemotron contract-freeze review and explicit Build authorization: `4C-L-14` MISSING_AFTER finality; `4C-L-15` duplicate-callID terminal-state preservation; `4C-L-16` interruption finality; `4C-L-17` unavailable-weight classification. All other §19 items — including F4C-06, F4C-07, F4C-09, F4C-10, F4C-11/12, collector-dropped malformed steps and all runtime-unverified items — remain deferred.

### 3.2 New §21 — `4C-L-14` MISSING_AFTER semantics

1. **Authority.** The authoritative missing-after signal is the `ToolCallRecord` emitted by `ToolCorrelator.finalize()` with `lifecycle === "MISSING_AFTER"`, `semanticOutcome === "unavailable"`, `reason` beginning `finalize_flush_no_terminal`, and evidence `"finalize"`. Age expiry (`EXPIRED:*`, deleted) and capacity eviction (`evicted:true`, deleted) are separate channels and MUST NOT be reported as finalize-flush missing-after. No timestamp or ordinal is authority.
2. **Eligibility.** Plugin allocation eligibility MUST be `false` for a finalize-flush missing-after call, regardless of `codemodeConfirmed`. All other eligibility rules and `src/allocation/engine.ts` math remain unchanged. Such a call receives an `unavailable` row with `allocated:0`; its share stays unallocated. No redistribution.
3. **Finality.** `classifyFinality()` MUST emit `{code:"allocation_incomplete", sessions:[...]}` for every attributed session containing a finalize-flush missing-after call, so mixed steps cannot be `final` and zero steps cannot be `legitimate_empty_session`. Sessions come only from retained `input.calls`/`steps`, deduped/sorted, capped at 256 with a `sessions:[]` backstop.
4. **Reason code.** Reuse existing `allocation_incomplete`; no new code, no schema bump, 20-code union unchanged. Do not emit `tool_call_age_expiry` or `tool_call_capacity_eviction` for the same call.
5. **Bounds/privacy.** No new state; safe-scalar IDs and closed codes only; no raw content; deterministic reason merge.

### 3.3 New §22 — `4C-L-15` duplicate-callID terminal-state preservation

1. **Severity/principle.** This is a P1 representation-loss remediation; `call_conflict` already forces non-final. Canonical identity remains the **lowest `startedOrdinal`** within one native triple. Terminal facts, measurement and evidence from any superseded occurrence are merged into that canonical record by a deterministic join. No accepted observation may be discarded because a later observation carries a lower ordinal.
2. **Merge rules.** On a duplicate start (`src/tools/correlator.ts:595` hook / `:683` durable): keep the stored record; do NOT call `makeCall()` or `evictForCapacity()`. Set `startedOrdinal = min(existing, incoming)`, `startHookOrdinal = min(...)`; take identity metadata (`toolName`, `namespaceRaw`, `codemode`, `codemodeConfirmed`, `weight`, `agent`, `registeredID`) from the lowest-ordinal start when it supplies them, otherwise inherit; never clear `codemodeConfirmed` once true. Inherit terminal/state facts (`hookStatus`, `durableTerminal`, `maxSeq`, `durable`, `endedOrdinal`, `terminalSource`, `durableCalled`, `interrupted`, `finalized`, `beforeSeen`, `afterSeen`, `inputStartedSeen`, `attempt`, `evicted`/`evictionBasis`) unchanged; `lastCreated = max(...)` for the age clock only. Terminal conflicts resolve by `TERMINAL_RANK` max, equal rank keeps first accepted. Evidence is a deduplicated union capped at `MAX_EVIDENCE=32` in fixed priority order with closed `evidence_truncated` disclosure.
3. **Disclosure.** Exactly one `duplicate_call_id_conflict` note via existing `note()` with inherited `notedBases`, then one `recompute()`. No new reason code; `call_conflict` remains the hard reason.
4. **Forbidden inheritance.** No discarded higher-ordinal `toolName`/`namespaceRaw`/`weight` as authority (only closed conflict bases), no higher ordinal, no reset `finalized`/`codemodeConfirmed`/`maxSeq`, no timestamp authority, no raw content, no eviction-to-lifecycle conversion, no `measured` relabeling.
5. **Scope boundary.** This does not authorize F4C-11 rollup dedupe authority or any change to `src/mcp/rollup-scoped.ts`. Live duplicate/reordered delivery remains runtime-unverified.

### 3.4 New §23 — `4C-L-16` interruption finality

1. No new reason code; 20-code union unchanged. `lifecycle:"INTERRUPTED"` and `semanticOutcome:"interrupted"` remain the per-call representation.
2. `classifyFinality()` MUST emit `{code:"allocation_incomplete", sessions:[call.sessionID]}` for retained calls with `lifecycle === "INTERRUPTED"` whose allocation row is present with `classification === "estimated"`. Reasons merge to one code with sorted sessions.
3. Interruption MUST NOT change eligibility, allocation math, allocated/unallocated values, measured/estimated/unavailable labels, conservation, `evictionCount`, `overlappingAttribution`, or collector termination reasons. No fabricated token; no timestamp, ordinal or event `reason` text as authority.
4. An interruption that cut short no attributed work (no retained call, call already terminal, or no estimated row) produces no reason. A zero-step session whose only terminal evidence is interruption remains `final`/`legitimate_empty_session`; with any loss record/counter it is `unavailable` by §8.
5. Interruption is not a collector termination and MUST NOT emit `stream_abort`, `consumer_error` or `collection_error`. Existing `allocation_incomplete` from allocation status or correlation cancellation dedupes into the same code.

### 3.5 New §24 — `4C-L-17` unavailable-weight classification

1. Authorization is limited to the `allocationClass` expression at `src/allocation/engine.ts:93`, its JSDoc in `src/allocation/types.ts:46-52`, the builder rollup predicate in `src/report/snapshot.ts:408-425`, and named tests. No allocation math, status precedence, reason-code set, producer path or schema field changes.
2. Every `AllocationRow` has `allocationClass:"unavailable"` when `eligible !== true` **or** `weight === null`; otherwise `"estimated"`. Expression: `entry.eligible && entry.weight !== null ? "estimated" : "unavailable"`. This covers nested/ineligible calls and all invalid weight forms (`NaN`, negative, fractional, unsafe, non-number).
3. `AllocationResult.status` is unchanged: zero eligible → `incomplete`/`no_eligible_calls`; all weights unavailable → `unavailable`/`all_weights_unavailable`; mixed → `final` with the unavailable residual disclosed by `unattributedOutput` and row reason `weight_unavailable`. A separate mixed-step non-final change is out of scope.
4. Conservation is byte-identical: denominator, largest remainder and residual unchanged; an `unavailable` row always has `allocated:0`; nominal WIDTH share is never redistributed. `unattributedOutput` includes the unavailable share.
5. The builder rollup predicate additionally requires `row.allocationClass === "estimated"`; `rollupMcpScoped()` is unchanged. A row with `weight:null` cannot increment rollup `calls` or lower `minConfidence`.
6. `schemaVersion:2`, 20-code union, status enum and additive optional fields unchanged. `assertSnapshotV2()` may gain the test-only invariant `allocationClass === "unavailable" ⇒ allocated === 0`.

## 4. Shared finality and interaction rules

- All four items reuse existing closed codes (`allocation_incomplete`, `call_conflict`). `mergeReasons()` dedupes by code and merges sorted sessions; one cause must not produce two codes.
- Status precedence from contract §8 is preserved: steps present → `incomplete` on any hard signal; zero steps → `unavailable` on any hard signal, otherwise `final` with `legitimate_empty_session` only when terminal evidence covers all seen sessions.
- `legitimate_empty_session` MUST NOT co-occur with any loss reason from these four items.
- No item may create an eviction record, change F4C-01 counters, or reinterpret `tool:capacity`/`tool:age`.
- No item may change correlation summary semantics, assistant fallback availability, collector termination classification, or Phase 4B P0 lifecycle/allocation logic.

## 5. Required tests

Full catalog is in `docs/phase-4c-2-plan.md`. Minimum per item:

| Item | Reproduction | Regression | Boundary | Integration |
|---|---|---|---|---|
| `4C-L-14` | finalize-flush missing-after + measured step ⇒ `incomplete`, `allocation_incomplete`, row `unavailable`/0 | terminal/interrupted calls and late durable upgrade stay untouched | mixed step, 300 sessions, zero steps, age/cap eviction not double-labeled | plugin-shaped cleanup + privacy scan |
| `4C-L-15` | before(5)+after completed(6)+before(2) ⇒ canonical ordinal2, terminal preserved, weight preserved | MT-05/MT-05b, tests 7/8/8b/10, `4C-R-15` byte identity | conflicting identity, repeated duplicates, evidence >32 | measured-step and zero-step snapshots |
| `4C-L-16` | hook-confirmed INTERRUPTED + estimated row ⇒ `incomplete`, `allocation_incomplete` | completed-then-interruption stays terminal; no call; age-proof | before hooks, no calls, no estimated row, 100 duplicate interruptions | plugin-shaped flow + privacy scan |
| `4C-L-17` | A no weight / B weight 20 / output 100 ⇒ A `unavailable`/0, B `estimated`/55 | nested/ineligible/all-valid unchanged | zero eligible, all unavailable, zero output, 200 shuffled cases | rollup `calls:1`, conservation, schema helper |

Cross-finding tests must cover: missing-after + terminal evidence; duplicate terminal preservation + missing-after; interruption + zero-step/eviction; unavailable weight + eviction + rollup; all four simultaneous; one-cause-one-code dedupe; schema v2 and conservation.

## 6. Acceptance criteria

1. All four items reproduce red on the accepted Phase 4C-1 baseline and pass after Build.
2. No `final` snapshot contains an attributed finalize-flush missing-after call or an interrupted estimated call.
3. Duplicate replacement preserves terminated lifecycle, weight, evidence and stale-seq guard; no Phase 4B tool invariant regresses.
4. Unavailable-weight rows are `unavailable`/0; conservation and all-valid estimates are byte-identical; rollup excludes them.
5. No new reason code, no schema bump, no removed/renamed field; `assertSnapshotV2()` passes.
6. All 415 accepted tests remain green; new tests pass; all 11 runtime scripts pass; privacy/bounds hold.
7. Nemotron approves the amendment and the implementation with no unresolved critical finding.

## 7. Out of scope

F4C-06, F4C-07, F4C-09, F4C-10, F4C-11/12, collector-dropped malformed steps, live RSS/heap, dispose draining, SIGKILL, live duplicate delivery, L0/high MCP confirmation, provider-parallel scheduling, UI/pricing/tokenizer/telemetry/DB/dependencies/commits. No Phase 4C-3 or later gate is authorized.

## 8. Frozen Build authorization recommendation

NVIDIA Nemotron 3.5 Lightning Free independently re-verified all four findings against source and reviewed both planning documents. It confirmed: source grounding; report §6 option 1 as the correct narrow resolution; exactly bounded scope; precise, deterministic, privacy-preserving and timestamp-free semantics; correct reuse of existing reason codes with no schema bump; complete reproduction/regression/boundary/integration and cross-finding tests; non-overlapping ownership; sound sequencing; honest runtime classification; and no expansion into the deferred backlog.

An initial condition about `test/allocation-engine.test.ts:271-277` was withdrawn after source verification: `src/allocation/engine.ts` never reads `lifecycle`, the test helper always supplies `eligible:true`, and the MISSING_AFTER eligibility change is in the plugin, not the engine. No existing test change is required.

Nemotron verdict: **AMENDMENT READY FOR APPROVAL**. No unresolved findings. The freeze is complete; implementation still requires explicit user Build authorization.
