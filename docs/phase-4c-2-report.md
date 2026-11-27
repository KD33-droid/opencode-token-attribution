# Phase 4C-2 report — Frozen loss propagation gate

**Status:** implementation, verification and independent review complete. ACCEPTED.
**Mode:** BUILD. Project: `<project>`. No commit.

## 1. Frozen scope references

- `docs/phase-4c-contract.md` (original frozen contract)
- `docs/phase-4c-amendment.md` (frozen amendment: `4C-L-14`, `4C-L-15`, `4C-L-16`, `4C-L-17` only)
- `docs/phase-4c-2-plan.md` (frozen authoritative implementation plan)
- `docs/phase-4c-1-report.md` (accepted baseline)
- `<plan-dir>/phase-4c-plan.md` (original catalog and gate sequencing)

## 2. Preflight and baseline

- Git `master`, no commits; global config mtime unchanged (`2026-11-25 12:52:34 +0530`).
- OpenCode `v2.4.1`; plugin `@opencode/plugin@2.4.1`; TypeScript `5.9.3`; `@types/node` `24.19.2`.
- Frozen-document hashes verified; no frozen document altered during implementation.
- Baseline `npm run typecheck` PASS; `npm test` **415/415 PASS**.
- Ownership followed the frozen plan, not the suggested decomposition: Main owned `4C-L-14`/`4C-L-16` and shared integration; Agent A owned `4C-L-15`; Agent D owned `4C-L-17`/`4C-L-18`; Agents B/C owned validation tests. This adjustment is required by frozen plan §3.

## 3. Implementation summary

### 3.1 `4C-L-14` MISSING_AFTER (Main)
- Added `isFinalizeFlushedMissingAfter()` in `src/report/snapshot.ts`, gated on `lifecycle:"MISSING_AFTER"`, `semanticOutcome:"unavailable"`, `reason` prefix `finalize_flush_no_terminal`, evidence `"finalize"`, and no `evicted` flag. Age expiry (`EXPIRED:*`) and capacity eviction remain separate channels.
- Plugin eligibility (`plugins/token-attribution-correlator/index.ts`) now returns `false` for such calls; no engine math change.
- Builder emits `allocation_incomplete` for attributed sessions with finalize-flush missing-after calls; 256-session cap with `sessions:[]` backstop. No new reason code.
- Added additive optional `evidence?: string[]` to `ToolAttributionRecord` and copied evidence in the plugin so the frozen authority signal is observable. Schema remains v2 with 20 codes.

### 3.2 `4C-L-15` duplicate callID (Agent A)
- `canonicalForDuplicate()` in `src/tools/correlator.ts` now merges into the stored record instead of deleting and recreating it. Lowest `startedOrdinal` remains canonical; terminal/state facts, weight, evidence and `notedBases` are inherited; `codemodeConfirmed` is sticky; evidence union is capped at 32 with closed `evidence_truncated`; exactly one `duplicate_call_id_conflict` note and one `recompute()`.
- Hook/durable duplicate call sites pass a normalized `DuplicateStart`; follow-up hook assignment uses `Math.min`. No `makeCall()`/`evictForCapacity()` on merge. No rollup-dedupe change.

### 3.3 `4C-L-16` interruption (Main)
- Builder emits `allocation_incomplete` for retained `INTERRUPTED` calls whose allocation row is `estimated`. Eligibility, token values, labels, conservation, eviction counters and collector termination reasons are unchanged.
- Interruption that cut short no attributed work produces no reason; zero-step interruption-only sessions remain `final`/`legitimate_empty_session`; interruption never emits a stream reason.

### 3.4 `4C-L-17` / `4C-L-18` unavailable weight (Agent D)
- `src/allocation/engine.ts:93` now uses `entry.eligible && entry.weight !== null ? "estimated" : "unavailable"`. JSDoc updated. Math, status precedence and reason set unchanged.
- Builder rollup predicate now requires `row.allocationClass === "estimated"`; unavailable rows cannot inflate rollup `calls` or `minConfidence`.
- `assertSnapshotV2()` gained the test-only invariant `allocationClass === "unavailable" ⇒ allocated === 0`.
- Allocation engine/codemode test helpers were updated only where they encoded the frozen defect; no other assertion weakened.

## 4. Gate-specific catalog results

| ID | Test/probe | Result | Evidence/limitation |
|---|---|---|---|
| `4C-L-01` | `test/phase4c2-collection-loss.test.ts` | PASS | exact drop counts; `dropped_event`; no content leak |
| `4C-L-02` | same | PASS | `errors=1`; throwing `onError` swallowed |
| `4C-L-03` | same | PASS | natural vs cleanup abort; `partialConsumption` true/false |
| `4C-L-04` | `test/phase4c2-main-gate.test.ts` | PASS | single `consumer_error` even with `abort=true` |
| `4C-L-05` | `test/phase4c2-correlation-loss.test.ts` | PASS | gap metadata-only; no reason |
| `4C-L-06` | same | PASS | `correlation_degraded`; floor to low; values unchanged |
| `4C-L-07` | same | PASS | `allocation_incomplete`; `stop_flush` benign |
| `4C-L-08` | same | PASS | cancellation downgrades; no stale high confidence |
| `4C-L-09` | `test/phase4c2-ledger-loss.test.ts` | PASS | malformed step visible; `authoritative_usage_unavailable` |
| `4C-L-10` | same | PASS | ledger cap expiry → `ledger_step_eviction_overlap` |
| `4C-L-11` | same | PASS | rank-0 `stop_flush` benign |
| `4C-L-12` | main gate | PASS | `tool_call_age_expiry`; non-final |
| `4C-L-13` | main gate | PASS | `tool_call_capacity_eviction`; non-final |
| `4C-L-14` + `4C-L14-01…05` | main gate | PASS (5) | mixed/zero-step/age/cap/cap-backstop |
| `4C-L-15` + `4C-L15-01…10` | `test/phase4c2-tool-lifecycle.test.ts` | PASS (10) | terminal/weight/evidence preserved; reorder invariance |
| `4C-L-16` + `4C-L16-01…06` | main gate | PASS (6) | interrupted estimated row non-final; no token mutation |
| `4C-L-17` + `4C-L17-R1…F01` | `test/phase4c2-allocation-loss.test.ts` | PASS (22, incl. `4C-L-18`) | class rule, conservation, rollup exclusion |
| `4C-L-18` | allocation loss | PASS | distinct `allocation_incomplete`/`allocation_unavailable` mapping |
| `4C-L-19` | main gate | PASS | reconciliation diagnostic-only |
| `4C-L-20` | main gate | PASS | `cleanup_incomplete` |
| `4C-L-21` | `test/phase4c2-fallback-loss.test.ts` | PASS | attributed fallback miss → non-final |
| `4C-L-22` | same (+ mock-ctx integration) | PASS | key not burned pre-finality |
| `4C-L-23` | main gate | PASS | multi-loss dedupe/sort |
| `4C-L-24` | main gate | PASS | malformed + missing-after non-final |
| `4C-L-25` | main gate | PASS as documented | no credential-free fault-injection probe exists; runtime-unverified by frozen condition |

## 5. Cross-finding results

`test/phase4c2-cross-finding.test.ts` — 6/6 PASS:
- `4C-LX-01` MISSING_AFTER + terminal evidence never legitimate empty.
- `4C-LX-02` duplicate terminal preservation leaves only `call_conflict`.
- `4C-LX-03` interruption + zero-step + eviction stays `unavailable` via eviction with no stream reason.
- `4C-LX-04` unavailable-weight row and eviction remain distinct.
- `4C-LX-05` all four signals dedupe into a single `incomplete`.
- `4C-LX-06` shuffled inputs and timestamp-only variants byte-identical.

## 6. Test and regression results

- `npm run typecheck`: PASS.
- `npm test`: **487/487 PASS, 0 fail, 0 skipped**.
- New tests: 72 (collection 3, correlation 4, ledger 5, fallback 3, tool lifecycle 10, allocation 22, main gate 19, cross-finding 6).
- All Phase 3A–3E and Phase 4B regressions are included in `npm test` and pass; no prior assertion was deleted or weakened except the two allocation class assertions explicitly authorized by frozen amendment §24.
- Dedicated agent runs: B 7/7 + 84/84; C 8/8 + 74/74; D 49/49; A 10/10 + 40/40.

## 7. Runtime scripts

All 11 credential-free scripts exit 0 under isolated environments: `validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, `validate-phase3d-gate1.sh`, `validate-phase3d.sh`, `validate-phase3e-codemode.sh`, `validate-phase3e-mcp.sh`, `validate-phase3e-multi.sh`, `validate-phase3e.sh`, `validate-phase3e-subagent.sh`, `validate-usage-ledger.sh`, `validate-usage-probe.sh`.

Runtime-unverified: `4C-L-25` live stream fault injection, live duplicate/reordered delivery, SIGKILL, dispose draining, provider-parallel scheduling, host cleanup invocation, L0/high MCP confirmation, live RSS/heap. No claim is made beyond passing scripts.

## 8. Schema, privacy, bounds, conservation

- `schemaVersion:2`; 20-code reason union unchanged; status enum unchanged; additive optional `evidence` field only.
- No new reason code; `allocation_incomplete` and `call_conflict` reused under one-cause-one-code merge.
- No raw prompt, argument, result, path, credential or error-body content in new records; sentinel scans pass.
- New state: only additive optional evidence array on report records; all new derived signals computed from already-bounded inputs; 256-session backstops and 32-item evidence cap enforced.
- Conservation: exact for every retained measured step; unavailable rows allocated 0; no redistribution; `unattributedOutput` includes unavailable shares; rollups exclude unavailable rows.

## 9. Independent review

NVIDIA Nemotron 3.5 Lightning Free independently inspected source, tests, cross-finding integration, frozen documents and runtime evidence — not merely the summary. All ten review checks returned **CONFIRMED**:

1. Every catalog item `4C-L-01…25`, all sub-IDs and `4C-LX-01…06` exists and passes; `4C-L-25` follows its frozen conditional/runtime-unverified rule.
2. `4C-L-14`: `isFinalizeFlushedMissingAfter()` at `src/report/snapshot.ts:150-162`; plugin ineligibility at `plugins/token-attribution-correlator/index.ts:374-377`; `allocation_incomplete` at `snapshot.ts:270-272`; age/cap channels separate; 256-session backstop.
3. `4C-L-15`: deterministic field-wise merge at `src/tools/correlator.ts:574-616`; lowest ordinal canonical; terminal/weight/evidence/maxSeq preserved; one conflict note; no Phase 4B tool regression.
4. `4C-L-16`: interrupted estimated rows force `allocation_incomplete` at `snapshot.ts:273-285` with no token/eligibility/label/counter mutation; zero-step interruption stays legitimate empty; no stream reason.
5. `4C-L-17`/18: engine class rule at `src/allocation/engine.ts:93`; status unchanged; conservation byte-identical; rollup excludes unavailable rows.
6. Cross-finding integration passes; one-cause-one-code; no false final or fabricated tokens.
7. Schema v2: 20 closed codes, additive optional `evidence` only, no removed/renamed field; `assertSnapshotV2()` valid.
8. Privacy/bounds: sentinel scans clean; all caps/backstops enforced; no unbounded state.
9. No scope creep; only the four authorized items; no prior assertion weakened except the two authorized allocation class assertions.
10. Runtime evidence honestly reported; conservation exact; labels preserved.

No reviewer finding was rejected, downgraded or left unresolved.

## 10. Deferred findings and deviations

- Deferred and untouched: F4C-06, F4C-07, F4C-09, F4C-10, F4C-11/12, collector-dropped malformed steps, live RSS/heap, dispose draining, SIGKILL, live duplicate delivery, L0/high MCP confirmation, provider-parallel scheduling.
- Deviation note: frozen ownership map was followed over the suggested decomposition (Main for 4C-L-14/16, Agent A for 4C-L-15, Agent D for 4C-L-17). The additive optional `evidence` field was required to expose the frozen MISSING_AFTER authority; it does not change schema version or the closed reason union.

## 11. Final adjudication

**PHASE 4C-2 ACCEPTED.** All frozen catalog items and cross-finding tests pass (487/487 total), typecheck passes, all 11 credential-free runtime scripts exit 0, the four amendment-authorized findings are correctly implemented, schema v2 and its 20-code union are preserved, privacy/bounded-state/conservation/finality requirements hold, and independent Nemotron review returned ACCEPT with no critical unresolved finding. No commit was made.

Stop here: no Phase 4C-3 or later gate is authorized. Await explicit authorization.

## 12. Historical note

The earlier preflight-stop report was replaced by this gate report; its historical conflict and freeze chain remain recorded in `docs/phase-4c-amendment.md`, `docs/phase-4c-2-plan.md` and `docs/phase-4c-2-freeze-report.md`.
