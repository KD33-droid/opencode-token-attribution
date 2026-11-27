# Gate 1 — Agent A independent evidence report (Phase 3D)

**Role:** Agent A, independent researcher/auditor. **Mode:** RESEARCH/AUDIT ONLY.
**Target:** OpenCode CLI v2.4.1, `@opencode/plugin@2.4.1` / `@opencode/client` / `@opencode/schema` 2.4.1.
**Owned file:** this document only. No probe scripts, fixtures, production files, global config, or dependencies were modified.

## Tool-policy compliance

Local pinned declarations and repository evidence were used first. No external docs were needed, so Crawl4AI was not called; Firecrawl was not used; no credentials and no global config were touched. Live runtime evidence was gathered by (a) running the existing, unmodified script `test/validate-phase3d-gate1.sh` once, and (b) read-only reproductions of its three cases with the same existing fixtures, preserving the probe's own JSONL output in `<smoke-dir>/`. The retained retry log was supplied at `<smoke-dir>/retained.jsonl` and read only.

## Evidence sources (exact local paths)

| Kind | Path |
|---|---|
| Authoritative plan | `<plan-dir>/phase-3d-plan.md` (§4 identity, §8 flush, §13 retry, §20 Gate 1) |
| Frozen methodology | `docs/attribution-methodology.md` (§3.3, §4, §5, §10) |
| API evidence | `docs/api-verification.md` (Phase 2A §50–65; Phase 3C Gate 1 §95–114) |
| Runtime docs | `docs/smoke-test.md` (Phase 2A §47–80), `docs/phase-3b-report.md`, `docs/phase-3c-report.md`, `docs/usage-probe-report.md` |
| Collector code | `src/collect/allowlist.ts:27-29,46-49,63`; `src/collect/types.ts:12-39` |
| Observer plugin | `plugins/token-attribution/index.ts:135-151,162-181` |
| Correlator plugin | `plugins/token-attribution-correlator/index.ts:20-44,141-186` |
| Hook declarations | `node_modules/@opencode/plugin/dist/promise/tool.d.ts:22-34,35-62` |
| Tool schema | `node_modules/@opencode/schema/dist/tool.d.ts:20-35,40-51,91-99` |
| Event declarations | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:214,2035-2056,2093-2117,2118-2143,2225-2244,2245-2264,2265-2288,2289-2309,2577-2607,2893-2904,3035-3085` |
| Durable log semantics | `node_modules/@opencode/schema/dist/event.d.ts:8-23,49-53` |
| Gate 1 probe (unmodified) | `test/validate-phase3d-gate1.sh`, `test/fixtures/gate1-probe-plugin/index.ts`, `test/fixtures/opencode.gate1.jsonc`, `test/fixtures/fake-model-server.mjs` |
| Fresh runtime logs | `<smoke-dir>` (script PASS), `<smoke-dir>/{success,nonzero,unknown}.jsonl` |
| Retained retry log | `<smoke-dir>/retained.jsonl` (20 rows) |

---

## 1. Native identity correlation across hooks and durable events

**Pinned (VERIFIED):** the fields exist with these types on both channels.

- Hooks: `execute.before`/`execute.after` carry `sessionID: Session.ID`, `messageID: SessionMessage.ID`, `id: Tool.CallID`, `tool`, `agent`, `codemode` (`plugin/dist/promise/tool.d.ts:36-61`). `after` adds `status: "completed"|"error"`.
- Durable events: `session.tool.input.started` (`:2225-2244`), `called` (`:2265-2288`), `success` (`:3035-3059`), `failed` (`:3060-3085`) all carry `sessionID`, `assistantMessageID`, `id`, in `data`; `step.started` (`:2035-2056`) and `step.ended` (`:2093-2117`) carry `sessionID`/`assistantMessageID`.
- Project projection maps the hook `id` and event `id` to the same `callID` field (`src/collect/allowlist.ts:28-29`; observer `plugins/token-attribution/index.ts:139,149,167,177`).

**Not pinned:** no declaration states that hook `messageID` equals event `assistantMessageID`, that hook `id` (`Tool.CallID` brand) equals event `id` (plain `string`), or that equality holds across all tools/steps. Brand identity is compile-time only; no cross-channel equality guarantee exists.

**Runtime evidence (RUNTIME-OBSERVED):** in every fresh run, for the single native `shell` call, `sessionID`, `assistantMessageID`/hook `messageID`, and `callID` were byte-identical across all five records.

| Run | Hook before | Hook after | input.started | called | success/failed | IDs equal |
|---|---|---|---|---|---|---|
| success (fresh) | seq 6 | seq 7 | seq 4 | seq 5 | success seq 8 | yes |
| non-zero exit | seq 6 | seq 7 | seq 4 | seq 5 | success seq 8 | yes |
| unknown tool | seq 6 | absent | seq 4 | seq 5 | failed seq 7 | yes |
| retained retry, final attempt | seq 12 | seq 13 | seq 10 | seq 11 | success seq 14 | yes |

Example (fresh success, `<smoke-dir>/success.jsonl`): `sessionID=ses_gate1_agent_a`, `assistantMessageID=msg_2123efbfb001YF9s8UzLA4s3U1`, `callID=call_smoke_1` on seq 4–8; `toolName` from the event equals `tool` from the hook (`shell`); `codemode:false`. The retained retry log shows the same equality for its final attempt (`msg_2123f1cbb0010N4WI9cDml1MxL`, `call_smoke_1`, seq 10–14). This matches Phase 2A (`docs/smoke-test.md:71-73`).

**Conclusion:** exact matches are **observed, not guaranteed**. They held in all tested single-call scenarios; multi-tool, parallel, MCP, nested Code Mode, and subagent scenarios remain assumption-based.

---

## 2. Lifecycle ordering — pinned vs observed

**Pinned (VERIFIED):** event types and shapes exist; durable events carry `durable.seq`, a "position in one aggregate's durable log" (`schema/dist/event.d.ts:8-23`; `client/.../types.d.ts:214`). `session.tool.input.delta` and `session.tool.progress` are **ephemeral** (no `durable`); `input.ended`, `called`, `success`, `failed` are durable. Ephemeral vs durable are declared (`schema/dist/event.d.ts:33-39,49-53`). There is **no declaration** ordering hooks relative to durable events, or ordering `called` before hooks, or ordering tool terminal events before `step.ended`.

**Observed (RUNTIME-OBSERVED)** — arrival order from the probe's own monotonic `seq` (not timestamps):

```
step.started(3) → tool.input.started(4) → tool.called(5) → execute.before(6)
→ execute.after(7) → tool.success(8) → usage.updated(9) → step.ended(10)
```
(fresh success and non-zero logs identical; retained retry log: 3,5,7,9 = four `step.started`, then 10,11,12,13,14,15,16 = the same terminal sequence).
Failure variant: `... → input.started(4) → called(5) → before(6) → tool.failed(7) → step.ended(9)`, with **no** `execute.after` (fresh unknown log).

Phase 2A independently observed the same shape at seq 4–8 (`docs/smoke-test.md:64-69`).

**Conclusion:** the order `input.started → called → before → after → success/failed → step.ended` is **RUNTIME-OBSERVED only**; only event shapes and `seq` semantics are pinned. Treat ordering as fixture evidence, not a contract.

---

## 3. Flush barrier and retry finality

### 3.1 When producing-step measured output becomes available

- **VERIFIED (pinned):** `session.step.ended` is the first declared step event that *requires* `tokens` and `cost` (`types.d.ts:2093-2117`). `session.step.started` has no tokens/cost (`:2035-2056`); `session.retry.scheduled` has none (`:2289-2309`); `session.step.failed` has *optional* tokens/cost (`:2118-2143`).
- **RUNTIME-OBSERVED:** output `20` first appears at `step.ended` (fresh success seq 10; retained retry seq 16). `session.usage.updated` shows `{input:100,output:20}` earlier (seq 9 / seq 15) but is a non-additive cumulative snapshot with no `durable` (consistent with Phase 3C, `docs/phase-3c-report.md:10,16,53`); the second step's `step.ended` has all-zero buckets while its preceding `usage.updated` still shows `100/20`, confirming the snapshot is cumulative, not per-step.

### 3.2 Are all tool lifecycle records available by `step.ended`?

**RUNTIME-OBSERVED yes in every run:** all tool records for the step arrived before `step.ended` (fresh success 4–8 < 10; non-zero 4–8 < 10; unknown 4–7 < 9; retained retry 10–14 < 16). **Not pinned.** Hooks and durable events are independent channels; no declaration guarantees a terminal tool record cannot arrive after `step.ended`.

### 3.3 Can a reliable "all calls collected" barrier be derived without timestamp heuristics?

**No — not from pinned declarations.** Contributing evidence:

1. `session.idle` was subscribed (`test/fixtures/gate1-probe-plugin/index.ts:27`) but **never observed** in any one-shot run — no idle row in any fresh log or the retained log. This matches `docs/phase-3c-report.md:10,97` ("idle not observed"). An idle-based barrier is unavailable in one-shot runs.
2. `created` timestamps are **not monotonic** with delivery order. Fresh success: `usage.updated` seq 9 `created=...884` > `step.ended` seq 10 `created=...872`. Retained retry: `usage.updated` seq 15 `created=...420` > `step.ended` seq 16 `created=...414`. Any "wait until quiet" or timestamp-threshold barrier is unsafe.
3. The retained retry path shows **four `step.started` events for one `assistantMessageID`** spanning `created` 1795602455935 → 1795602471167 (~15.2 s), with retries at attempts 2/3/4. A barrier keyed on step-start count, attempt count, or elapsed time would fire wrongly.
4. Pinned `durable.seq` gives ordering *within one aggregate log*, not a cross-channel "all calls done" watermark.

**Defensible fallback (evidence-backed, not invented):** treat `step.ended` as the *availability point* for authoritative measured output, but perform final allocation at **cleanup/flush after all subscribed channels are drained**, and accept late durable tool records as **additive corrections** (never overwrite an accepted call; record conflicts). This is what the plan's "allocation computed at flush time… late calls emit corrections" (`phase-3d-plan.md:66`) requires. If a low-latency flush-at-`step.ended` rule is chosen, it must be labelled as relying on an unproven ordering assumption and must tolerate corrections.

### 3.4 Retained retry log: step key, finality, billability

The retained log contains: `step.started` at seq 3, 5, 7, 9 — all with the **same** `assistantMessageID` `msg_2123f1cbb0010N4WI9cDml1MxL` — interleaved with `retry.scheduled` attempts **2, 3, 4** (seq 4, 6, 8); only the final attempt (seq 9) produced tool events (10–14) and a measured `step.ended` (seq 16, `finish:"tool-calls"`, `tokens={100,20,0,{0,0}}`, `cost=0`). The following genuine step used a **new** `assistantMessageID` (`msg_2123f5a25001t1pyldeOh9o09I`, seq 17–19).

**(a) Does this validate or invalidate `(sessionID, assistantMessageID)` as a unique step key?**

- **Invalidated as an attempt-level / step-start key:** four `step.started` events share one key. Code that creates one step record per `step.started` will over-count attempts.
- **Validated as the finality/usage-record key:** there is exactly **one** `step.ended` with measured tokens for that `assistantMessageID` (seq 16), and the next real step uses a new ID. This is runtime confirmation of the documented policy "reused `assistantMessageID` → supersede by higher durable `seq`, never add" (`docs/attribution-methodology.md:3.3,§4`; `docs/phase-3c-report.md:8,45`; `phase-3d-plan.md:38,102`).
- **Classification:** `(sessionID, assistantMessageID)` is a **request/finality key, not an attempt key** — RUNTIME-OBSERVED. Attempt identity must be stored as metadata (durable `seq`/`attempt`) under that key, never as separate billable steps.

**(b) Retry finality and flush barrier implications**

- `session.retry.scheduled` carries `sessionID`, `assistantMessageID`, `attempt`, `at`, `error` — **no tokens, cost, or callID** (VERIFIED, `types.d.ts:2289-2309`). Retry events are lifecycle only and change no counter; `attempt` is never a multiplier.
- Finality is established by the terminal event (`step.ended` seq 16 here), **not** by `step.started`, retry count, or elapsed time. A retry-scheduled event must not trigger measurement or flush.
- The final-attempt ordering `tool.success(14) → step.ended(16)` is compatible with flush-at-`step.ended` *in this fixture*, but the four prior `step.started` events prove that "all step-start events seen" is not a valid readiness signal. Combined with §3.3 (no idle, timestamp inversion, no pinned cross-channel order), the defensible rule remains **flush-at-cleanup with step.ended as the output-availability trigger and late-record corrections**.

**(c) Are pre-final retry `step.started` events billable/measured?**

**No.** Evidence:
1. Pinned: `session.step.started.data` has no `tokens`/`cost` (`types.d.ts:2035-2056`) — structurally incapable of carrying measured usage.
2. Pinned: `session.retry.scheduled.data` has no `tokens`/`cost`/`callID` (`:2289-2309`).
3. Runtime: in the retained log the three earlier `step.started` events (seq 3, 5, 7) have **no** `step.ended`, no tool events, and no usage rows attributable to them; the only measured bucket for that `assistantMessageID` is seq 16.
4. The `usage.updated` rows are cumulative snapshots (no `durable`) and are repeated unchanged in the second step, so they cannot be split across attempts.
5. No `session.step.failed` appears in this log. If one did carry optional tokens (`types.d.ts:2138-2139`), Phase 3C treats it as a partial measured bucket — but that case is **UNVERIFIED at runtime here** and must not be assumed.

Attributing tokens to pre-final retry `step.started` events would fabricate measured data. They are lifecycle/attempt metadata only.

---

## 4. Failure / lifecycle edge evidence

| Edge | Classification | Evidence and reasoning |
|---|---|---|
| Non-zero shell exit → hook `status:"completed"` + durable `success` | **RUNTIME-OBSERVED** | `docs/smoke-test.md:78-80`; fresh `nonzero.jsonl` seq 6–8 (`after.status="completed"`, `session.tool.success`). Pinned declaration permits `status:"error"` (`tool.d.ts:55-61`) but does not map non-zero exit to it. Semantic success stays `lifecycle_completed_unknown`. |
| `execute.after.status:"error"` actually occurring | **UNVERIFIED** | Declared (VERIFIED), never observed in any fresh or retained run. |
| Before-only unknown tool (`tool.before` + `session.tool.failed`, no `tool.after`) | **RUNTIME-OBSERVED** | `docs/smoke-test.md:80,84-85`; fresh `unknown.jsonl` seq 4–7 (`failed` `errorType:"tool.execution"` at seq 7, no after hook). Hook still yields a weight (`nameBytes 21 + argBytes 51 + 16 = 88`). |
| Missing-after state in general | **UNVERIFIED (universal)** | Observed only for the unknown-tool path; `MISSING_AFTER` is a design state (`phase-3d-plan.md:34`), not a pinned/observed universal rule. |
| Retry event shape / no tokens / no callID / attempt-as-metadata | **VERIFIED (shape) + RUNTIME-OBSERVED (occurrence)** | `types.d.ts:2289-2309`; retained log seq 4,6,8 (attempts 2/3/4, same `assistantMessageID`, four `step.started`). Per-attempt token semantics remain **UNVERIFIED**. |
| Duplicate / reordered delivery | **VERIFIED (detection primitives), UNVERIFIED (runtime occurrence)** | `durable.seq` and `Event.ID` enable detection (`schema/dist/event.d.ts:8-14`; `src/collect/{collector,dedup}.ts` policy); no duplicate/out-of-order rows were observed in fresh runs. Phase 3C observed only filter-induced `collector.gap`, deliberately not treated as ambiguity (`docs/api-verification.md:85-93`). |
| Code Mode boundaries | **VERIFIED (fields), UNVERIFIED (nested runtime)** | `codemode` declared on hooks and `Tool.Context` (`tool.d.ts:39`; `schema/dist/tool.d.ts:33-34`); `grep` found **no `parentCallID`** in pinned declarations. `codemode:false` observed for native calls; nested/MCP/Code Mode hook behavior explicitly not verified (`docs/smoke-test.md:86`). |
| Cleanup / hook disposal | **RUNTIME-OBSERVED** | Every fresh log ends with `{"kind":"cleanup","hooks":2}` (seq 14 / 13 / 20); SIGKILL cleanup remains **UNVERIFIED**. |

---

## 5. Is `(sessionID, assistantMessageID, callID)` a safe key for the tested scenarios?

**Safe in the tested scenarios: RUNTIME-OBSERVED.** Across success, non-zero, unknown-tool, and the retained retry's final attempt, the three native IDs were exactly equal on every hook and durable tool record for the single call (§1 table). No synthetic IDs were needed.

**Where it remains assumption-based:**

1. **Cross-field equality is not pinned.** Hook `messageID: SessionMessage.ID` vs event `assistantMessageID: SessionMessageID`, and hook `id: Tool.CallID` (branded) vs event `id: string`, are only nominally similar; equality is observed, not declared.
2. **`assistantMessageID` is request-level, not attempt-level.** The retained log shows it reused across four `step.started` events and three retries (§3.4). The key is therefore safe for *one authoritative call per request*, but cannot distinguish attempts; attempt identity requires `seq`/`attempt` metadata.
3. **Retry re-emission of `callID` was not observed.** Only the final attempt emitted `call_smoke_1`. Whether a retry re-emits the same or a new `callID` is UNVERIFIED; the "first authoritative occurrence wins" dedup rule (`phase-3d-plan.md:38,102`) is a policy, not observed behavior.
4. **Untested domains:** multiple/parallel tool calls in one step (no collision or ordering proof), MCP tools, nested Code Mode calls (own IDs but no native parent linkage), subagent child sessions, and multi-location delivery. No runtime evidence supports or refutes key safety there.
5. **Channel mixing:** hooks and durable records share the same key by design; late/out-of-order records must be handled as corrections/conflicts, not naive merges. The key alone does not encode channel or arrival order.

**Recommendation for Gate 1 language:** state the key as "RUNTIME-OBSERVED on single-call fixture scenarios, including a retry path; not pinned as a universal identity guarantee." No allocation math or MCP identity design is offered here (other agents own those).

---

## Classification summary

| # | Claim | Classification |
|---|---|---|
| 1 | Hook and durable tool events expose `sessionID`, assistant message ID, call ID fields | **VERIFIED** (pinned declarations) |
| 2 | Those IDs are exactly equal across channels for the tested calls | **RUNTIME-OBSERVED** |
| 3 | `input.started → called → before → after → success/failed → step.ended` ordering | **RUNTIME-OBSERVED** (not pinned) |
| 4 | Durable `seq` = position in one aggregate log; ephemeral vs durable split | **VERIFIED** |
| 5 | `session.step.ended` is first declared event with required tokens/cost | **VERIFIED** |
| 6 | All tool lifecycle records present before `step.ended` in tested runs | **RUNTIME-OBSERVED** (not pinned) |
| 7 | `session.idle` absent in one-shot runs; `created` timestamps non-monotonic | **RUNTIME-OBSERVED** |
| 8 | Reliable timestamp-free "all calls collected" barrier derivable from pinned APIs | **UNVERIFIED** (none exists) |
| 9 | Defensible fallback = flush-at-cleanup + step.ended availability + late corrections | Evidence-backed recommendation (§3.3) |
| 10 | Non-zero exit → `status:"completed"` + durable success | **RUNTIME-OBSERVED** |
| 11 | Unknown tool → before + `failed`, no after | **RUNTIME-OBSERVED** |
| 12 | `status:"error"` occurrence | **UNVERIFIED** (declared only) |
| 13 | Retry shape: `attempt`, no tokens/cost/callID; reused `assistantMessageID`; 4 `step.started` | **VERIFIED (shape) / RUNTIME-OBSERVED (occurrence)** |
| 14 | `(sessionID, assistantMessageID)` unique per finalized step but reused across retry attempts | **RUNTIME-OBSERVED** (retained log) |
| 15 | Pre-final retry `step.started` events are lifecycle-only, non-billable | **VERIFIED (no token fields) + RUNTIME-OBSERVED (no bucket)** |
| 16 | Finality from `step.ended`, not retry events / step-start count / time | **RUNTIME-OBSERVED** |
| 17 | Duplicate/reordered runtime occurrence | **UNVERIFIED** |
| 18 | `codemode` field declared; no `parentCallID` anywhere | **VERIFIED** |
| 19 | Nested Code Mode / MCP / subagent hook behavior | **UNVERIFIED** |
| 20 | `(sessionID, assistantMessageID, callID)` safe for tested scenarios; assumption-based elsewhere | **RUNTIME-OBSERVED / UNVERIFIED** (qualified) |

## Bottom line for Gate 1

The blocking probe (`test/validate-phase3d-gate1.sh`) passes, and independent reproduction confirms it. The exact-ID correlation and observed lifecycle ordering hold across success, non-zero-exit, unknown-tool, and a real retry path; the step-usage key survives retries **only** as a finality/supersede key, and pre-final retry step-start events must not be billed. The flush barrier cannot be derived from pinned APIs without assumptions: use `step.ended` for output availability and flush at cleanup with late-record corrections. Everything marked UNVERIFIED needs a documented fallback before any of it is treated as fact.
