# Output guide — attribution JSONL and snapshots

This guide describes the artifacts of the canonical correlator plugin, not the
passive observer. All records are local JSONL: one JSON object per line. Only
content-free fields cross the collection boundary — IDs, closed enums, derived
ordinals, bounded integers, and closed reason codes. No prompt text, tool
arguments, tool results, credentials, or global config data are present.

## The four sinks

| Sink (default, relative to cwd) | Writer | Role |
|---|---|---|
| `.smoke/correlator.jsonl` | correlator | Raw projected events, bindings, derived signals, errors, cleanup state. |
| `.smoke/ledger.jsonl` | correlator | Authoritative step/cumulative usage, expiries, reconciliation, errors, cleanup state. |
| `.smoke/attribution.jsonl` | correlator | Tool correlation, markers, rollups, **snapshots**. This is the report input. |
| `.smoke/observer.jsonl` | passive observer | Metadata-only runtime validation. Never a report input. |

All paths can be overridden by environment variables (see
[quickstart](quickstart.md#log-paths-and-environment-variables)).

## Marker dictionary — attribution log `kind` values

| `kind` | When emitted | Meaning and notable fields |
|---|---|---|
| `setup` | Plugin `setup` | Load marker. Fields: `plugin: "token-attribution-engine"`, `at` (epoch ms). Its presence proves the plugin loaded, not that attribution succeeded. |
| `tool` | `execute.before`, `execute.after`, and finalize flush | One content-free tool-call record: `callID`, `sessionID`, `assistantMessageID`, `stepKey`, `toolName`, `lifecycle`, `semanticOutcome`, `identity`, `allocation`, `corrections`, `evidence`; optional `evicted`. `weight` is a bounded integer byte proxy, never a token count. |
| `session_link` | `session.created` / `session.forked` | Derived linkage with basis `session_created_parentID` or `fork_boundary`. Never a token addend and never derived from tool results. |
| `unavailable_step` | Cleanup finalization | A rank>=1 authoritative step quarantined by `conflict` or `malformed_authoritative_usage`. Carries IDs, reason, conflict count, and content-free candidates; malformed cases carry no token/cost magnitude. |
| `allocation` | Cleanup finalization, per measured step | `output`, `allocated`, `unallocated`, `status`, `conservation` (boolean). All values here are estimated shares of measured output, except the measured `output` itself. |
| `mcp_rollup` | Cleanup finalization, per rollup bucket | `serverKey` (null = first-class unresolved bucket), `sourceClass`, `allocated`, `calls`, `minConfidence`, `unresolved`. Derived metadata; **never** a token addend. |
| `attribution_snapshot` | Once at cleanup | The canonical `schemaVersion: 2` snapshot. The report reader selects the latest valid line of this kind. No `at` field: no timeline can be derived from it. |
| `cleanup` | Last line at cleanup | Bounded tool-correlator state snapshot (`calls`, `completed`, `failed`, `beforeOnly`, `corrections`, `conflicts`, `expired`, `evicted`) and `at`. It is not an attribution result. |
| `error` | Collector or consumer error | `detail` is an allowlisted error-name token only; no error message, stack, or body. |

Other logs use additional kinds (`event`, `derived`, `binding`, `reconciliation`,
`expiry` in the correlator/ledger logs; `event`, `tool.before`, `tool.after`,
`observer.error` in the observer log). They are diagnostic, not report inputs.

Ordering note: `mcp_rollup` and `attribution_snapshot` are written during
finalization, before the final `cleanup` marker. `attribution_snapshot` is the
authoritative line; do not reconstruct a snapshot from the other markers.

## Classification legend

| Label | Applies to | Meaning |
|---|---|---|
| **measured** | `measuredSteps[].measuredOutput`, the `output` of an `allocation` record | Authoritative step-level output usage from pinned events/fallback. Immutable; never overwritten by allocation. |
| **estimated** | `toolCalls[].allocation.row.allocated`, `allocation.rows[].allocated`, rollup `allocated` | A share of the producing step's measured output computed with a bounded byte-size proxy and largest-remainder redistribution. A derived estimate, never a measurement. |
| **unavailable** | Quarantined steps (`unavailableSteps`), calls with `allocation.classification: "unavailable"`, missing/fallback-failed usage | No reliable value exists. Unavailable rows always allocate `0` and keep their nominal share **unallocated**; nothing is redistributed. |
| **unallocated** | `allocation.unallocated`, `unattributedOutput` | Measured output not attributed to any tool (including shares of unavailable calls and orphan/fallback step output). Not a token measurement of a tool. |

One label per number. No per-tool or per-MCP figure is ever labelled measured.

## Snapshot field guide

Top level (`kind: "attribution_snapshot"`):

| Field | Guide |
|---|---|
| `schemaVersion` | Currently `2`. Display it; treat any other version as historical/unsupported input. |
| `targetVersion` | Pinned OpenCode target, `"2.4.1"`. |
| `status` | `final`, `incomplete`, or `unavailable`. Show this before any numbers. |
| `finalityReasons` | Closed, sorted reason codes with affected `sessionID`s and optional closed `detail`. See below. |
| `diagnostics` | Collection, evictions, drops, reconciliation, cleanup, assistant fallback, correlation summary, and `unavailableSteps` `{total, emitted, truncated}`. Diagnostic only; never reclassified as tokens. |
| `measuredSteps` | Authoritative steps entering allocation. Each carries `measuredOutput`, `allocation` (`status`, `method`, `reasons`, `rows`), `toolCalls`, and `conservation` (`allocated + unallocated == output`). Optional supplementary fields `nativeUsage` (five native buckets) and `nativeCostUSD` preserve runtime-reported usage; they never enter allocation. |
| `unavailableSteps` | Quarantined authoritative steps (conflict or malformed usage), with `basis` and optional `source`. Never allocated or redistributed. |
| `unattributedOutput` | Sum of all unallocated measured output, including fallback/orphan steps. |
| `mcpRollups` | Derived, MCP-only rollups. `Σ mcpRollups.allocated` is **not** expected to equal total allocated. |
| `correctionCount`, `conflictCount`, `expiryCount`, `evictionCount` | Run-wide counters with one definition each. Do not split them per session. |
| `limitations` | Verbatim limitations list below; print unchanged. |

Per-call fields worth calling out: `lifecycle` (e.g. `COMPLETED_LIFECYCLE`,
`BEFORE_ONLY`, `MISSING_AFTER`, `INTERRUPTED`), `semanticOutcome`
(`lifecycle_completed_unknown`, `hook_error`, `durable_failed`, `interrupted`,
`unavailable` — lifecycle completion is not semantic success), `identity`
(`sourceClass`, `confidence`, `resolution`, `serverKey`, `evidence`,
`candidates`, `collision`), and `allocation.classification`
(`estimated` | `unavailable`). `promptConfidence`/`promptBasis` describe
correlation evidence, not token confidence.

Diagnostic cautions:

- `diagnostics.evictions.collectorEphemeral` is hard-coded to `0` in the
  current producer. It is **not** an observed zero and must not be presented as
  evidence that no ephemeral eviction occurred.
- `diagnostics.unavailableSteps` distinguishes `emitted` from `total`; show the
  truncation flag rather than implying the emitted list is complete.
- The snapshot has no `at` field; finality is decided from explicit allowlisted
  signals, never from timestamps.

## Finality status and reason codes

`status` is one of:

- `final` — all required attribution signals were observed and consistent.
- `incomplete` — usable measured output exists, but at least one loss/degradation
  signal prevents complete attribution.
- `unavailable` — no authoritative measured step could be used; the reported
  token values cannot support attribution.

The closed v2 reason-code union (20 codes) is:

| Code | Plain-language meaning |
|---|---|
| `collection_error` | A collection error was recorded. |
| `stream_abort` | The event stream ended by abort, not natural completion. |
| `consumer_error` | The event consumer failed while processing. |
| `ephemeral_eviction_overlap` | A bounded ephemeral eviction overlapped attribution. |
| `tool_call_capacity_eviction` | A tool call was explicitly evicted at bounded capacity. |
| `tool_call_age_expiry` | A tool call was removed by the age cap. |
| `ledger_step_eviction_overlap` | A ledger step eviction overlapped attribution. |
| `dropped_event` | An event was dropped (unknown, malformed, or otherwise unusable). |
| `step_conflict` | Conflicting authoritative step usage was quarantined. |
| `call_conflict` | Conflicting tool-call evidence was recorded. |
| `higher_seq_supersede_unresolved` | A higher-sequence supersede could not be fully resolved. |
| `allocation_incomplete` | Some measured output could not be allocated to a tool. |
| `allocation_unavailable` | No reliable allocation could be produced. |
| `assistant_fallback_unavailable` | Assistant-message fallback could not supply authoritative usage. |
| `cleanup_incomplete` | One or more cleanup stages failed. |
| `rollup_classification_conflict` | MCP rollup source-class consistency check failed. |
| `zero_steps_no_terminal_evidence` | No measured steps and no observed terminal event. |
| `legitimate_empty_session` | Session legitimately empty, with terminal evidence. |
| `authoritative_usage_unavailable` | Rank>=1 step had malformed or missing authoritative usage. |
| `correlation_degraded` | Bounded correlation degradation lowered confidence/prevented finality. |

Reasons are diagnostic codes, not token values. Do not add, split, or rename
codes; the union is frozen at 20.

## Schema v1/v2 warning

Historical v1 JSONL artifacts may contain MCP rollup records with
`sourceClass: "unresolved"` together with `minConfidence: "high"`. That
combination is **forbidden by the current v2 contract**: only four MCP classes
may contribute to rollups (`mcp_resolved`, `mcp_probable`, `mcp_inferred`,
`mcp_unresolved`), generic `unresolved` is a non-MCP class, and an unresolved
bucket's confidence is capped at `low`.

Do not treat v1 lines as current output. A mixed log can contain both versions:
select the latest valid `schemaVersion: 2` `attribution_snapshot`, display its
`schemaVersion`, and label v1 artifacts historical rather than silently
trusting them. Do not re-present `unresolved/high` as a valid current rollup.

## Realistic example (content-free IDs)

Illustrative attribution log excerpt; IDs below are synthetic, and no content,
arguments, results, paths, or credentials appear in the records:

```jsonl
{"kind":"setup","plugin":"token-attribution-engine","at":1732000000000}
{"kind":"tool","callID":"call_ex_0001","sessionID":"ses_ex_0001","assistantMessageID":"msg_ex_0001","stepKey":"step_ex_0001","toolName":"srv_example__lookup","lifecycle":"COMPLETED_LIFECYCLE","semanticOutcome":"lifecycle_completed_unknown","identity":{"identityKey":"srv_example|lookup","sourceClass":"mcp_resolved","serverKey":"srv_example","rawServerName":"srv_example","normalizedTool":"lookup","resolution":"resolved","confidence":"high","evidence":["namespace_match","tool_list_match","mcp_list_unique"],"candidates":[],"collision":false},"allocation":{"classification":"estimated","row":{"callID":"call_ex_0001","allocated":30,"eligible":true,"weight":120,"allocationClass":"estimated"}},"corrections":0,"evidence":["hook_before","hook_after"]}
{"kind":"allocation","stepKey":"step_ex_0001","output":40,"allocated":30,"unallocated":10,"status":"final","conservation":true}
{"kind":"mcp_rollup","serverKey":"srv_example","sourceClass":"mcp_resolved","allocated":30,"calls":1,"minConfidence":"high","unresolved":false}
{"kind":"attribution_snapshot","schemaVersion":2,"targetVersion":"2.4.1","status":"final","finalityReasons":[],"diagnostics":{"collection":{"errors":0,"errorKinds":[],"abort":false,"consumerTermination":"natural","partialConsumption":false},"evictions":{"collectorEphemeral":0,"toolCalls":0,"ledgerSteps":0,"overlappingAttribution":false,"recordsTruncated":false},"dropped":{"unknownEvents":0,"malformedEvents":0,"droppedCalls":0,"droppedSteps":0},"reconciliation":{"verdicts":{"indeterminate":0,"consistent_diagnostic":1,"negative_residual":0,"missing_snapshot":0,"invalid_inputs":0},"negativeResidualSessions":[],"indeterminateSessions":[]},"cleanup":{"completed":true,"failedStages":[]},"assistantFallback":{"attempted":true,"availableSessions":["ses_ex_0001"],"unavailableSessions":[]},"correlation":{"sessions":[{"sessionID":"ses_ex_0001","degraded":false,"conflictSignals":0,"outOfOrderSignals":0,"expiredWithStep":0,"cancelledWithStep":0,"correctionsWithStep":0,"affectedStepKeys":[],"truncated":false,"saturated":false}],"gapSignals":0,"expiryBasisCounts":{},"sessionsTruncated":false},"unavailableSteps":{"total":0,"emitted":0,"truncated":false}},"measuredSteps":[{"stepKey":"step_ex_0001","sessionID":"ses_ex_0001","assistantMessageID":"msg_ex_0001","measuredOutput":40,"allocation":{"stepKey":"step_ex_0001","output":40,"rows":[{"callID":"call_ex_0001","allocated":30,"eligible":true,"weight":120,"allocationClass":"estimated"}],"allocated":30,"unallocated":10,"status":"final","method":"output_weight_largest_remainder_v1","reasons":[]},"toolCalls":[{"callID":"call_ex_0001","sessionID":"ses_ex_0001","assistantMessageID":"msg_ex_0001","stepKey":"step_ex_0001","promptKey":"prm_ex_0001","promptConfidence":"high","promptBasis":"prompt_hook","toolName":"srv_example__lookup","lifecycle":"COMPLETED_LIFECYCLE","semanticOutcome":"lifecycle_completed_unknown","identity":{"identityKey":"srv_example|lookup","sourceClass":"mcp_resolved","serverKey":"srv_example","rawServerName":"srv_example","normalizedTool":"lookup","resolution":"resolved","confidence":"high","evidence":["namespace_match","tool_list_match","mcp_list_unique"],"candidates":[],"collision":false},"allocation":{"classification":"estimated","row":{"callID":"call_ex_0001","allocated":30,"eligible":true,"weight":120,"allocationClass":"estimated"}},"corrections":0,"evidence":["hook_before","hook_after"]}],"conservation":{"allocated":30,"unallocated":10,"equalsOutput":true,"status":"final"}}],"unavailableSteps":[],"unattributedOutput":10,"mcpRollups":[{"serverKey":"srv_example","sourceClass":"mcp_resolved","allocated":30,"calls":1,"minConfidence":"high","unresolved":false}],"correctionCount":0,"conflictCount":0,"expiryCount":0,"evictionCount":0,"limitations":["Tool/MCP token values are estimated, never measured","input, reasoning and cache buckets remain unattributed at tool level","cost allocation unavailable in V1","Runtime-unverified: L0/high MCP confirmation, real-provider parallel scheduling, live duplicate/reordered delivery, SIGKILL cleanup","Conflicted measured steps are excluded from allocation, reported as unavailable, and never redistributed or clamped.","Malformed authoritative usage is reported as unavailable and never fabricated, clamped or redistributed.","Bounded correlation degradation can downgrade attribution confidence and prevent finality without changing measured values."]}
{"kind":"cleanup","at":1732000000100,"snapshot":{"calls":1,"completed":1,"failed":0,"beforeOnly":0,"corrections":0,"conflicts":0,"expired":0,"evicted":0}}
```

Reading the example: `measuredOutput: 40` is measured; `allocated: 30` and the
rollup's `30` are estimated (the rollup is derived, not an extra 30 tokens);
`unallocated: 10` is the unattributed remainder. The rollup's `30` must not be
added to the step total.

## In-conversation `/ta-stats`

`ta-stats` is a native read-only V2 **TUI** command provided by the correlator.
It opens a compact dialog containing only per-prompt token usage:

```
Token Usage

Prompt 1 — 12,450 tokens
  Tools: Read ~820 (allocation share) · Grep ~240 (allocation share)
  MCP: context7 ~1,120 (allocation share)
```

- Prompt totals are derived sums of the native input, output, reasoning and
  cache buckets, shown only when all buckets are available; otherwise the
  prompt is marked `token usage unavailable`.
- Tool and MCP values are supplementary estimates marked with `~` and labelled
  with their basis: `footprint` (byte-proxy argument/result estimate) or
  `allocation share` (estimated share of measured output). MCP values come from
  per-call MCP identities, not run-wide rollups, and are never added to prompt
  totals. The CLI report prints both the allocation share and, when available,
  the footprint as separate fields; neither is measured or billed usage.
- Unavailable tool rows are omitted; no reason codes, diagnostics, conservation
  equations, status codes, session IDs, cost, limitations or run-wide figures
  are displayed.
- The full accounting report, including classification labels, finality
  reasons and diagnostics, remains in `npm run report`.

Finalized snapshots are written only at cleanup, but `/ta-stats` can build a
live view from the current session's ledger/attribution records before cleanup.
A finalized snapshot is used only when no live steps exist.

## Limitations

- Tool/MCP token values are estimated, never measured. `input`, `reasoning` and
  cache buckets remain unattributed at tool level.
- Cost allocation is unavailable in the current data path; there is no pricing
  or cost estimation.
- Runtime-unverified: L0/high MCP confirmation, real-provider parallel
  scheduling, live duplicate/reordered delivery, SIGKILL cleanup.
- Conflicted measured steps are excluded from allocation, reported as
  unavailable, and never redistributed or clamped.
- Malformed authoritative usage is reported as unavailable and never
  fabricated, clamped or redistributed.
- Bounded correlation degradation can downgrade attribution confidence and
  prevent finality without changing measured values.
- Bounded dedup/eviction can drop records; emitted vs total counts and explicit
  finality reasons disclose this. `collectorEphemeral: 0` is hard-coded, not an
  observed zero.
- Snapshots are emitted only at cleanup; there is no per-run ID, no snapshot
  `at`, and no per-session split of run-wide counters.
- Mixed v1/v2 logs must be read defensively; v1 `unresolved/high` artifacts are
  historical, not current.
- Phase 4C-3 is conditionally accepted: independent review was waived by
  configuration, not performed. No commits; the package is private and not
  published. Known deferred engine findings remain documented limitations.

## Privacy

Local-only. No external telemetry, network calls, tokenizer, or model calls for
reporting. Producers reduce inputs at the collection boundary to IDs, closed
enums, derived ordinals, and bounded integers via allowlists; no prompt text,
tool arguments, results, error bodies, paths, credentials, or global config
data are emitted. Readers are read-only and derive output solely from
allowlisted snapshot fields. Treat local JSONL as project data and verify it
before sharing.
