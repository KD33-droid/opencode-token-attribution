# `/ta-stats` total token usage investigation

**Status:** read-only investigation. No source, schema, dependency, SDK or configuration change; no implementation authorized.
**Runtime context:** OpenCode CLI `v2.4.2` active; installed pinned declarations are `@opencode/plugin@2.4.1` / `@opencode/client@2.4.1`. No 2.4.2 declaration artifact is present in the repository, so field-level claims below are verified against the pinned declarations plus the 2.4.2 compatibility verification (which found no usage-API change).

## 1. Executive summary

`/ta-stats` does not show a full usage breakdown because the **snapshot schema v2 carries only the output bucket** from the five native token buckets the plugin already collects and persists. The collector and ledger capture and retain `input`, `output`, `reasoning`, `cache.read` and `cache.write` (plus native cost) verbatim; the correlator's finalization step copies only `output` into `measuredOutput` when building the snapshot. The formatter then prints a literal line, `input / reasoning / cache / cost: not in snapshot — unavailable`, because those fields genuinely are absent from the snapshot.

There is **no native total field** in OpenCode's `TokenUsageInfo`. Any "total" would be a derived sum of measured buckets and must be labelled as such. The existing conservation invariant applies only to the output bucket (`allocated + unallocated == output`), so displaying the other measured buckets does not break accounting, provided they are not mixed into tool allocation, MCP rollups, or the non-additive cumulative session snapshot.

**Verified conclusion:** the absence is a snapshot-projection limitation, not a collector failure, ledger discard, formatter bug, or schema-version accident. A minimal additive change to the snapshot producer and formatter could expose the already-collected buckets without touching the engine.

## 2. Native usage fields available in OpenCode 2.4.2

Pinned shape (`node_modules/@opencode/client/dist/promise/generated/types.d.ts:84-92`):

```
TokenUsageInfo = { input: number; output: number; reasoning: number;
                   cache: { read: number; write: number } }
```

| Native surface | Location | Tokens | Notes |
|---|---|---|---|
| `session.step.ended` | `types.d.ts:2093-2117` | required `tokens: TokenUsageInfo`, required `cost` | durable, per step / assistant message; terminal usage source |
| `session.step.failed` | `types.d.ts:2118-2143` | optional `tokens`, optional `cost` | runtime occurrence/usage not verified (`usage-probe-report.md:112-113`) |
| `session.usage.updated` | `types.d.ts:2533-2546` | required `tokens`, `cost` | **not durable**; session-level snapshot, non-additive; cannot be summed with step usage (`usage-probe-report.md:100-105`) |
| Finalized assistant message | `types.d.ts:3826-3853` | optional `tokens`, `cost` | used as rank-2 fallback only (`ledger.ts:886-903`) |
| `session.usage.recorded` | `types.d.ts:2427-2446` | `tokens`, `cost` | internal accounting namespace; ledger explicitly ignores it (`ledger.ts:829-831`) |

**No native `total` token field exists** in `TokenUsageInfo` or any usage-bearing event. The only `total`-named declarations are tool call-count aggregates (`types.d.ts:194-199,970-979`), not tokens. Provider-level `total_tokens` is opaque `native` JSON and is not pinned; the credential-free fixture supplied `total_tokens:120`, but OpenCode emitted only the five buckets (`usage-probe-report.md:93-95`). OpenCode's interactive context-window display is a separate UI concept and must not be treated as cumulative session token usage.

## 3. Existing collection behavior

- `src/collect/allowlist.ts:35-69` defines the allowlist. `session.step.ended` forwards `sessionID`, `assistantMessageID`, `finish`, `tokens`, `cost`; `session.usage.updated` forwards `sessionID`, `tokens`, `cost`; `session.step.failed` adds `errorType`; compaction events also forward tokens/cost/model.
- `projectTokens` (`allowlist.ts:106-117`) requires all five finite buckets plus an object `cache`, and returns `{ input, output, reasoning, cache: { read, write } }`. A present-but-invalid allowlisted field fails closed (`:193-199`); no zero-fill and no derived values.
- Dropped from step events: `rawFinish`, `native`, `snapshot`, `files`, arbitrary `metadata`/`location`, and full error objects (reduced to `errorType`, `:133-137`).
- `src/collect/assistant-message.ts:96-174` forwards identity, the same five buckets, cost, validated `finish`, `time.completed`, model and `retry.attempt`; it never reads content, text, arguments, results, error bodies, paths or native payloads (`:5-9`).
- All token numbers emitted by the collector are native runtime values passed through validation, not computed by the plugin (`allowlist.ts:96-99,139-158`; `assistant-message.ts:38-41`). Tool/MCP estimates are a separate derived namespace (`src/allocation/engine.ts:1-8,93`).

## 4. Data-flow trace

| Stage | What happens to each field | Verified location |
|---|---|---|
| Event collection | All five buckets + cost projected verbatim; `session.usage.updated` admitted but non-additive | `src/collect/allowlist.ts:31,44,67,106-117`; plugin `index.ts:42-66,329-332` |
| Normalization | `SafeTokens` shape; no arithmetic, no zero-fill | `src/collect/types.ts:4-39`; `allowlist.ts:93-99` |
| Correlation | Identifiers/binding only; no token arithmetic | `src/correlation/index.ts` (per prior reports); plugin `ingest()` `index.ts:187-211` |
| Ledger | `StoredStep.tokens` holds all five buckets; `listMeasuredSteps()` exposes `output` and full `tokens` | `src/ledger/state.ts:46-73,198-232`; `ledger.ts:1093-1103`; `types.ts:126-138` |
| Reconciliation | `C` cumulative snapshot tokens are non-additive; bucket residuals are computed only for a negative-residual alarm and never persisted as token magnitudes; only cost residual is stored and labelled `unavailable` | `ledger.ts:937-957,1041-1059`; `types.ts:104-121` |
| Snapshot serialization | **Only `step.output` survives** as `measuredOutput`; `tokens`, `costUSD`, and all other buckets are dropped by the producer | `src/report/snapshot.ts:401-414,405`; plugin `index.ts:366-397` |
| Snapshot schema v2 | `StepAttributionRecord` has `measuredOutput` only; no `input`, `reasoning`, `cache`, `cost` or `total` | `src/report/types.ts:49-63,185-205` |
| Selection | Latest valid snapshot selected; no field transformation | `src/report/select-snapshot.ts:30-49` |
| Formatting | `formatSnapshot` and `formatStats` display no token magnitude beyond output-derived values; `formatStats` prints the explicit unavailable line | `format-snapshot.ts:142-369,383-574,536` |
| TUI delivery | `buildStatsText` → `formatStats` → `ui.dialog.alert`; no field transformation | `stats-command.ts:70-98`; `plugins/.../tui/index.ts:65-79` |

## 5. Exact reason the full breakdown is absent

- The collector **does** capture all five native buckets — not only output (`allowlist.ts:44,106-117`).
- The ledger **does not discard** them — `MeasuredStepView.tokens` carries all five (`ledger.ts:1101-1103`).
- Snapshot schema v2 **does not support** them — `StepAttributionRecord` has only `measuredOutput` (`types.ts:49-63`).
- The correlator's finalization **drops** them: it reads `ledger.listMeasuredSteps()` (`index.ts:356`) but copies only `output: step.output` into allocation and only `measuredOutput: step.output` into the record (`index.ts:366-397`).
- The formatter therefore **omits** them and states they are not in the snapshot (`format-snapshot.ts:536`).
- The architecture intentionally restricts **tool attribution** to the output bucket because its conservation identity is `allocated + unallocated == output` (`snapshot.ts:408-413`); this is an attribution-scope decision, not a prohibition on reporting other measured buckets.

Primary cause: **snapshot projection at plugin finalization**. Secondary cause: **schema v2 has no fields for those values**. The formatter is correct given the schema.

## 6. Fields already persisted but not displayed

- **Token magnitudes:** none in the snapshot. The ledger holds all five buckets and native cost, but they never reach `attribution_snapshot`, so no reader can display them.
- **Non-token fields intentionally summarized:** run-wide counters, most diagnostics, non-current-session figures and the full limitations list appear in `npm run report` but not in the concise TUI dialog (`format-snapshot.ts:322-344` vs `:479-571`). This is intentional summarization, not a missing token field.

## 7. Fields not currently collected

- A native total token count: **does not exist** in the pinned API.
- Provider `native.total_tokens`: opaque and not pinned; not exposed by OpenCode in the fixture probe.
- `session.usage.recorded`: intentionally ignored as internal accounting (`ledger.ts:829-831`).
- Context-window consumption shown by OpenCode's own interface: separate runtime UI state, not a cumulative session token total delivered to plugins; must not be substituted.

## 8. Accounting implications

- Adding the four missing buckets as **separate measured fields** does not alter `measuredOutput` or the conservation equation; tool allocation remains output-only.
- A "total" would be a **derived arithmetic sum** of measured buckets, not a native value. It must be labelled `derived` or `measured-derived`, never `native total`, and must not be fed into allocation.
- Cumulative `session.usage.updated` snapshots are in a separate non-additive namespace (`ledger.ts:475-481`, reason `non_additive_snapshot`); summing them with per-step buckets would double-count.
- MCP rollups remain estimated, derived, run-wide and non-additive (`format-snapshot.ts:527`; `src/mcp/rollup-scoped.ts:17-20`); no new total may include them.
- Cache read/write must remain distinct buckets; defining a total must state whether and how they are included.
- Cost figures: native cost is measured in the ledger but absent from snapshots; the project documents no pricing/cost allocation. Keep cost out of the minimal change unless explicitly authorized.
- Schema: `schemaVersion` is literally typed `2` (`types.ts:186`) and `formatStats` suppresses non-2 snapshots (`format-snapshot.ts:389,394-400`). A bump to 3 would temporarily hide all figures until readers update. An **additive optional v2 field** is lower risk, but exact-JSON snapshot tests must be updated.

## 9. Proposed display format (recommendation, not implemented)

```
Token Attribution — Latest Completed Snapshot
schema v2 · target 2.4.1 · status INCOMPLETE
Source: last completed snapshot (cleanup); not live current-session data

SESSION USAGE (measured, native buckets)
  input 1240 · output 340 · reasoning 0 · cache read 800 · cache write 120
  total 2500 (derived sum of measured buckets; no native total field)

CURRENT ses_cur_7f3a
  output 340 (measured) · tool allocation 210 (estimated) · unallocated 130
  unavailable 1 step (conflict), 1 tool call (no estimate)
  conservation 0/1 steps exact (allocated + unallocated = output)

MCP (estimated, derived, run-wide, not a token addend)
  srv_alpha 30 (1 call(s), high)

Run-wide unattributed output 150 (unallocated; not added to session total)
Why: allocation_incomplete — allocation is incomplete for at least one step
Limits: tool/MCP tokens estimated, never measured · full list: npm run report
```

If no snapshot exists or the current session is absent, keep the existing honest one-line behaviour and label any run-wide figures as coming from the last completed snapshot, not this session. If the new usage fields are absent (older snapshots), display `not in snapshot — unavailable` rather than zero.

## 10. Minimal implementation scope, if a change is justified

1. Extend `StepAttributionRecord` with an **optional additive** `usage` object containing the five native buckets, populated from `MeasuredStepView.tokens` in `buildAttributionSnapshot` / the correlator finalization (`snapshot.ts:401-414`, plugin `index.ts:393-397`). Keep `measuredOutput` unchanged.
2. Add a pure formatter helper that sums `usage` per session and emits the `SESSION USAGE` block with explicit `measured` and `derived` labels; reuse the existing `formatStats` helpers and privacy scalar rules.
3. Update the TUI formatter path and, optionally for parity, `formatSnapshot`/CLI. Update docs/output-guide and limitations text to explain that the total is derived.
4. Update deterministic snapshot fixtures and tests; keep conservation and MCP rollup logic untouched.
5. No engine, collector, ledger, allocator, MCP, dependency or schema-version changes required.

## 11. Risks and regression tests required

- **Schema/back-compat:** older v2 snapshots without `usage` must still format; historical v1 snapshots remain suppressed.
- **Labels:** no bucket or total may be labelled estimated/measured incorrectly; derived total must not be called native.
- **Double-count:** assert the derived total does not include MCP rollups, estimated allocations, unallocated output, or cumulative `session.usage.updated` snapshots.
- **Conservation unchanged:** existing `allocated + unallocated == output` tests must pass unchanged.
- **Missing/malformed buckets:** partial or invalid `usage` must degrade to `unavailable`, never zero-fill.
- **Privacy:** only finite integers; no new content fields (prompt, tool args/results, paths, credentials).
- **Determinism:** exact snapshot JSON and formatter output remain byte-stable.
- **Parity:** CLI report and TUI dialog must agree on labels and values.
- **Runtime:** replay a credential-free fixture through collector → ledger → snapshot → `/ta-stats`, and one real session if authorized, confirming input/output/reasoning/cache values match the native event.

## Verified vs recommended

Everything in sections 2–8 is verified from source, pinned declarations and existing reports. Sections 9–11 are recommendations only; no implementation was performed or authorized by this investigation.
