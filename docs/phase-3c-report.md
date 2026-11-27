# Phase 3C completion report — Usage Ledger & Reconciliation

**Status:** complete. **Mode:** Build. **Target:** OpenCode v2.4.1, `@opencode/plugin@2.4.1`.
Authoritative plan: `<plan-dir>/phase-3c-plan.md`.

## 1. Gate 1 probe results

Blocking Gate 1 passed before ledger implementation. Fixture-only probe (`test/fixtures/usage-probe-plugin/index.ts`, config `test/fixtures/opencode.usage-probe.jsonc`, script `test/validate-usage-probe.sh`) ran twice with `USAGE_PROBE_VALIDATION_PASS`.

Observed event types: `session.step.started` (seq 6, 14), `session.usage.updated` (no durable), `session.step.ended` (seq 13, 19). Step 1: `tokens={input:100,output:20,reasoning:0,cache:{read:0,write:0}}`, `cost=0`, `finish="tool-calls"`. Step 2: all five buckets zero, `cost=0`, `finish="stop"`. Assistant messages via `ctx.session.context()` were finalized (`tokens` + `time.completed`) and matched the corresponding step values in this fixture. Model: `{providerID:"fake", id:"tool", variant:"default"}`. Not observed and therefore unverified: `step.failed`, compaction, retry, `session.idle`, priced cost. Full evidence: `docs/usage-probe-report.md`; pinned into `docs/api-verification.md`.

## 2. Actual runtime usage evidence

- Five token buckets are present in `step.ended`; zero buckets are explicit values, not absence.
- `cost` is finite `0` for the unpriced fixture provider; present measured zero, no pricing inference.
- `session.usage.updated` carries tokens/cost with no `durable` ref — non-additive snapshot.
- Assistant-message numbers equal step numbers in this fixture; equality is **not** promoted to a universal fact. Rank-based mutual exclusion is retained.
- Assistant messages are per-message and distinct from session snapshots.

## 3. Architecture implemented

- Pure ledger in `src/ledger/*` — no OpenCode imports, no estimates, no pricing, no tokenizer.
- Strict assistant-message projector in `src/collect/assistant-message.ts` with re-export from `src/collect/index.ts`.
- The existing correlator plugin (`plugins/token-attribution-correlator/index.ts`) now instantiates both correlator and ledger, feeds both from the single collector/prompt stream, writes correlation and ledger logs to separate env-configured sinks, and calls `ctx.session.context()` for assistant-message projections on `step.ended`.
- Observer plugin and Phase 3A collector/dedup/scalars remain unchanged.

## 4. Ledger schema

`StepUsageRecord`, failed-attempt records, `AuxUsageRecord`, `SessionSnapshot`, `ReconciliationResult`, `UsageValue<T>` and `StepBindingRef` implemented per plan. Token buckets and `costUSD` stay separate. Bindings are attached by value with `bindingVersion`; binding confidence is orthogonal to token labels.

## 5. Record identity

Keys: `step:<sessionID>:<assistantMessageID>`, `attempt:<sessionID>:<assistantMessageID>:<aggregateID>:<seq>`, `aux:<sessionID>:<source>:<seq|derivedOrdinal>`, `snap:<sessionID>`. No invented native IDs. Derived ordinals are labeled derived.

## 6. Dedup/conflict behavior

Collector dedups durable events by `(aggregateID,seq)` and ephemeral events by LRU event ID; ledger enforces one authoritative record per step key. Duplicate/replayed events change no total. Conflicting finalized usage keeps the first value, records the conflict, marks the record conflicted, and makes the affected `P` unavailable. Late/out-of-order events emit additive corrections; no silent overwrite.

## 7. Finalization semantics

Rank: `step.ended > finalized assistant message > step.failed > none`. Step event and fallback are mutually exclusive; fallback only applies when no step event exists. `step.failed` with usage is a partial measured bucket; without usage is unavailable. In-progress/interrupted/gap/no-terminal records are unavailable with reasons. `session.idle` is not a finalization prerequisite.

## 8. Retry handling

Retry events change no token counter; `attempt` is metadata only. Reused `assistantMessageID` supersedes by durable seq; new `assistantMessageID` is a distinct step. Per-attempt vs cumulative token semantics remain unverified and are not assumed.

## 9. Auxiliary usage

Compaction/generate/title are isolated in an auxiliary namespace. Title is always unavailable. Internal `usage.recorded` is never summed. No auxiliary usage enters step totals or tool allocation.

## 10. Snapshot handling

`session.usage.updated` and `SessionInfo.tokens/cost` are non-additive snapshots with a separate key namespace. Snapshot rows are recorded with `reason:"non_additive_snapshot"`.

## 11. Reconciliation behavior

`R = C − (P + F + A)` is computed session-locally and only with complete inputs. It is a **diagnostic alarm**, not an accounting identity. `{P,F,A}` disjointness is enforced; `{P,F,A} ⊆ C` is unproven and explicitly labeled `subsetOfC:"unproven"`. Residual is always labeled `unavailable`; positive residual is magnitude-only; negative residual is an alarm; no clamping or redistribution. `P/F/A` in the serialized row are **cost sums**, while `C` is a token snapshot; bucket residuals are computed internally for verdicts. This cost-level representation is intentional and documented in the ledger types.

## 12. Prompt association

Usage records attach Phase 3B bindings by value: `promptKey`, status, confidence, basis and bounded candidates. Promptless usage stays `promptKey:null`; ambiguous usage keeps candidate sets. No time-based or proximity association.

## 13. Privacy safeguards

Strict projector reads only approved assistant fields and fails closed on malformed nested structures. No prompt text, tool arguments/results, error messages, paths, credentials, metadata or raw responses are stored. Runtime scans for sentinel, `NEVER_REVEAL`, `Bearer`, `eyJ`, `sk-`, `command`, paths: clean across observer, correlator, ledger and probe logs. State bounds: 256 sessions, 1024 step records/session, 256 aux/session, 1 snapshot/session, LRU-based dedup; eviction emits explicit records.

## 14. Files created/modified

**Created:** `src/ledger/{types,state,ledger,index}.ts`, `src/collect/assistant-message.ts`, `test/ledger-core.test.ts`, `test/ledger-reconcile.test.ts`, `test/collect-assistant-message.test.ts`, `test/usage-ledger-runtime.test.ts`, `test/fixtures/usage-probe-plugin/index.ts`, `test/fixtures/opencode.usage-probe.jsonc`, `test/fixtures/opencode.usage-ledger.jsonc`, `test/validate-usage-probe.sh`, `test/validate-usage-ledger.sh`, `docs/usage-probe-report.md`, this report.
**Modified:** `src/collect/index.ts` (re-export), `plugins/token-attribution-correlator/index.ts` (ledger integration), `docs/api-verification.md` (Gate 1 evidence), `AGENTS.md` (phase note).
**Unchanged:** observer plugin, Phase 3A collector/dedup/scalars, `package.json`, `tsconfig.json`, global config.

## 15. Test results

- `npm run typecheck`: PASS (exit 0).
- `npm test`: **120 tests, 120 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo**.
- `./test/validate-usage-probe.sh`: `USAGE_PROBE_VALIDATION_PASS`.
- `./test/validate-native-tool-hook.sh`: `NATIVE_TOOL_HOOK_VALIDATION_PASS`.
- `./test/validate-correlator-runtime.sh`: `CORRELATOR_RUNTIME_VALIDATION_PASS`.
- `./test/validate-usage-ledger.sh`: `USAGE_LEDGER_VALIDATION_PASS`.

## 16. Runtime verification results

Retained ledger log from a real isolated run: two measured `step` records with the Gate 1 token values and `promptKey`/`status`/`confidence`/`basis` preserved; two non-additive snapshot rows; one reconciliation row (`verdict:"consistent_diagnostic"`, residual `unavailable`); cleanup snapshot `{sessions:1,stepRecords:2,auxRecords:0,snapshots:1,expired:0,corrections:0,conflicts:0}`. Privacy scan clean; real shell marker `ok`.

## 17. Independent reviewer findings

Nemotron 3.5 Lightning Free audited double counting, snapshots, retries, partial usage, cost, cache buckets, auxiliary usage, prompt association, identity, privacy, bounds and scope. It specifically assessed the `P/F/A=0` reconciliation row and determined that cost-level `P/F/A` with cost-level residual is intentional, documented by the type system, and not misleading. Verdict: **BUILD READY**, no must-fix items. No code changes were required from the review.

## 18. Deviations

- Assistant-message rows are suppressed at runtime when `step.ended` already exists (rank mutual exclusion). The projector data path is covered by 12 unit tests; no runtime assistant row is claimed.
- Reconciliation rows expose cost-level `P/F/A`; bucket-level diagnostics are internal to the verdict. Documented above.

## 19. Known limitations

- `step.failed`, compaction, retry, `session.idle`, priced cost and multi-location visibility remain runtime-unverified; each has a fallback and a covering unit/integration test.
- Step↔assistant equality was observed only in the credential-free two-step fixture.
- v1 state is in-memory/session-local; no durable history; SIGKILL cleanup untested.
- Tool/MCP allocation, reporting and pricing remain out of scope.

## 20. Phase 3C complete?

**Yes.** No dependencies added, no global config changed, no credentials introduced, no commits created.

## 21. Recommended next phase

**Phase 3D — tool/MCP attribution and estimated token allocation**, using the verified measured step records as the source totals and the existing Phase 2A tool-hook evidence, with all tool/MCP token figures explicitly labeled `estimated` or `unavailable`.
