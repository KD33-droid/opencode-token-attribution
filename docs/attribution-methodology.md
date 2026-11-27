# Token attribution methodology — F1 (frozen baseline)

**Target:** OpenCode CLI v2.4.1, `@opencode/plugin@2.4.1`.
**Status:** frozen for implementation. Phase 3A begins from this document.
**Rule:** every emitted value is classified as `measured`, `estimated`, or `unavailable`.

---

## 1. Executive decision summary

| Decision | Resolution |
|---|---|
| Primary entities | Individual **prompt** records and individual **tool-call** records; aggregates are derived. |
| Authoritative usage | `session.step.ended` (durable, required `tokens` + `cost`). Fallback: finalized assistant message via `ctx.session.context()`. |
| Cumulative data | `session.usage.updated` / `SessionInfo.tokens,cost` are **absolute snapshots** — comparison only, never an addend. |
| Internal usage | `session.usage.recorded` is **not visible to plugins**; only public repeats (`compaction.ended/failed`, `session.generate`) are usable. Title usage is `unavailable`. |
| Prompt identity | `(sessionID, messageID)` from `ctx.session.hook("prompt")` / inbox; **no `promptID`, `turnID`, `stepID` exists** — derived keys are labeled. |
| Tool identity | `(sessionID, assistantMessageID, callID)`. Hook `messageID` is the assistant message ID. |
| Hook status | Lifecycle only. Non-zero shell exit produced `status:"completed"`; unknown tool produced `before` + `session.tool.failed`, **no after-hook**. Semantic success defaults to `lifecycle_completed_unknown`. |
| MCP identity | Evidence ladder: `info.options.namespace` + `ctx.tool.list()` + `ctx.mcp.list()`; normalized name alone is insufficient. |
| Tool token attribution | **Estimated only.** Allocate only the producing step's measured **output** bucket using a relative byte-size proxy. Input/reasoning/cache stay unattributed at tool level. |
| Subagents | Separate accounting domains. Child usage never enters parent measured buckets; `descendantRollup` is derived and explicit. |
| Storage | v1 session-local/in-memory. No history/analytics store. Optional minimal redacted watermark via `ctx.storage`. |
| Privacy | Structural field allowlist at collection; no raw prompts, arguments, outputs, error bodies, credentials, or paths. No external telemetry or networked tokenizer. |

## 2. Verified data sources

All sources are pinned local declarations under `node_modules/@opencode/*@2.4.1` unless noted.

- `@opencode/schema/dist/token-usage.d.ts` — `input`, `output`, `reasoning`, `cache.read`, `cache.write`.
- `@opencode/client/dist/promise/generated/types.d.ts` — `session.step.ended` requires `cost`, `tokens`, `finish`; `step.failed` has optional `cost?/tokens?`; `SessionInfo.tokens/cost` cumulative; event envelope `id`, `created`, `durable?`, `location?`, `metadata?`.
- `@opencode/schema/dist/session-message.d.ts` — assistant `tokens?`, `cost?`, `finish?`, `time.completed?`, `retry?`, `model`; `native` is provider replay data, not a token source.
- `@opencode/schema/dist/event.d.ts` — `Event.Seq` is a position in one aggregate's durable log; `DurableEnvelope = {aggregateID, seq, version}`.
- `@opencode/schema/dist/session-event.js` — `session.usage.recorded` is internal and excluded from the public event manifest; compaction events repeat its figures.
- `@opencode/plugin/dist/promise/session.d.ts` — `ctx.session.context()`, `ctx.session.get()`, hooks `prompt`/`context`/`retry`/`compaction`/idle; no `session.log` exposure.
- `@opencode/plugin/dist/promise/tool.d.ts` — `execute.before/after` fields; call `id`; mutable `input`/`result` (never stored).
- `@opencode/plugin/dist/promise/mcp.d.ts` and `@opencode/schema/dist/mcp.d.ts` — `ctx.mcp.list()` server shapes.
- `~/.cache/opencode/models.json` — USD per 1M tokens; tier overrides exist.
- Project evidence `docs/api-verification.md`, `docs/smoke-test.md` — real hook ordering, ID correlation, non-zero exit and unknown-tool behavior.

Corrections from earlier phases: the flat-message API is `ctx.session.context()`, not `session.message.list`; `session.usage.recorded` cannot be subscribed to by a plugin.

## 3. Measured token accounting specification

### 3.1 Sources and finality

| Rank | Source | Finality marker | Use |
|---|---|---|---|
| 1 | `session.step.ended` | event receipt; `durable.seq` | canonical per-step final measured usage |
| 2 | finalized assistant message (`ctx.session.context()`) | `tokens` present + `time.completed` | fallback / backfill when events missed |
| 3 | `SessionInfo.tokens/cost`, `session.usage.updated` | session terminal / latest snapshot | cumulative grand total only |
| 4 | `session.step.failed` tokens/cost | terminal failed step | partial measured bucket |
| 5 | `compaction.ended/failed`, `session.generate` | public repeats / response | auxiliary measured bucket |

`session.step.started`, `first-token`, `streamed`, all `*.delta`, `session.tool.*`, `session.idle`, and `retry.scheduled` carry **no usage**.

### 3.2 Record shapes and keys

```ts
type Label = "measured" | "estimated" | "unavailable";
interface Tokens { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
interface UsageValue<T> { value: T | null; label: Label; source: SourceRef; reason?: UnavailableReason }
interface StepUsageRecord {
  key: string;                      // `${sessionID}:${assistantMessageID}`
  sessionID: string; assistantMessageID: string;
  agent?: string; model?: { id: string; providerID: string; variant?: string };
  finish: string; classification: "primary" | "failed_attempt";
  tokens: UsageValue<Tokens>; costUSD: UsageValue<number>;
  retryAttempt?: number; durable: { aggregateID: string; seq: number; version: number };
}
interface AuxUsageRecord {
  key: string; sessionID: string; source: "compaction" | "generate" | "title";
  tokens: UsageValue<Tokens>; costUSD: UsageValue<number>;
  status: "completed" | "failed" | "unavailable";
}
interface SessionSnapshot {
  sessionID: string; tokens: UsageValue<Tokens>; costUSD: UsageValue<number>;
  outcome?: "succeeded" | "failed" | "interrupted"; observedAt: number;
}
```

Dedup keys: durable event `(aggregateID, seq, type)`; primary step `(sessionID, assistantMessageID)` with higher-`seq` supersede; failed attempt `(sessionID, assistantMessageID, seq)`; cumulative snapshot `sessionID` (latest-wins); auxiliary `(sessionID, source, seq|callID)`.

### 3.3 Retry and missing values

- `session.retry.scheduled` carries no tokens; it is lifecycle only. `attempt` is never a multiplier.
- New `assistantMessageID` → new step. Reused `assistantMessageID` → supersede by higher `durable.seq`, never add. Seq is authoritative **only within the same `durable.aggregateID`**; cross-aggregate or missing seq is incomparable.
- Rank-1 authority matrix (Phase 4B, F4A-P0-01/03): identical fingerprint → replay (no change, advance durable); higher same-aggregate seq with different well-formed usage → supersede and emit `higher_seq_supersede`; lower same-aggregate seq with different usage → stale-ignore with `lower_seq_stale_ignored` (arrival-order independent); equal seq with different usage → conflict/quarantine (`equal_seq`); incomparable seq → conflict/quarantine (`unknown_seq`/`cross_aggregate`); higher seq with malformed usage → supersede to `unavailable` (`higher_seq_usage_absent`), never retain stale measured usage as final.
- Conflicted measured steps are **quarantined**: reported with a single `unavailable` label and content-free conflict artifacts, excluded from `listMeasuredSteps()` and from allocation, never clamped or redistributed. A later authoritative supersede resolves the conflict and re-admits the step. Timestamps never decide authority.
- Repeated `callID` across attempts is allocated once, to its first authoritative occurrence.
- Missing tokens/cost → `unavailable`; zero is a valid measured value; never infer tokens from cost.
- `finish:"error"/"unknown"` is terminal; interrupted without terminal step → `unavailable`.

## 4. Canonical prompt/turn model

Canonical prompt key = `(sessionID, messageID)` from the prompt hook or inbox. Turn = derived window from first admitted prompt after last `session.idle` until next `session.idle`; steered prompts join the current turn; queued prompts wait. Step = `(sessionID, assistantMessageID)`. Tool call = `(sessionID, assistantMessageID, callID)`. Retry = `(…, attempt)`. No `promptID`, `turnID`, `stepID`, `userMessageID`, `parentAgentID`, or `parentSessionID` exists on these events — never invent them.

Correlator states: `UNINITIALIZED → IDLE → ACTIVE → DRAINING → IDLE`, with `QUEUED` and `AMBIGUOUS`. Ambiguous records emit candidate sets with `status`/`confidence`/`basis`; they are never forced into one prompt. Late events keep their stored origin prompt. Auxiliary kinds (`compaction`/`title`/`generate`) are never canonical user prompts.

## 5. Canonical tool-call model

Observed fields: `callID`, `sessionID`, `assistantMessageID`, tool name, hook `status`, terminal durable event, timestamps, `agent`/`codemode` (hooks), `namespace`, raw `executed` flag, `resultBytes` (content-free integer). Derived: prompt key, source class, MCP server, duration, allocation, confidence, reconciliation. Unavailable: native per-call tokens/cost, semantic success, `parentCallID`.

Lifecycle: `BEFORE_ONLY → RUNNING → COMPLETED_LIFECYCLE | FAILED_LIFECYCLE`; before-only + `session.tool.failed` → `UNKNOWN_TOOL_FAILED`; interruption → `INTERRUPTED`; no terminal → `MISSING_AFTER` (upgradable by late durable event). `hookStatus:"completed"` never becomes semantic success. `executed:false` is raw and not interpreted.

`resultBytes` is measured as UTF-8 byte length of content strings/URI strings at collection, capped, with only the integer retained. It is a weak relative signal, never a token count.

## 6. MCP identity and attribution strategy

```
normalize(s) = s.replace(/[^A-Za-z0-9_-]/g, "_")
effective    = normalize(server) + "_" + normalize(tool)
```

Normalization is not injective. Resolution ladder: (L1) `info.options.namespace` + `ctx.tool.list()` match + unique `ctx.mcp.list()` server; (L2) recompute expected effective names and require unique candidate; (L3) pattern-only → `mcp_unresolved`; fallback `unknown`. Canonical key is `(rawServerName, normalizedTool)`, not the normalized effective name alone. Drop `location.directory`, error strings, and server command/URL/headers.

Code Mode: outer `execute` is a container; nested calls have own IDs and `codemode:true`; both are separate records. Nested calls are **ineligible** and excluded from allocation and from MCP rollups (Phase 4B clarification, F4A-P0-02). Only eligible calls with a valid confirmed hook can receive an estimated allocation.

## 7. Token allocation methodology and formulas

Only the producing step's measured **output** bucket is allocated. `input`, `reasoning`, `cache.read`, and `cache.write` remain unattributed at tool level.

Weight: `w_c = nameBytes + argBytes + 16`, where `argBytes` is the UTF-8 byte length of JSON-serialized tool input at `execute.before`, content discarded immediately. Serialization failure → call has no weight. This is a **relative proxy**, not a token count.

For step output `O_s` and available weights `w_c`, `W = Σw_c`:

```
raw_c = O_s * w_c / W
alloc_c = floor(raw_c)
R = O_s - Σ alloc_c
```

Distribute `R` by descending fractional part, tie-break `callID` ascending. `Σ alloc_c = O_s` exactly. Calls with unavailable weight get `classification:"unavailable"` with a reason, explicitly not silently zero. Cost: `cost_est_c = alloc_c * priceOut(model) / 1e6`, labeled `estimated`; missing price → `unavailable`. Rejected methods: equal split, whole-request duplication, and result-size share of next-step input (deferred).

## 8. MCP allocation and rollup

Server totals sum per-call allocations for calls resolved to that server; each call contributes once; container `execute` contributes zero. Report server share of tool allocations, server share of step output, counts, unavailable count, and minimum confidence. `mcp_unresolved` calls stay in an explicit unresolved bucket.

MCP rollups are **MCP-only**: only `mcp_resolved`, `mcp_probable`, `mcp_inferred` and `mcp_unresolved` identities may contribute. Native, subagent, container, namespaced, nested and unknown classes are excluded from `mcpRollups` entirely (they remain per-call records with their real source class), never relabeled as generic `unresolved`. `unresolved:true` is emitted only for `mcp_unresolved`, and an unresolved bucket's minimum confidence is capped at `low`; `unresolved/high` is forbidden (Phase 4B, F4A-P0-02). Rollups are derived metadata and are never a token addend, so `Σ mcpRollups.allocated` is not expected to equal total allocated output.

## 9. Subagent accounting

Parent and child sessions are separate domains. Child measured usage is never added to parent `P`, `F`, or `A`. Parent `subagent` tool call gets its own allocation from parent output. `descendantRollup` is computed, derived, and never fed back into parent measured values. Linkage via `parentID` / `childSessionID`; no parent call ID is fabricated.

## 10. Retry, compaction, and interruption handling

Explicit rules cover new vs reused `assistantMessageID`, repeated `callID`, failed steps with/without tokens, before-only calls, missing after-hooks, interrupted executions, compaction auxiliary isolation (never sum `compaction.ended.tokens` with `usage.recorded{compaction}`), title/generate auxiliary, forks, duplicate durable events, stream gaps, and cleanup orphaning. No incomplete record is silently discarded; no missing usage is fabricated.

## 11. Reconciliation and invariants

`C` = cumulative snapshot; `P` = unique primary steps; `F` = failed attempts with tokens; `A` = client-visible auxiliary. `R = C − (P + F + A)`, under the explicit assumption that P/F/A are disjoint subsets already included in C. `R < 0` → `NEGATIVE_RESIDUAL`; `R > 0` → `unavailable` with reasons, never redistributed as measured.

Invariants: one label per number; cumulative snapshots never added to step/tool values; one final measured record per step; duplicate durable events change no total; retry events change no counter; auxiliary usage never charged to a step/tool; zero ≠ missing; no silent discard; `session.idle` is not a finalization prerequisite; child usage namespaced; correlation failures quarantined; tool allocations never `measured`; snapshot mismatch emits magnitude-only discrepancy.

## 12. Privacy and storage design

Allowed in memory: IDs, enums, finite numbers, model/agent refs, `argBytes`/`resultBytes` integers. Forbidden: raw prompts, arguments, outputs, error bodies, `text`, `uri`, titles, slugs, paths, credentials, native payloads, arbitrary metadata. Structural allowlists are applied before state mutation; no post-hoc regex scrubbing as the only boundary. v1 is session-local/in-memory with no history store; optional minimal `ctx.storage` watermark only if needed. No external telemetry or networked tokenizer.

## 13. Report model (design only)

Prompt-oriented report with per-prompt measured requests, tool-call list, MCP breakdown, estimated allocation, unattributed remainder, and confidence/method; session summary with measured/estimated/unattributed/reconciliation. JSON schema uses `schemaVersion`, `targetVersion`, `measured`, `estimatedAllocations`, `unattributed`, `reconciliation`, `descendantRollup`, and tool-call records whose token fields carry `classification` and support `unavailable`.

## 14. Test matrix

Unit, integration, and runtime scenarios cover: simple prompt, multiple steps/tools, parallel tools, MCP, Code Mode, retries, steered prompts, child sessions, compaction, failed/before-only/missing-after tools, interrupted sessions, cumulative usage, duplicate events, partial usage, ambiguous correlation, redaction, reconciliation, allocation exact-sum, unavailable calls, MCP collisions, subagent boundaries, and cleanup.

## 15. Architecture and module design

Modules: EventCollector, PrivacyGate, PromptCorrelator, UsageLedger, ToolCallCorrelator, McpResolver, SubagentTracker, RetryTracker, CompactionTracker, AllocationEngine, ReconciliationEngine, ReportModel. Identity modules emit IDs/labels; accounting modules emit labeled numbers; allocation consumes both; reporting never mutates state. Main agent owns integration.

## 16. Risks and unresolved questions

Deferred runtime probes: `step.failed` inclusion in C; retry assistantMessageID semantics; `execute.after.status:"error"` occurrence; `ctx.storage` restart durability; durable-log plugin reachability; compaction token duplication; live MCP/Code Mode/subagent hooks; event ID uniqueness across reconnects; pricing tiers.

## 17. Implementation roadmap

3A collector/privacy/dedup → 3B prompt correlation → 3C usage ledger/reconciliation → 3D tool/MCP correlation → 3E allocation → 3F report model → 3G runtime matrix.

## 18. Parallel implementation task decomposition

P1 collector/privacy/dedup (`src/collect/*`, `src/privacy/*`); P2 prompt correlation; P3 usage accounting; P4 tool/MCP; P5 allocation; P6 tracking; P7 report; P8 fixtures/tests. Main agent owns integration and final verification.

## 19. Nemotron review and adjudicated findings

Eight findings were adjudicated: residual formula assumption documented; per-call allocation availability adopted; MCP raw-server keying adopted; subagent boundaries codified; retry dedup policy defined; `argBytes` invariance/labeling adopted; derived `admissionSeq` added; `(estimated)` cost labeling adopted. Largest-remainder math, conservative bucket exclusion, deferred result-size allocation, and whole-request duplication rejection were retained.

---

## F1.1 — Phase 3A refinements (frozen additions)

1. **Durable identity:** `(aggregateID, seq)` is the verified durable identity (`Event.Seq` is a per-aggregate log position). Type/data differences under the same key are **conflicts**, never silent second records.
2. **Gap vs out-of-order:** a higher sequence with a skipped range is a **gap**; a lower unseen sequence is **out-of-order**. Gap detection is never based on lower sequence numbers.
3. **No fabrication/backfill:** missing events are reported as derived gap/conflict/out-of-order signals; missing usage is never synthesized.
4. **Bounded ephemeral dedup:** ephemeral events dedupe by valid `event.id` in a bounded LRU (default 10,000). Eviction may allow an old ephemeral event to be emitted again; this limitation is explicit. Missing or unsafe IDs never produce synthetic keys.

---

## F4C.1 — Phase 4C reliability contract (frozen additions)

1. **Eviction is a loss signal, not a silent drop.** Capacity/age eviction removes the call from live state to preserve `maxCalls`; an explicit bounded, ID-only eviction record is retained instead. Any `tool:` loss record (or the cumulative `evicted`/`expired` counters) forces non-final even when no retained call or step overlaps. `ledger:stop_flush` remains benign; other `ledger:*` losses are hard only when they affect retained or seen attribution. `legitimate_empty_session` requires zero steps, zero loss evidence and observed terminal evidence.
2. **Malformed authoritative usage is visible.** A rank>=1 `step.ended` with unusable tokens/cost is reported in `unavailableSteps` with `basis:"malformed_authoritative_usage"`, never in `measuredSteps`, and never clamped, zero-filled, fabricated or redistributed. It forces `unavailable` (zero measured steps) or `incomplete` (partial attribution) with reason `authoritative_usage_unavailable`. A later well-formed higher-seq record supersedes and re-admits the step; malformed fingerprints are normalized so identical replays do not become false conflicts.
3. **Fallback identity comes from the call site.** `projectAssistantMessage(message, sessionID)` uses the session ID supplied by the `context({sessionID})` caller; a conflicting per-message ID fails closed. `seenAssistant` is burned only after an accepted finalized rank-2 ingestion. An uncovered call at cleanup forces `assistant_fallback_unavailable` instead of a silent miss. No session, message ID or usage is fabricated.
4. **Correlation degradation is bounded and finality-relevant.** Degradation, expiry-with-bound-step, cancellation and terminal-downgrade corrections are carried in a bounded, content-free per-session summary (counters saturate; step keys and sessions capped). Attributed sessions with conflict/out-of-order evidence receive `correlation_degraded`, and affected calls have `promptConfidence` floored to `low` with `promptBasis:"correlation_degraded"`. Measured outputs, allocation rows and conservation are never mutated. Filtered-subscription `gap` remains metadata-only and never becomes a reason.
5. **Stream termination is explicit.** Collector termination is one-shot: `natural` (observed `done`), `abort`, `error`, or `streaming`. Expected cleanup abort is classified `cleanup_stop` with `partialConsumption:true`; it is neither natural completion nor an error. Unexpected abort emits `stream_abort`; a terminal consumer error emits `consumer_error` only, never a second stream reason from the same cause.
6. **Schema v2 is preserved additively.** Two reviewed reason codes were added (`authoritative_usage_unavailable`, `correlation_degraded`); new diagnostic fields are optional and forward-compatible. No field was removed, renamed or given an inverted meaning; `schemaVersion` remains 2.
