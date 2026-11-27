# Phase 4C-0 — Reliability Remediation Contract (FROZEN pending Nemotron review)

**Mode:** Build — CONTRACT ONLY. No implementation source, test, script, fixture, config or dependency change is authorized by this document.
**Project:** `<project>`.
**Authoritative references:** `<plan-dir>/phase-4c-plan.md`, `docs/phase-4b-contract.md`, `docs/phase-4b-report.md`, `docs/attribution-methodology.md`, current source and tests.
**Baseline:** Phase 4B ACCEPTED; typecheck PASS; `npm test` 356/356 PASS; 11 credential-free runtime scripts PASS (4B); schema `schemaVersion:2`; git no commits; global config unchanged.

This contract supersedes `phase-4c-plan.md` §11's statement that the closed reason union has 18 codes (it becomes 20 by reviewed additive amendment in §11 below) and §16's file ownership (updated in §16). All other plan semantics remain authoritative.

---

## 1. Scope and explicit exclusions

**In scope:** bounded, content-free signal plumbing and finality classification needed to remediate F4C-01…05, plus the tests and diagnostics strictly required to prove them.

**Excluded:** new UI/dashboard, pricing, tokenizer, external telemetry, durable history DB, new dependencies, global config changes, commits, the general P1 backlog (except bounded caps explicitly required by §9), any change to allocation math (`src/allocation/engine.ts`), any change to the five Phase 4B P0 fixes without a demonstrated source-grounded regression, and any timestamp-based authority.

Every remediation must: preserve conservation (`allocated + unallocated == output` for retained steps); fabricate no measurement; preserve measured/estimated/unavailable labels; eliminate false `final`; remain bounded; remain deterministic where the contract says so; and retain no raw prompt, argument, result, error, path or credential content.

## 2. Exact source-grounded reproductions

### F4C-01 — evicted call invisible to finality
`evictForCapacity()` deletes the victim from `state.calls` (`src/tools/correlator.ts:426-442`, delete at `:433`); `expireForAge()` does the same (`:407-419`). `listCalls()` maps only `state.calls.values()` (`:867-869`). Plugin `finalizeAttribution()` uses `listCalls()` (`plugins/token-attribution-correlator/index.ts:328`) and builds `calls` from measured-step tool calls only (`:446`), so `SnapshotInput.calls` never contains `evicted:true`. The builder guard `src/report/snapshot.ts:150-155` is dead in integration; `overlapsAttribution()` (`:105-121`) requires a retained call/step. With `evictionRecords:[{sessionID:"S",callID:"C",basis:"tool:capacity"}]`, zero steps and terminal evidence, current result is `final`/`legitimate_empty_session`. With a measured step in another session, current result is `final` with no reasons. Verified by source and by existing tests `test/phase4-p0-04.test.ts:127-171`, `test/phase4-p0-05-snapshot-finality.test.ts:271-290`.

### F4C-02 — malformed authoritative step invisible to finality
`handleStepEnded()` creates a rank-1 step with `tokens`/`costUSD` labelled `unavailable` for malformed usage (`:505-511,605-611`), emits a `step` record `label:"unavailable"` with no token/cost fields (`:341-367`). `listMeasuredSteps()` excludes it (`:1057-1081`); `listConflictedSteps()` excludes it because there are no conflict artifacts (`:1084-1107`). Plugin surfaces only `listConflictedSteps()` (`plugin:329-333`). With terminal evidence, builder returns `final`/`legitimate_empty_session` (`snapshot.ts:207-216`). Independently verified read-only: malformed step yields `measured=0`, `conflicted=0`. Collector-dropped malformed events (`src/collect/collector.ts:85-89`) are a separate `dropped_event` path and are not this defect.

### F4C-03 — fallback identity and availability
Pinned `SessionMessageAssistant` has no `sessionID` (`node_modules/@opencode/client/dist/promise/generated/types.d.ts:3826-3853`) while `projectAssistantMessage()` requires one (`src/collect/assistant-message.ts:99-100`); plugin calls it without the known sessionID (`plugin:267`). Projection returns `null`, no availability diagnostics are updated (`plugin:265-278`), and `assistant_fallback_unavailable` (`snapshot.ts:189-198`) never fires. Separately, `seenAssistant.add(key)` occurs before successful ingestion (`plugin:269-272`), permanently burning an in-progress message that later finalizes (`ledger.ts:859-861` requires `timeCompleted`).

### F4C-04 — correlation degradation never reaches finality
`degradeSession()` mutates overlays only and emits no records (`src/correlation/correlator.ts:285-310`); `collector.*` derived events return `[]` (`:546-551`). Plugin `emitCorrelation()` forwards only `kind:"binding"` (`plugin:169-174`); gap is deliberately skipped (`:296-297`). Expiry/cancellation/terminal-downgrade corrections are JSONL-only (`:73-82,157-215,407-447,562-574`). Ledger keeps the last `high` binding (`ledger.ts:815-841`) and snapshot reports `promptConfidence:"high"` (`snapshot.ts:313-316`) with `final` status.

### F4C-05 — natural stream termination unobservable
Collector breaks on abort and on `raced.value.done` with no flag or counter (`src/collect/collector.ts:68-76,112-130`); `CollectorStats` has no termination field (`src/collect/types.ts:56-68`). Plugin maps `consumerTermination` from `cleanupStarted` (`plugin:461-463`), and cleanup always sets it before finalize (`:492`), making `"natural"` dead. A consumer-body error sets both `abort` and `"error"`, producing two reason codes (`snapshot.ts:141-146`).

## 3. F4C-01 remediation semantics — eviction visibility

1. **Never restore evicted/expired calls to `state.calls`, `listCalls()` or `SnapshotInput.calls`.** The `maxCalls` bound (`src/tools/correlator.ts:153`, default 4096) and Phase 4B terminal-retention fix remain intact. `ToolCallRecord.evicted` stays capacity-only and the dead `input.calls` guard at `snapshot.ts:150-155` is retained as defense in depth.
2. Formalize the existing producer channel as a named content-free `EvictionRecord` (type-only alias in `src/report/types.ts`): `{sessionID?, assistantMessageID?, callID?, stepKey?, basis}`. Shape is unchanged; `basis` is a closed allowlist: `tool:capacity`, `tool:age`, `collector:ephemeral`, and `ledger:<closed reason>` ∈ {`session_cap_eviction`, `step_cap_eviction`, `attempt_cap_eviction`, `aux_cap_eviction`, `age_cap`, `stop_flush`}. Unknown basis fails closed to `ephemeral_eviction_overlap` via `evictionReasonCode()` (`snapshot.ts:80-92`).
3. `classifyFinality()` MUST treat a `tool:` record as a hard loss **without** requiring `overlapsAttribution()`. Any `tool:` record sets `overlappingAttribution=true` (documented semantic broadening, no field rename) and emits `tool_call_capacity_eviction` or `tool_call_age_expiry` with the record's session.
4. `ledger:*` records keep the overlap gate **except** `ledger:stop_flush`, which remains benign (rank-0 flush carries no authoritative output). A `ledger:*` record for a session that is "seen" but has no retained step/call is hard (entire-session cap loss).
5. **Counter backstop:** if no accepted record exists but `toolSnapshot.evicted > 0` or `toolSnapshot.expired > 0`, emit the respective reason with `sessions:[]`. Trimmed or deduped detail can never hide a loss. Counters remain single-defined.
6. Status: steps present → `incomplete`; zero steps + any loss evidence → `unavailable` (never `final`, never `legitimate_empty_session`). `legitimate_empty_session` requires zero steps, zero loss records and zero loss counters.
7. Producer bounds in plugin: dedupe key `basis\0sessionID\0assistantMessageID\0callID\0stepKey` (NUL is collision-free for safe scalars); **64 records/session**, **4096 global**, FIFO trim; counters remain authoritative after trim.

## 4. F4C-02 remediation semantics — malformed-step visibility

1. Keep `listMeasuredSteps()` and `listConflictedSteps()` semantics unchanged (Phase 4B P0 regressions stay valid). Add `Ledger.listUnavailableSteps(): UnavailableStepView[]` as a **superset** used by the plugin.
2. Selection: rank ≥1, `supersededBy === undefined`, and either conflict artifacts exist (`basis:"conflict"`) or tokens/cost are not both `measured` (`basis:"malformed_authoritative_usage"`). Exclude rank-0 placeholders, measured steps and superseded steps. One record per step.
3. `UnavailableStepView` gains **additive optional** fields: `basis?: "conflict" | "malformed_authoritative_usage"` (default `"conflict"` for old producers) and `source?: SourceRef` (`{kind:"event",eventType:"session.step.ended"}` for malformed). Existing fields keep their names and types; `reason` uses the closed set {`conflicted_usage_unresolved`, `malformed_or_missing_tokens`, `malformed_or_missing_cost`, `higher_seq_usage_absent`}. No token/cost magnitude field is ever present for malformed basis.
4. **New additive reason code** `authoritative_usage_unavailable` (20th code, §11). Builder emits `step_conflict` only for `basis:"conflict"` and `authoritative_usage_unavailable` for malformed basis. `higher_seq_supersede_unresolved` remains limited to unknown/cross-aggregate candidates. Status: zero measured steps + malformed step → `unavailable`; mixed → `incomplete`. `conflictCount` is not incremented for malformed steps.
5. Supersession consistency: C2 higher-seq well-formed clears artifacts and re-admits; C6 higher-seq malformed becomes one malformed record with `reason:"higher_seq_usage_absent"`; C3 stale leaves the view unchanged; C4/C5 on malformed uses conflict basis. Repeated malformed replay MUST NOT create a false C4 conflict: normalize the incoming malformed fingerprint (`ledger.ts:508-510`) to the same `unavailable:<reason>:<reason>` form produced by `usageFingerprint()` (`ledger/state.ts:214-224`) and allow a C1 replay/no-op when reasons match.
6. Bounds: one record/step; candidates ≤16 (`MAX_CONFLICT_ARTIFACTS`); **16 records/session**, **64 total**, deterministic sort by `(sessionID,stepKey,assistantMessageID)`; additive `SnapshotInput.unavailableStepTotal?: number` and `SnapshotDiagnostics.unavailableSteps?: {total,emitted,truncated}`; `dropped.droppedSteps` keeps the true total. Plugin writes the same bounded `unavailable_step` markers.
7. Collector-dropped malformed `step.ended` remains covered only by `dropped_event`; no fabricated per-step record is created for data the collector never accepted.

## 5. F4C-03 remediation semantics — fallback identity and availability

1. Change projector to `projectAssistantMessage(input: unknown, sessionID?: string)`. When supplied, the call-site sessionID (from `ctx.session.context({sessionID})`) validates via `safeString` and supplies `projection.sessionID`; if the message also carries a differing `sessionID`, fail closed with `null`. Never infer identity from message content, index, timestamp or sessionID alone. When omitted, preserve current one-argument behavior for existing unit tests. All integrated call sites MUST pass the sessionID.
2. Dedupe key becomes collision-safe and bounded, e.g. `JSON.stringify([sessionID, assistantMessageID])` or length-prefixed tuple; ledger `stepKey` format is unchanged. `seenAssistant.add(key)` happens **only after** a finalized message is accepted by `ledger.ingestAssistantMessage()`; in-progress messages (`timeCompleted === undefined`) are skipped without burning the key or marking a session unavailable.
3. Availability definition: `availableSessions` gains S only if an inspection actually produced a rank-2 measured step; `context()` throw/non-array still marks `unavailableSessions` (preserved). At cleanup, S is added to `unavailableSessions` iff `needsFallback(S)` — S has a retained call whose `(sessionID, assistantMessageID)` has no rank-1 step — and S is not already available. Rank-1-covered sessions are never marked unavailable merely because no rank-2 step was ingested. Ambiguous duplicate IDs with differing token fingerprints mark S unavailable; no winner is invented.
4. Bounds: `seenAssistant` FIFO cap 4096; `availableSessions`/`unavailableSessions` deduped, FIFO cap **256**, sorted before emission. Additive optional `AssistantFallbackDiagnostics.truncated?: boolean`: when an attribution-relevant session cannot be recorded, builder still emits `assistant_fallback_unavailable` with `sessions:[]` so status is non-final.
5. Privacy: only IDs, booleans, counters and closed codes; no message text, error message, path or credential. Ledger strict key set and `timeCompleted` finality gate (`ledger.ts:58-61,117-129,859-861`) are unchanged.
6. Reuse existing `assistant_fallback_unavailable`; no new reason code. No runtime claim about pinned message content beyond the declared type; fixture-observed `sessionID` on messages is runtime evidence, not a guarantee.

## 6. F4C-04 remediation semantics — correlation degradation propagation

1. Preserve the intentional gap rule: `collector.gap` remains metadata-only, never a finality reason; it may be counted as diagnostic `gapSignals` only.
2. Add an **additive optional** `CorrelationSummary` to `Correlator.snapshot()` (call it `correlation`) with per-session entries `{sessionID, degraded, conflictSignals, outOfOrderSignals, expiredWithStep, cancelledWithStep, correctionsWithStep, affectedStepKeys, truncated, saturated}`, plus `gapSignals`, `expiryBasisCounts` (fixed six keys), `sessionsTruncated`. Increment at the exact sites that mutate overlays or emit expiry/correction records (`correlator.ts:73-82,128-138,157-215,179-192,203-215,285-310,320-354,407-447,546-551,562-574`). `affectedStepKeys` come only from prompts with bound `stepKeys`.
3. Plugin reads the summary at finalize (after `assistant_fallback` and `correlation_flush` stages) into additive optional `SnapshotDiagnostics.correlation`. `emitCorrelation()`'s binding-only forward rule is unchanged; ledger JSONL remains the append-only audit of the originally emitted binding.
4. **Confidence floor in the pure builder only:** for a call whose session is summarized and whose `stepKey ∈ affectedStepKeys` (or `truncated===true` for that session), downgrade `promptConfidence` from `high|medium` to `low` and set `promptBasis="correlation_degraded"`. Never upgrade, never change `promptKey`, tokens, allocation rows or conservation. Sessions with no retained step/call produce diagnostics only.
5. **New additive reason code** `correlation_degraded` (20th code, §11) with closed `detail` ∈ {`collector_conflict`, `collector_out_of_order`}. It fires for attributed sessions with conflict/out-of-order/degraded overlays. Expiry-with-bound-step, cancellation and terminal-downgrade corrections reuse `allocation_incomplete` with affected sessions. `stop_flush` without bound step and `gap` produce no reason.
6. Bounds: summary ≤256 sessions; `affectedStepKeys` ≤32/session, sorted, with `truncated`; counters saturate at 1024 with `saturated`; `expiryBasisCounts` fixed six keys; `gapSignals` capped 1024. No new plugin-level accumulating arrays.
7. Correlation counters MUST NOT feed `correctionCount`, `conflictCount`, `expiryCount` or `evictionCount` (`snapshot.ts:369-389`). No timestamp authority.

## 7. F4C-05 remediation semantics — stream termination

1. Add a separate accessor (do not change `CollectorStats` literals): `Collector.termination(): {state:"streaming"|"natural"|"abort"|"error"; partialConsumption:boolean}`. One-shot idempotent transition: `"natural"` iff `raced.value.done` observed (`collector.ts:76`); `"abort"` on abort race (`:75`), early stop (`:53`) or observed `aborted`; `"error"` in `catch` (`:112`) only if still `"streaming"`. `partialConsumption = state !== "natural"` — a fact about observing `done`, never an invented count of unread events. No timestamps, no ordinals.
2. Plugin mapping at finalize: `error`/`consumerError` → `"error"`; `"abort"` → `cleanupStarted ? "cleanup_stop" : "unexpected_abort"`; `"natural"` → `"natural"`; still `"streaming"` → `cleanupStarted ? "cleanup_stop" : "unexpected_abort"`. Set `collection.abort = true` **only** for unexpected abort; a consumer-body error no longer also sets `abort`.
3. One-cause-one-code precedence in `analyze()` (`snapshot.ts:137-146`): `consumerTermination==="error"` → `consumer_error` only (skip `collection_error`); else errors → `collection_error`; unexpected abort/`abort:true` → `stream_abort`. `cleanup_stop` and `natural` produce no stream reason. Existing `"unexpected_abort"` enum value is retained; no enum change.
4. `CollectionDiagnostics` gains additive optional `partialConsumption?: boolean`. Expected cleanup abort is not itself hard, but if it coincides with a bound-step flush (F4C-04 `expiredWithStep`/`cancelledWithStep`) or any loss record, the snapshot is non-final.
5. Privacy: enum + boolean only; no raw error text, paths or timestamps. `errorKinds` normalization (`plugin:120-123`) unchanged.

## 8. Shared finality semantics and precedence

Single deterministic algorithm in `src/report/snapshot.ts`; no `Date.now()`, `at` sort or ordinal as authority.

1. Gather hard signals from all channels: collection (§7), eviction/loss (§3), drops, ledger/tool conflicts, unavailable steps (§4), correlation (§6), assistant fallback (§5), cleanup failure.
2. Merge reasons by code with `mergeReasons()` (`:59-74`): one reason per code, sessions deduped/sorted, codes sorted; preserve closed `detail` for `correlation_degraded`. No duplicate reason from one cause.
3. Status:
   - `steps.length === 0`: `unavailable` if **any** hard reason, loss record/counter, unavailable-step record, or partial consumption with bound-step loss; otherwise `final` + informational `legitimate_empty_session` only when every seen session has observed terminal evidence. `legitimate_empty_session` never co-occurs with a loss signal.
   - all allocations `unavailable` → `unavailable`.
   - otherwise any hard reason or any `incomplete` allocation → `incomplete`; else `final`.
4. `measuredSteps`/`unavailableSteps` are disjoint; measured values are never overwritten; no clamping, zero-fill or redistribution. Consumers see `estimated`/`unavailable` exactly as before.
5. Cross-finding causes may both fire (e.g. eviction + degradation + cleanup failure) but status is one value and reasons are deduped by code.

## 9. Diagnostic retention bounds

| Channel | Bound | Overflow behavior |
|---|---|---|
| eviction records | 64/session, 4096 global, NUL-key dedupe | FIFO trim; counters backstop finality |
| unavailable steps | 16/session, 64 global, 16 candidates/step | deterministic cap; `truncated` diagnostic; true total in `dropped.droppedSteps` |
| correlation summary | 256 sessions, 32 affected stepKeys/session, counters 1024 | `sessionsTruncated`/`truncated`/`saturated` flags; conservative floor on truncation |
| fallback keys | 4096 `seenAssistant` FIFO | re-ingest of evicted finalized key is harmless (ledger dedupe) |
| fallback session arrays | 256 each, deduped/sorted | `truncated` → `assistant_fallback_unavailable` with `sessions:[]` |
| termination | one enum + one boolean | no growth |

These caps are per factory/plugin instance; no module-level mutable state is introduced.

## 10. Privacy requirements

All new records carry only safe-scalar IDs (`src/privacy/scalars.ts:10`), closed enums/codes, booleans and finite integers. Forbidden everywhere in new records: prompt text, tool arguments, tool results, error messages/bodies, raw finish text, paths, URLs, headers, credentials, raw event payloads. Error names remain normalized by `noteError()`. `SourceRef` carries only `{kind,eventType?}` or assistant ID. Every new test includes a sentinel/path scan over emitted JSONL and snapshots.

## 11. Snapshot schema v2 compatibility

- `schemaVersion` stays **2**; `targetVersion` stays `"2.4.1"`. No required field is removed, renamed or given a new meaning except the explicitly documented broadening of `diagnostics.evictions.overlappingAttribution` to "a loss signal affected this snapshot".
- The closed `FinalityReasonCode` union is amended additively from 18 to **20** codes by adding `authoritative_usage_unavailable` and `correlation_degraded`. This is a reviewed contract amendment under Gate 4C-0; consumers that ignore unknown codes remain forward-compatible. `assertSnapshotV2()` and `phase-4c-plan.md` §11 must be updated accordingly in Build.
- Additive **optional** diagnostic fields: `SnapshotInput.unavailableStepTotal?`, `SnapshotDiagnostics.unavailableSteps?`, `SnapshotDiagnostics.correlation?`, `CollectionDiagnostics.partialConsumption?`, `AssistantFallbackDiagnostics.truncated?`, `UnavailableStepView.basis?/source?`. None is required; serialized v2 fixtures without them remain valid (`4C-V-06`).
- No status-enum change (`final|incomplete|unavailable`), no `provisional`, no measured/estimated/unavailable relabeling.

## 12. Correction, conflict and loss semantics

- Ledger C1–C6 authority matrix (Phase 4B) is unchanged except malformed-fingerprint normalization (§4.5).
- `correctionCount` = tool correlator cumulative corrections only; `conflictCount` = tool + ledger conflicts; `expiryCount` = tool age + ledger expiries; `evictionCount` = explicit bounded-capacity losses. Malformed steps and correlation counters never increment these.
- A conflict remains a conflict until a higher-seq authoritative supersede resolves it; a malformed step remains unavailable until a well-formed higher-seq step supersedes it. No conflict is silently converted to estimated, and no loss is represented twice as the same count.
- Eviction/expiry is a bounded-state loss, not a lifecycle downgrade: terminal lifecycle is preserved on capacity eviction, age expiry remains age-only, and neither becomes a fabricated `measured` value.

## 13. Cleanup and termination semantics

Cleanup order remains `collector_stop → hook_dispose → consumer_join → registry_refresh → assistant_fallback → correlation_flush → ledger_flush → reconciliation → finalize`. Plugin gathers correlation summary and fallback availability at finalize, after the relevant stages. A failed stage still contributes `cleanup_incomplete`; missing summary data must not be read as "no degradation" — if `correlation_flush` failed, `cleanup_incomplete` alone forces non-final. Expected cleanup abort is classified `cleanup_stop` with `partialConsumption:true`; unexpected abort is `unexpected_abort` + `stream_abort`; consumer error is `error` + `consumer_error` only. No post-finalization state mutation is introduced by this contract; cleanup idempotence remains a deferred P1 item (F4C-10).

## 14. Test requirements for every finding

All tests are content-free, deterministic and use existing test patterns; no runtime script is executed during contract freeze. Each finding needs: reproduction (must fail on baseline), regression (existing behavior preserved), boundary (cap reached/exceeded), integration (plugin-shaped `SnapshotInput` or mock ctx), failure conditions, and expected status/reason codes.

| Finding | Reproduction | Regression | Boundary | Integration | Failure conditions / expected |
|---|---|---|---|---|---|
| F4C-01 | `4C-F01-01/02/03`: zero steps + `tool:capacity`/`tool:age` + terminal evidence ⇒ baseline `final`; measured step elsewhere + eviction record ⇒ baseline `final` | legitimate-empty fixture stays `final`; existing overlap fixture stays `incomplete` | 64/session, 4096 global, duplicate records, counter backstop | `maxCalls:2` emitted evicted record with `calls:[]` (plugin shape) ⇒ non-final | Any `final` with loss record/counter; `legitimate_empty_session` with loss; privacy leak; cap violation |
| F4C-02 | malformed first event, valid tokens + absent cost (collector-reachable), C6 malformed ⇒ baseline both views empty and `final` | C2 re-admit clears view; `listConflictedSteps()` semantics unchanged | 100 malformed steps, 16 candidates, repeated malformed replay no false conflict | plugin + builder mixed measured/malformed ⇒ `incomplete` | `final` with unavailable rank≥1 step; fabricated token; conflictCount inflated; cap violation |
| F4C-03 | pinned-shaped finalized message; in-progress→finalized; missing/unsafe ID; empty context; `context()` throw control | rank-1-covered session produces no fallback reason; R5 control preserved | duplicate IDs, 300 sessions, 256 cap + `truncated` | mock-ctx full flow + cleanup, privacy scan | fabricated identity; `seenAssistant` burned pre-finality; `final` over missing fallback; leaked content |
| F4C-04 | bind high then derived conflict ⇒ baseline `final`/high | derived signal before binding stays `ambiguous`/low, no double reason | 100 conflicts, >32 stepKeys, >256 sessions, saturated flags | mock-ctx flow ⇒ `incomplete`, `promptConfidence:"low"`, `promptBasis:"correlation_degraded"` | high confidence retained; `final` over degraded attribution; gap becomes a reason; unbounded state |
| F4C-05 | natural end vs cleanup abort ⇒ baseline both `cleanup_stop`; unexpected abort mislabeled | existing builder enum mapping tests; one-cause-one-code | stop-before-iteration, hanging iterator, consumer throw vs collector error | mock-ctx emit snapshot with `consumerTermination:"natural"`, `partialConsumption:false` | `natural` unreachable; expected abort labeled error; two reasons from one cause |

**Cross-finding tests (required):** eviction + terminal evidence; malformed usage + terminal evidence; fallback failure + tool calls; correlation degradation + otherwise measured attribution; natural termination + zero-step; natural termination + incomplete session; expected abort vs unexpected consumer failure; all signals simultaneous; cleanup failure interacting with loss diagnostics; shuffled signals byte-identical. Expected statuses follow §8; all new statuses must satisfy `assertSnapshotV2()`.

## 15. Test sequencing and dependencies

1. **4C-0 (this gate):** contract freeze + reason-code amendment approved; no edits.
2. **4C-1a:** shared type amendments (`src/report/types.ts`, `assertSnapshotV2`) by main; must land before any producer/consumer edit.
3. **4C-1b:** Agent A implements collector/correlator/ledger/tool producers and their unit tests (F4C-01 producer caps, F4C-02 view, F4C-03 projector, F4C-04 summary, F4C-05 termination accessor).
4. **4C-1c:** Agent B implements plugin plumbing and `buildAttributionSnapshot`/`classifyFinality` consumption plus builder tests.
5. **4C-1d:** Agent C replay tests and Agent D lifecycle/isolation tests against the frozen interfaces.
6. **4C-1e:** main integration, all 356 existing tests + new tests + 11 runtime scripts; privacy scans; Nemotron review.
No step may begin before its predecessor's tests pass. A failing reproduction on baseline is required before remediation is accepted.

## 16. File ownership for subsequent implementation

| Owner | Files | Scope |
|---|---|---|
| Main | `src/report/types.ts`, `src/report/index.ts`, `test/phase4c-contract-helper.ts`, `docs/**`, runtime scripts, final verification | shared types, reason-code amendment, contract helper, integration, adjudication |
| Agent A | `src/collect/**`, `src/correlation/**`, `src/ledger/**`, `src/tools/**` | producer signals, summaries, views, bounds, unit tests |
| Agent B | `src/report/snapshot.ts`, `plugins/token-attribution-correlator/index.ts` | plugin plumbing, finality classification, builder tests |
| Agent C | `test/phase4c-replay-*.test.ts` | deterministic replay harness only |
| Agent D | `test/phase4c-lifecycle-*.test.ts`, `test/fixtures/**` | lifecycle/isolation tests and fixtures only |

No overlapping edits. This supersedes `phase-4c-plan.md` §16.

## 17. Acceptance criteria for each finding

- **F4C-01:** every tool eviction/expiry forces non-final even with zero retained IDs; legitimate-empty never co-occurs with loss; records bounded and deduped; counter backstop proven; `maxCalls` unchanged; no evicted call restored to active rows.
- **F4C-02:** every rank≥1 unavailable step appears in `unavailableSteps` or diagnostics with bounded content-free fields; zero measured + malformed ⇒ non-final; C2/C6 consistent; repeated malformed replay does not inflate conflicts; no fabricated number.
- **F4C-03:** all integrated call sites pass sessionID; conflicting identity fails closed; in-progress messages can later finalize; availability is based on actual rank-2 ingestion; arrays bounded; `assistant_fallback_unavailable` fires for attributed uncovered sessions.
- **F4C-04:** post-binding degradation/expiry/cancellation/terminal-downgrade downgrades confidence and forces non-final; gap remains metadata-only; summary bounded; counters do not feed other counts; no token mutation.
- **F4C-05:** four termination classes distinguishable; natural observable in integration; expected abort not labeled natural/error; unexpected abort and errors non-final; one cause → one code; additive `partialConsumption` present and bounded.

## 18. Phase-level acceptance criteria

1. All five findings reproduce red on baseline and pass after authorized Build.
2. `npm run typecheck` PASS; `npm test` ≥356 + all new tests PASS; all 11 runtime scripts PASS; privacy scans clean.
3. `assertSnapshotV2()` passes every snapshot; `schemaVersion:2`; 20-code closed union; additive fields optional; no field removal.
4. Conservation holds for all retained steps; no fabricated/clamped/redistributed tokens; measured/estimated/unavailable labels preserved.
5. No new unbounded state; all caps and truncation/saturation flags verified.
6. No timestamp authority; deterministic where required; order dependence labeled `[O]`.
7. No global config, credentials, dependencies, commits or banned scope; Phase 4B P0 logic unchanged except reviewed amendments here.
8. Nemotron review PASS with no unresolved critical finding; `docs/phase-4c-report.md` records results and Gate 4C-1 authorization.

## 19. Deferred items

F4C-06 derived-key collisions; F4C-07 unbounded dedup/plugin sets; F4C-08 `MISSING_AFTER` finality; F4C-09 double-labeled loss metrics; F4C-10 cleanup idempotence/hook-dispose/finalize-failure paths; F4C-11/12 order-dependent rollup/correlation behavior; collector-dropped malformed steps' per-step visibility; live RSS/heap measurement, dispose draining, SIGKILL, live duplicate delivery, L0/high MCP confirmation, provider-parallel scheduling. These are documented risks, not scope of Gate 4C-1 unless a blocking F4C-01…05 test cannot pass without them.

## 20. Explicit Build gate for 4C-1

**Gate 4C-0 is FROZEN only after Nemotron independently approves this contract.** No implementation source, test, script, fixture, config or dependency may be modified before that approval and an explicit Build task from the user. If Nemotron finds an unresolved critical issue, this contract must be revised and the gate stops. On approval, Gate 4C-1 authorization is limited exactly to §14–§17 and the ownership boundaries in §16.

**Nemotron review/adjudication:** NVIDIA Nemotron 3.5 Lightning Free independently reviewed the contract, the aligned plan and the referenced source. All ten review checks were **CONFIRMED**: the five findings are source-grounded; remediation semantics are sound and mutually consistent; the two additive reason codes and optional diagnostics are a defensible forward-compatible v2 amendment; bounds include counter backstops; finality precedence is complete and timestamp-free; privacy rules are adequate; test/sequencing/ownership are complete and non-overlapping; scope discipline holds; acceptance criteria are valid.

Nemotron verdict: **APPROVE — GATE 4C-0 CONTRACT FREEZE APPROVED.** No blocking issues and no unresolved critical findings. Adjudication: ACCEPT all reviewer confirmations; no finding rejected, downgraded or left unresolved. The documented behavioral changes (stricter `legitimate_empty_session`, broadened `overlappingAttribution`, one-cause-one-code termination precedence) are intentional remediations. `assertSnapshotV2()` and the plan's reason-code count are explicit Build-time tasks under §15.1.

**Implementation authorization:** NOT granted by this document. Execution of §14–§17 requires an explicit Build task from the user; stop after contract freeze.
