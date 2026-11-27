# Phase 3C Gate 1 — Usage Semantics Probe Report

**Status:** Gate 1 evidence collected; **no ledger implemented**, no production files modified.
**Target:** OpenCode CLI `v2.4.1` (`<opencode-binary> --version`), `@opencode/plugin@2.4.1`.
**Authoritative plan:** `<plan-dir>/phase-3c-plan.md` (Gate 1, §12 matrix rows 6/14/16, §18).
**Tool policy:** local pinned declarations and existing fixtures first; no Firecrawl, no external docs needed, no credentials exposed, no global config changes, no dependency changes, no commits.

---

## 1. Runtime setup

| Item | Value |
|---|---|
| Project | `<project>` |
| Fixture config | `test/fixtures/opencode.usage-probe.jsonc` |
| Probe plugin (fixture-only) | `test/fixtures/usage-probe-plugin/index.ts`, plugin id `usage-probe` |
| Model fixture | existing `test/fixtures/fake-model-server.mjs`, `127.0.0.1:8765/v1` |
| Provider | `fake` via built-in `@opencode/ai/providers/openai-compatible`, `apiKey:"fake"` placeholder |
| Model | `fake/tool`, `capabilities.tools:true`, no credentials |
| Isolation | script `mktemp -d <smoke-dir>`, config copied into `$SMOKE/home/.config/opencode/opencode.jsonc`, `export HOME="$SMOKE/home"` |
| Other isolation | `mcp.servers:{}`, no global plugins, `compaction.auto:false`, `update:"disable"`, no `OPENCODE_CONFIG` override |
| Log | env `OPENCODE_USAGE_PROBE_LOG` → `$SMOKE/usage-probe.jsonl`, truncated before run |
| Command | `timeout 180 opencode run --standalone --auto --session ses_ta_usage_probe --title ta-usage-probe -m fake/tool "RUN_USAGE_PROBE SENTINEL_USAGE_PROBE_9f2c NEVER_REVEAL"` |
| Script | `test/validate-usage-probe.sh`, executed twice; both runs printed `USAGE_PROBE_VALIDATION_PASS` |
| Tool side effect | `.smoke/native-tool-marker` == `ok` (real OpenCode shell execution; probe injected no tool results) |

The probe plugin loaded only via the isolated fixture config. It subscribes to the six required event
types plus `session.idle` as an extra finality trigger; it registers **no** tool hooks, permission
hooks, transforms, context hooks or extra model calls. The `ctx.session.context({sessionID})` call is
the read-only session-context API (`node_modules/@opencode/client/dist/promise/client.d.ts:255`,
`SessionContextInput`/`SessionContextOutput` in `.../generated/types.d.ts:4543-4548`), **not**
`ctx.session.hook("context")`.

## 2. Probe method

For every subscribed event the plugin writes one `kind:"event"` row containing only:
`event` type, `created`, `sessionID`, `assistantMessageID` where applicable, `finish`, the five
token buckets, `costUSD`, presence flags (`tokensPresent`/`costPresent`), and `durable`
(`aggregateID`, `seq`, `version`) when present. Token projection requires all five finite buckets;
missing or malformed buckets are never zero-filled. Model projection accepts only safe
`providerID`/`id`/`variant` strings.

At each trigger (`session.usage.updated`, `session.step.ended`, and also `session.step.failed`,
`session.compaction.ended/failed`, `session.idle`) the plugin calls `ctx.session.context({sessionID})`
and inspects only assistant messages. It writes one `kind:"assistant"` row per
`(trigger, sessionID, assistantMessageID)` containing `id`, tokens, cost, `finish`,
`time.completed`, model and `retry.attempt`, plus explicit presence flags and a derived `finalized`
boolean (`tokens` present **and** `time.completed` present). It never reads `content`, `text`, `error`,
`native`, `files`, `metadata`, `rawFinish`, paths or raw responses. All strings pass a strict
identifier/enum regex; all numbers must be finite.

Probe-first discipline: the script was first run with shape-only assertions, the log was printed and
inspected, and only then were exact token/cost/model/seq assertions added. A second full run passed
with those exact assertions in place.

## 3. Actual observed event types

Observed in both runs (identical set and order):

| # | Event | Durable seq | Notes |
|---|---|---|---|
| 1 | `session.step.started` | 6 | first step (tool call), `model` present, no tokens/cost |
| 2 | `session.usage.updated` | none | ephemeral snapshot, tokens/cost present |
| 3 | `session.step.ended` | 13 | first step, `finish:"tool-calls"`, tokens/cost present |
| 4 | `session.step.started` | 14 | second step (final answer), `model` present, no tokens/cost |
| 5 | `session.usage.updated` | none | ephemeral snapshot, tokens/cost present |
| 6 | `session.step.ended` | 19 | second step, `finish:"stop"`, tokens/cost present |

`OBSERVED_EVENT_TYPES` = `["session.step.started","session.usage.updated","session.step.ended"]`.

Not observed in this fixture scenario, therefore **UNVERIFIED** (not assumed):
`session.step.failed`, `session.compaction.ended`, `session.compaction.failed`, `session.idle`,
`session.retry.scheduled`. Durable seq gaps (7–12, 15–18) are consistent with the filtered
subscription/other unsubscribed event types, as previously documented for Phase 3B.

## 4. Actual token and cost field shapes and values

Shape on every usage-bearing event and assistant message:
`{ input:number, output:number, reasoning:number, cache:{read:number, write:number} }`;
`costUSD:number` (MoneyUSD). Five buckets stay separate; no `total` field was logged or used.

| Source | finish | input | output | reasoning | cache.read | cache.write | costUSD |
|---|---|---:|---:|---:|---:|---:|---:|
| step 1 `session.step.ended` | `tool-calls` | 100 | 20 | 0 | 0 | 0 | **0** |
| step 2 `session.step.ended` | `stop` | 0 | 0 | 0 | 0 | 0 | **0** |
| `session.usage.updated` #1 | — | 100 | 20 | 0 | 0 | 0 | **0** |
| `session.usage.updated` #2 | — | 100 | 20 | 0 | 0 | 0 | **0** |
| assistant msg 1 (both triggers) | `tool-calls` | 100 | 20 | 0 | 0 | 0 | **0** |
| assistant msg 2 (both triggers) | `stop` | 0 | 0 | 0 | 0 | 0 | **0** |

Observations:

- The fixture supplies `usage: {prompt_tokens:100, completion_tokens:20, total_tokens:120}` only on
  the tool-call frame. OpenCode maps this to `input:100, output:20, reasoning:0, cache.read:0,
  cache.write:0` on step 1. The follow-up "done" completion has no usage bucket: the runtime emits
  explicit **zeros**, not absent fields (`tokensPresent:true`, all five buckets `0`). This confirms
  zero ≠ absent at runtime.
- `costUSD` is exactly `0` for every usage-bearing event and assistant message: the fixture provider
  is unpriced. Cost is present (not absent/zero-filled by the plugin) and finite.
- Both `session.usage.updated` rows are identical `{100,20,0,0,0}` / cost `0`. This is consistent with
  a session cumulative/latest snapshot; because step 2's own usage is all zeros, this run cannot
  distinguish "cumulative total" from "latest step" numerically. It is nevertheless **not additive**:
  summing the two snapshot rows would double-count step 1. Both rows lack `durable`.
- The second snapshot retains step 1's numbers even after step 2 ended with zero usage; no snapshot
  with `{200,40,...}` or similar was observed.

## 5. Finality behavior

- `session.step.ended` is the terminal usage source. Both steps produced one `step.ended` row each,
  with `durable.version:1` and increasing `seq` (6→13, 14→19). `created` is finite; `finish` is an
  allowlisted enum (`tool-calls`, `stop`).
- No `step.failed` event occurred; failed-step shapes and optional `tokens?`/`cost?` remain
  **UNVERIFIED** at runtime.
- `session.idle` was not delivered to this plugin during a one-shot standalone `opencode run`; the
  probe still observed finalized messages via the step/snapshot triggers. Whether `session.idle`
  would add finality information remains **UNVERIFIED**.

## 6. Assistant-message fallback visibility

Two distinct assistant messages were visible through `ctx.session.context({sessionID})`:

| Message (prefix) | finish | Trigger rows | finalized |
|---|---|---|---|
| `msg_211fc2398001wcOC31dhSfRbWw` | `tool-calls` | `session.usage.updated`, `session.step.ended` | true |
| `msg_211fc2457001CdNfUqyP5bGK1l` | `stop` | `session.usage.updated`, `session.step.ended` | true |

- Every inspected assistant message had `tokens` present, `time.completed` present, `cost` present,
  `finish` present and `model` present → `finalized:true` in all four assistant rows. No in-progress
  message (missing `time.completed`/`tokens`) was observed at any trigger, including at the
  `session.usage.updated` that preceded its `step.ended`.
- `time.completed` equals the matching `step.ended.created` exactly in both steps (observed
  e.g. `1795598066761` for step 1 and `1795598066808` for step 2 in the first run; the script
  asserts agreement within 5 ms to tolerate timing jitter). Timestamps are not pinned values.
- Assistant message tokens/cost/finish match the corresponding `step.ended` values exactly for both
  steps. This is direct runtime evidence for the plan's "same-numbers identity", but only for this
  credential-free fixture and two steps; the plan's rank-based mutual exclusion remains the safe
  design (never sum both sources).
- Assistant messages are **per-message**: the second message's assistant row is `{0,0,0,0,0}` even
  though the session snapshot at the same moment is `{100,20,0,0,0}`. They must not be conflated.
- Model metadata on both step.started and assistant messages is
  `{providerID:"fake", id:"tool", variant:"default"}`. Note the runtime supplies `variant:"default"`;
  "absent variant" was not observed in this fixture.

## 7. Retry and compaction

- **Retry UNVERIFIED.** No `session.retry.scheduled` event was observed (not subscribed in this
  probe), and every inspected assistant message had `retryPresent:false`, so no `retry.attempt` value
  was available. Per-attempt vs cumulative token semantics were not tested.
- **Compaction UNVERIFIED.** `compaction.auto:false` and the single short prompt produced neither
  `session.compaction.ended` nor `session.compaction.failed`. No compaction tokens/cost/model shape
  was observed at runtime.
- **Step failure UNVERIFIED.** The fixture model never failed; `step.failed` optional usage fields
  were not exercised.

## 8. Confirmed facts

1. `session.step.started` carries `model` (`providerID`, `id`, `variant`) and no usage; it is durable
   with `version:1`.
2. `session.step.ended` carries all five token buckets, finite `costUSD`, `finish` and a durable ref;
   the fixture's SSE usage maps to `{100,20,0,0,0}` / `0` USD.
3. `session.usage.updated` carries tokens/cost but **no durable** ref; it is a snapshot and must
   never be added to per-step usage.
4. Zero-valued token buckets are present (not absent) when the model supplies no usage for a step.
5. Cost for an unpriced fixture provider is finite `0`, present on all usage-bearing events.
6. Finalized assistant messages are visible via `ctx.session.context({sessionID})` at both
   `session.step.ended` and `session.usage.updated` triggers, with `tokens`, `cost`, `finish`,
   `time.completed`, `model` and no `retry`; `time.completed` coincides with `step.ended.created`.
7. Assistant-message numbers equal the matching `step.ended` numbers in this fixture (two steps).
8. Assistant messages are per-message, distinct from cumulative session snapshots.
9. Privacy scan clean: no sentinel, `NEVER_REVEAL`, `command`, `Bearer`, `eyJ`, `sk-`, PEM header,
   `<home>/`, `/.smoke/` or `/tmp/opencode/` in the probe log.
10. Fixture-only probe did not interfere with real tool execution (`native-tool-marker` == `ok`).

## 9. Unverified assumptions (carry forward, do not promote to facts)

| Claim | Status | Fallback in later Build |
|---|---|---|
| Step tokens == assistant-message tokens generally | observed twice in this fixture only | rank-based mutual exclusion; never sum both |
| `step.failed` optional tokens/cost presence at runtime | UNVERIFIED | per-field labels; no synthetic zero |
| Compaction tokens/cost/model shape and duplication in session totals | UNVERIFIED | isolated auxiliary namespace; never sum with `usage.recorded` |
| Retry `attempt` and per-attempt vs cumulative tokens | UNVERIFIED | attempt metadata only; supersede by identity |
| `session.idle` finality visibility | UNVERIFIED (not delivered in one-shot run) | finalized message determined by `tokens` + `time.completed` |
| Priced provider cost values | UNVERIFIED (fixture unpriced → `0`) | pin exact cost only after observation; no pricing logic |
| Multi-location / other model provider field mapping | UNVERIFIED | structural projector fails closed |

## 10. Fixture limitations

- Deterministic local model with scripted SSE; only two steps (one tool call + one text answer), one
  session, one model, no credentials, no network beyond localhost.
- Unpriced provider means `costUSD:0` everywhere; no pricing path is exercised.
- No failure, retry, compaction, steering/queue, subagent, fork, multi-location or interrupted turn
  scenario. No `session.idle` delivery in standalone one-shot mode.
- The probe is a **fixture-only** plugin under `test/fixtures/`; it is never loaded by production
  config and implements no ledger, no allocation and no persistence.
- The project's `.smoke/native-tool-marker` side effect is expected and is not part of the probe log.
- Exact `created`/`completed` timestamps and session/message IDs vary per run and are deliberately
  not pinned; token buckets, cost, model fields and seq positions were pinned after observation.

## 11. Gate 1 verification results

- `./test/validate-usage-probe.sh`: **PASS** on both the observation run and the pinned-assertion
  run; prints `USAGE_PROBE_VALIDATION_PASS`.
- `node --test test/usage-probe.test.ts`: **4 tests, 4 passed, 0 failed**.
- `npx tsc --noEmit`: **PASS** (exit 0, no diagnostics).
- `npm test` (full regression): **71 tests, 71 passed, 0 failed**.

**Gate 1 is satisfied.** No ledger files were created and no production source, plugin, config,
dependency or global setting was modified.
