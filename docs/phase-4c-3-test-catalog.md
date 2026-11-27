# Frozen Phase 4C-3 replay test catalog (102 tests + frozen 4C-R-23)

**Status:** FROZEN. Authoritative catalog. Fields per row: ID | Contract requirement | Module | Initial state | Stimulus/permutation | Expected | Invariants | Class | Type | Existing coverage | Proposed addition | Runtime deps.

Complete scenario-to-ID reconciliation is in `docs/phase-4c-3-plan.md` Appendix A (103 IDs: 92 agent + 10 Main + frozen 4C-R-23; 36/36 scenarios mapped).

## Agent A — allocation & output serialization (20)

| ID | Contract | Module | Initial | Stimulus | Expected | Invariants | Class | Type | Existing | Proposed | Runtime |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 4C-A-01 | §8 shuffled byte identity | allocation/engine | 1 step, 5 mixed calls | reverse + 3 interleavings | identical JSON.stringify(result) | rows callID-sorted; reasons sorted; conservation | [I] | U | allocation-engine:283-296 | add explicit byte equality | none |
| 4C-A-02 | methodology §7 tie-break | engine | output5, equal weights z/a | shuffle | residual same callIDs | a before z; sum=output | [I] | U | allocation-engine:81-96 | 3-way exact tie; ordinal leg unreachable | none |
| 4C-A-03 | amendment §22 canonical | engine | dup(10,ord1),dup(999,ord9),b | fwd/rev/interleave | canonical weight10 | one dedup reason; canonical-projection byte identity | [I] canonical | U | allocation-engine:183-226 | equal-ordinal identical-field case | none |
| 4C-A-04 | §24.2 class rule | engine/types | mixed eligibility/nested/null weight | shuffle | excluded rows unavailable/0 | reason precedence; rows sorted | [I] | U | codemode:83-150 | combine four classes | none |
| 4C-A-05 | §24.4 WIDTH/conservation | engine | output100 A84 Bnull Cineligible Dnested | shuffle | A=84, unallocated=16 | conservation; no redistribution | [I] | U | allocation-engine:137-155 | assert denominator via exact values | none |
| 4C-A-06 | §8 reasons canonical | engine | invalid output/missing callID/bad identity | shuffle | identical reasons | sorted/dedup; status fixed | [I] | U | allocation-engine:111-131 | permute invalid weights | none |
| 4C-A-07 | serializer canonical | serializer | decoded objects reordered keys/arrays | 100 permutations | identical WeightMeasurement | bytes=name+arg+16 | [I] | U | allocation-serializer:159-173 | array permutation battery | none |
| 4C-A-08 | serializer fail-closed | serializer | cycles/getters/toJSON/depth33 | shuffled hostile inputs | identical arg_serialization_failed | no user code; no content | [I] | U | allocation-serializer:190-307 | replay fail-closed cases | none |
| 4C-A-09 | Gate1 byte count | fixture vs prod serializer | battery | same inputs both modules | equal outputs | closed reasons | [I] coverage | U | gate1-serialization (fixture) | differential test | none |
| 4C-A-10 | §14 shuffled signals | snapshot builder | calls/evictions/unavailable/diagnostics | permute each array | byte-identical snapshot | reasons sorted; conservation | [I] | I | 4C-LX-06 (calls only) | permute all arrays | none |
| 4C-A-11 | §8.2 one-code-one-cause | snapshot | four allocation_incomplete sources | shuffle sources | one code, sorted session union | helper passes | [I] | I | 4C-LX-05 | overlapping session union | none |
| 4C-A-12 | builder step permutation | snapshot | 2 steps + paired results | permute both, then steps alone | byte-identical | stepKey lookup dominant | [I] | I | none | add both permutations | none |
| 4C-A-13 | §4.6 unavailable steps | snapshot | conflict+malformed unavailable steps | shuffle | byte-identical sorted output | disjoint; candidates<=16 | [I] | I | helper:48-52 | add permutation | none |
| 4C-A-14 | §24.5 rollup filter | snapshot+rollup | estimated/unavailable/ineligible/non-MCP rows | shuffle no duplicate pairs | byte-identical rollup; calls=1 | class filter; conservation | [I] | I | 4C-L17-C-02 | mixed-row assembly | none |
| 4C-A-15 | F4C-11 deferral | rollup-scoped | duplicate pair differing allocated | reverse | may differ; assert bounds only | MCP-only; no unresolved/high | [O] | U | mcp-rollup-scoped:49-57 | document non-invariant | live dup unverified |
| 4C-A-16 | §8 no timestamp | snapshot types/builder | SnapshotInput shape | timestamp permutation attempt | no timestamp field; reasons unchanged | structural scan | [I] | U+I | 4C-LX-06 no-op | replace with shape assertion | none |
| 4C-A-17 | conservation | snapshot | measured+unavailable+fallback step | shuffle | conservation true; unattributedOutput stable | per-step+aggregate | [I] | I | helper:67-69 | add fallback/orphan case | none |
| 4C-A-18 | §24 end-to-end | snapshot | A null weight B20 output100 | shuffle calls | A unavailable/0 excluded from rollup; B55 | rollup calls=1 | [I] | I | 4C-L17-R1/C-02 | byte compare in harness | none |
| 4C-A-19 | correlation summary determinism | snapshot+summary-finality | 2 sessions affected keys | shuffle summary.sessions | reasons byte-identical | one correlation_degraded | [O] reasons[I] | I | summary-finality:63-90 | assert reason identity | none |
| 4C-A-20 | §10 privacy replay | all modules | sentinel-bearing non-authoritative fields | all permutations | no sentinel emitted | closed codes | [I] | U+I | 4C-L17-F01 | central sentinel scan | none |

## Agent B — collection/ordering (24)

| ID | Contract | Module | Initial | Stimulus | Expected | Invariants | Class | Type | Existing | Proposed | Runtime |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 4C-B-01 | §8 identical durable replay | dedup/collector/snapshot | fresh; 2 steps 3 calls | stream + exact duplicates | no state change; byte snapshot | seenDurable stable | [I] | U | collect-dedup:27-36 | byte equality | none |
| 4C-B-02 | conflict first-wins | dedup/collector | fresh | A then B same (agg,seq), reverse | first retained; one conflict signal | one value/key; no silent second | [O] value/[I] signal | U | collect-dedup:38-45 | permutation pair | none |
| 4C-B-03 | §6.6 saturation | dedup/correlator/summary | bound session | 1026 conflicts both orders | counter 1024; saturated | one reason/detail | [O] count/[I] reason | U | f4c04:216-217 | collector→summary | none |
| 4C-B-04 | §8 gap/ooo [O] | dedup/collector | fresh | [1,4] vs [4,1] | different gap/ooo split | same seenDurable/max seq | [O] | U | collect-dedup:56-62 | explicit difference | none |
| 4C-B-05 | no backfill | dedup/collector | lastSeq4 | 3,3,5 | ooo once then duplicate then emit | lastSeq monotonic | [O] | U | collect-dedup:64-72 | none | none |
| 4C-B-06 | session isolation | dedup | fresh | same seq two aggregates | independent counters | per-agg lastSeq | [I] | U | collect-dedup:119-136 | none | none |
| 4C-B-07 | LRU victim [O] | dedup | cap2 A/B | order1/order2 + replay | recency protected; evicted re-emits | size<=cap; no eviction counter | [O] | U | collect-dedup:95-117 | assert survivor property | none |
| 4C-B-08 | no synthetic keys | dedup/allowlist | fresh | null/credential eventID twice | always emit; seenEphemeral=0 | no credential retained | [I] | U | collect-dedup:83-93 | sentinel scan | none |
| 4C-B-09 | projection determinism | allowlist | adversarial.json | raw key-order permutations | identical normalized events | no content | [I] | U | collect-allowlist:14-25 | permutation equality | none |
| 4C-B-10 | fail-closed durable | allowlist/collector | fresh | malformed durable + valid | droppedMalformed exact | projectEvent null | [I] | U | collect-allowlist:81-120 | none | none |
| 4C-B-11 | accounting (D3) | collector | fresh | mixed primary/derived/dup/drop | input=dropped+dup+primaryEmitted | emitted=array length | [I] | U | collect-collector:65-75 | corrected identity | none |
| 4C-B-12 | gap metadata-only | collector/correlator/snapshot | bound session | gap vs conflict vs ooo | gap no reason; others degrade | gapSignals diagnostic | [I]/[O] | U+I | phase4c2-correlation-loss | use collector-derived events | none |
| 4C-B-13 | termination | collector/snapshot | fresh collectors | natural/abort/throw/stop/streaming | one-shot enum; one code | partial=state!=natural | [I] | U | f4c05:14-74 | error-after-abort; streaming | none |
| 4C-B-14 | replay boundary restart | collector | two factories | cycle1 stop, cycle2 same seq | no cycle1 state | seenDurable resets | [I] | U | collect-collector:111-146 | cross-cycle diff | none |
| 4C-B-15 | cap saturation | dedup | cap100 | 1..100, replay1, 101..250 | LRU victim; size<=100 | bound; no silent unique drop | [O]/[I] | U | collect-dedup:95-117 | scale 100/250 | none |
| 4C-B-16 | fallback bounds/key | fallback-availability | fresh | 4096 keys+1; 300 sessions | FIFO stable; arrays 256 sorted | collision-safe key | [I] | U | f4c03:160-191 | tuple distinction | none |
| 4C-B-17 | fallback identity | assistant-message/fallback | mock ctx | in-progress→finalized; conflicting ID | no burn pre-final; conflict null | no inferred identity | [I] | U+I(SR) | f4c03:40-108 | none | pinned content unverified |
| 4C-B-18 | ambiguous fingerprint F-01 (contract tension recorded) | plugin/fallback/snapshot | retained call, rank1 step, terminal | same id F1 then F2 | unavailable session + reason; non-final; contract §5.3 tension between "not already available" and "ambiguous marks S unavailable" recorded | no winner invented | [I] | I(SR) | none (conflicts f4c03:151-157) | adjudicate F-01 P0 | mock ctx only |
| 4C-B-19 | shuffled signals | collector/snapshot | 2 steps 3 calls derived+drops | canonical + 3 shuffles | byte-identical snapshot | reasons sorted; conservation | [I] | U/I | 4C-LX-06 | collector-stage driver | none |
| 4C-B-20 | timestamp variants | collector/plugin/snapshot | logical stream | vary created/at | normalized records equal; snapshot stable | no clock authority | [A]/[I] | U | f4c05 | derived-variant pair | none |
| 4C-B-21 | restart isolation | collector/dedup | two cycles same session | cycle1 partial, cycle2 full | no retained keys | empty state intersection | [I] | U | partial cycle tests | snapshot diff | none |
| 4C-B-22 | ephemeral ID reuse F4C-06 | dedup | fresh | two sessions same event.id | second suppressed (document) | no token cross-flow | [O]/deferred | U | none | negative doc test | none |
| 4C-B-23 | durable unbounded | dedup | fresh | 10k unique durable | size grows 10k (document U) | no silent drop | [O]/deferred | U | none | no failing bound test | synthetic only |
| 4C-B-24 | full pipeline replay | all collect+builder | synthetic session fixed ordinals | canonical+3 shuffles+dups | byte-identical; final; conservation | [O] divergences mapped | [I] | I(SR) | plan 4C-R-27 not built | full driver | no live claim |

## Agent C — ledger/finality (26)

| ID | Contract | Module | Initial | Stimulus | Expected | Invariants | Class | Type | Existing | Proposed | Runtime |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 4C-C-01 | 4B C1 | ledger | measured seq2 | identical replay; stale seq1 | no record/conflict | one row; conflictCount0 | [I] | U | ledger-core:1,9b | durable observable | none |
| 4C-C-02 | 4B C2 / F-03 | ledger+builder | conflicted/malformed | higher seq well-formed | supersede; view empty; final | conflicts=0 after resolution | [I] | I | ledger-core:374-386 | red test F-03 | none |
| 4C-C-03 | 4B C3 | ledger | seq3 A | seq2 B both orders | stale ignore both | correction symmetry | [I] | U | ledger-core:273-285 | correction count symmetry | none |
| 4C-C-04 | 4B C4 (conflict quarantine; no F-ID) | ledger | well-formed seq3 | 100 equal-seq conflicts | quarantine; 16 artifacts | no measured; no time authority | [I]/[O] | U | ledger-core:297-332 | authoritative fingerprint | none |
| 4C-C-05 | 4B C5 | ledger+builder | seq3 agg A | seq4 agg B; no durable | cross_aggregate/unknown_seq reason | equal_seq negative control | [I] | I | ledger-core:334-372 | negative control | none |
| 4C-C-06 | 4B C6 | ledger | measured seq2 | malformed seq3 | unavailable reason higher_seq_usage_absent | no conflict; no measured | [I] | U | F4C-02-03 | none | none |
| 4C-C-07 | §4.5 / F-04 | ledger | malformed then C6 result | replay identical malformed | C1 no-op after both | fingerprint normalized | [I] | U | F4C-02-05 a,b | red case c | none |
| 4C-C-08 | rank1>rank2 | ledger | rank2 fallback | rank1 well-formed/malformed | correction; rank1 wins | mutually exclusive | [I] | U | ledger-core:160-175 | malformed variant | fixture completeness unverified |
| 4C-C-09 | rank2 tie [O] | ledger | none | two rank2 both orders | first wins no conflict | measured count1 | [O] | U | ledger-core:4,4b | permutations | context unverified |
| 4C-C-10 | §4.6 caps | ledger | none | 100 conflicts varied created | 16 artifacts dedupe | cap16; at non-authority | [I]/[O] | U | F4C-02-06 | dedupe key assertion | none |
| 4C-C-11 | §4.6 views | ledger+builder | 5 sessions 130 malformed | fixed order | 16/session 64 total sorted | truncated true; total130 | [I] | I | F4C-02-07 | builder truncated assert | none |
| 4C-C-12 | §4.4 | builder | conflict+malformed | shuffle views | step_conflict+authoritative_usage_unavailable | one code each | [I] | U | X-11 | mixed step | none |
| 4C-C-13 | §3.3/3.5 | eviction+builder | zero calls/steps | tool capacity+age records; then remove records | unavailable two codes; counter backstop | overlapping true | [I] | I | X-01,4C-L-13 | record+counter combined | none |
| 4C-C-14 | §3.4/D7 | eviction-records | retained/seen/unseen | ledger cap records+stop_flush+assistant-ID-only | hard/hard/benign/hard | overlap gate closed | [I] | U | 4C-L-10/11 | assistant-ID case | none |
| 4C-C-15 | §3.2/§9 | eviction-records | none | unknown basis/unsafe IDs/65 per session/4097 | fail closed; dedupe; FIFO; truncated | caps 64/4096 | [I] | U | X-10 cap | unknown basis cases | none |
| 4C-C-16 | §3.5/§9 / F-06 (incl. `evictionStore.truncated()`) | builder+eviction store | no retained IDs | records trimmed; `truncated()` true; ledger expired5 | non-final backstop | no loss hidden; trim flag plumbed | [I] | I | none | red F-06; add truncated plumbing | none |
| 4C-C-17 | §12/D6 | builder | rank0 stop_flush | ledgerSteps1 | final legitimate; evictionCount pinned | benign flush not eviction | [I] | I | 4C-L-11 status | adjudicate count | none |
| 4C-C-18 | §18.6/D5 | builder | fractional unallocated values | shuffle | byte-identical | float sum stable | [I] | U | F4A-P0-05-14 | fractional permutation | none |
| 4C-C-19 | §8.2/8.5 | builder | multiple causes per code | shuffle causes | sorted codes/sessions; one detail | one cause one code | [I] | U | X-08 | detail precedence | none |
| 4C-C-20 | §8.3/8.4 | builder | zero steps | terminal only; hard reason; unavailable result | final/unavailable mapping | legitimate never with loss | [I] | U | F4A-P0-05-08/09 | ambiguity case | none |
| 4C-C-21 | amendment §24 | builder | unavailable+estimated rows | row permutation | unavailable0; rollup excludes; status mixed final | conservation | [I] | I | 4C-L-17/18 | negative control | none |
| 4C-C-22 | §4/§8 | ledger+builder | negative residual/conflict/missing snapshot | repeated reconcile | diagnostics only; status unchanged | read-only residual | [I] | U | R1-R11 | verdict-only final | none |
| 4C-C-23 | §1/§8.4 | ledger+builder | measured through C1/C2/C4/C6+cap | authority sequence | conservation every retained step | no clamp/fabricate | [I] | I | 4C-L-10 | bytes across C2 | none |
| 4C-C-24 | §8.5 | builder | all channels firing | shuffle | single status; unique sorted codes | no false final | [I] | U | X-08 | include F-03 resolved conflict | none |
| 4C-C-25 | §12/F-03 | ledger+builder | conflict then C2/C6/eviction | build | no step_conflict; conflictCount current | one cause one code | [I] | I | none | red F-03 | none |
| 4C-C-26 | §10/§14 | plugin-shaped | real ledger+eviction+views | emit/shuffle/build | sentinel-free; bounded fields | privacy | [I] | I | F4C-02-09 | combined F-03/F-04/F-06 | host invocation unverified |

## Agent D — correlation/tool/MCP (22)

| ID | Contract | Module | Initial | Stimulus | Expected | Invariants | Class | Type | Existing | Proposed | Runtime |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 4C-D-01 | §8 byte replay | correlation | fresh correlator | identical replay twice | records+snapshot deepEqual | no double emit | [I] | U | correlation.test.ts | whole-replay deepEqual | none |
| 4C-D-02 | §4 binding | correlation | 2 steer prompts | permutations | bound vs promptless/ambiguous | no forced pick | [O] | U | tests5,14 | permutation pair | none |
| 4C-D-03 | §4 terminal | correlation | active prompt+bound step | succeeded/idle permutations | first terminal wins | no second terminal record | [O] | U | test315-333 | 3x2 table | none |
| 4C-D-04 | §6.5 cancellation | correlation+builder | queued/steer prompt | cancel before vs after step | before no signal; after allocation_incomplete | no retro rekey | [O] | U+I | f4c04:136-173 | before-binding case | none |
| 4C-D-05 | §6.1/6.7 | correlation | prompt+bound step | gap/conflict/ooo separately | all return []; gap diagnostic only | gap never reason | [O]/[I] | U | correlation.test:299-313 | combined zero records | none |
| 4C-D-06 | §9/F-02 (incl. `saturated`) | correlation+builder | 257 sessions bound+degraded; one saturated counter | ingest all; build | non-final backstop for dropped session and saturation | `sessionsTruncated` and `saturated` consumed | [O]/[I] | U+I | f4c04:201-225 | red F-02; add saturated case | none |
| 4C-D-07 | §22.2/F-05 | tools | two starts same triple | reorder nested codemode true vs false+weight | byte-identical incl codemode/weight | lowest ordinal; sticky confirm | [I] | U | 4C-L15-05/06 | red F-05 | live dup unverified |
| 4C-D-08 | §6/§22.4 | tools+plugin | low-ordinal nested call | high-ordinal non-nested start | codemode stays true; no weight inherit | no nested estimated row | [I] | U+I | CM-05,allocation-codemode | F-05 regression | live dup unverified |
| 4C-D-09 | §12 terminal rank | tools | one call | all rank pairs + changed status | rank max; same-channel first wins | one conflict | [I]/[O] | U | tools-lifecycle:137-185 | 4x4 matrix | none |
| 4C-D-10 | §22 terminal preservation; taxonomy carve-out | tools | ordinal5+completed6+ordinal2 | all 3! permutations | canonical projection byte-identical (key, ordinal, terminal, weight, counts, allocation); raw `reason`/`evidence` order [O] normalized | one record/conflict | canonical [I], evidence [O] | U | 4C-L15-01..04 | third-order perms; exclude/normalize evidence order | none |
| 4C-D-11 | §21 missing-after | tools+builder | open call | finalize then EXPIRED/evicted/INTERRUPTED | only flush is missing-after | no double label | [I] | U+I | main-gate:168-193 | post-finalize interruption | cleanup timing unverified |
| 4C-D-12 | §23 interruption | tools+builder | hook-confirmed estimated call | interruption before/after finalize | before non-final; after correction | no stream reason/counter | [I]/[O] | U+I | 4C-L16-*,cross:104 | red D3 | live late interruption unverified |
| 4C-D-13 | §3/§9 eviction | tools+store+plugin | maxCalls2, 3 starts | fwd/rev; trim 64/4096 | evicted record; calls[]; backstop | terminal preserved | [I] | U+I | f4c01:28-139 | plugin-shape byte check | none |
| 4C-D-14 | §10 resolver purity | mcp | frozen snapshots | 3 repeats; reverse lists | deepEqual identities | no clock/state | [I]/[O] locale | U | mcp-collision:49-61 | repeatability; D4 | late connect timing unverified |
| 4C-D-15 | 4B P0-02 class filter | mcp | 11 classes | shuffle | only 4 MCP classes; unresolved low | no generic unresolved | [I] | U | phase4-p0-02 | exhaustive matrix | none |
| 4C-D-16 | F4C-11 deferral | rollup-scoped | duplicate pair differing | reverse | first wins; document [O] | class filter before dedupe | [O] | U | mcp-rollup-scoped:49-57 | document only | live dup unverified |
| 4C-D-17 | cross-session pooling | rollup-scoped | parent+child same callID | same/different server | pooled vs two buckets | dedupe by session+call | [O] | U | mcp-rollup-scoped:59-86 | document only | none |
| 4C-D-18 | §6 Code Mode/subagent | mcp+allocation | nested/container/subagent/durable rows | shuffle with MCP | excluded from rollups | no invented linkage | [I] | U+I | mcp-identity:287-314 | combine with D-08 | none |
| 4C-D-19 | methodology §9 subagent | tools+mcp+builder | parent+child reused callID | full finalize snapshot | no parent token pooling; 3 tuples | conservation per step | [I] | U+I | tools-lifecycle:329-339 | builder-level snapshot | parallel scheduling unverified |
| 4C-D-20 | §13 cleanup | plugin | mock ctx stage spies | cleanup once | exact stage order; failure reason | idempotent stage | [I] | I/SR | main-gate:4C-L-20 | stage order spy | host invocation unverified |
| 4C-D-21 | §8 deterministic output | snapshot+producers | all channels firing | shuffle+timestamp variants | byte-identical; one code each | 20-code union; conservation | [I] | U+I | cross:4C-LX-05/06 | all-channel shuffle | none |
| 4C-D-22 | §10 privacy | snapshot+records | sentinel IDs/bases | full ingest→snapshot | no sentinel/content | safe scalars | [I] | U+I | f4c01:170-194 | normalization assertions | none |
