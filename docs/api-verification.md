# API verification — OpenCode V2 (pinned 2.4.1)

Status: **locally verified** against installed declarations unless marked otherwise.

## Environment

| Item | Value |
|---|---|
| CLI | `opencode v2.4.1` (`<opencode-binary> --version`) |
| Authoring package | `@opencode/plugin@2.4.1` (installed in this project) |
| V1 package | `@opencode-ai/plugin@1.18.25` exists in the user's global OpenCode dir; **not used here** |
| Install | `npm install --no-audit --no-fund` → `added 272 packages` (transitive deps of the V2 SDK) |

## Verified declarations (local files)

| Claim | Local source |
|---|---|
| `Plugin.define(plugin)` is an identity function; plugin shape `{ id, setup(ctx) }`; `setup` returns `Cleanup = () => Promise<void> \| void` | `node_modules/@opencode/plugin/dist/promise/plugin.d.ts`, `.../plugin.js` |
| Root export is `export * as Plugin from "./plugin.js"` | `node_modules/@opencode/plugin/dist/promise/index.d.ts` |
| `ctx.event.subscribe({ types?, signal?, onActivity? })` returns `AsyncIterable<SelectedEvent<...>>`; `server.connected` excluded from the declared type union (host-side runtime filtering not locally verified) | `node_modules/@opencode/plugin/dist/promise/event.d.ts`, `node_modules/@opencode/client/dist/shared-events.d.ts` |
| Event envelope `{ id, created, metadata?, type, location?, data }` | `node_modules/@opencode/client/dist/promise/generated/types.d.ts` |
| `ctx.tool.hook("execute.before"/"execute.after")` → `Promise<Registration>`; `Registration.dispose()` | `node_modules/@opencode/plugin/dist/promise/tool.d.ts`, `.../registration.d.ts` |
| Hook fields: `tool`, `sessionID`, `agent`, `messageID`, `id` (call ID), `codemode`, `input` (mutable); after adds `status: "completed"|"error"` | `node_modules/@opencode/plugin/dist/promise/tool.d.ts` |
| Config key is `plugins`; can be package string or `{ package, options }` | `https://opencode.ai/docs/config/` + `https://opencode.ai/config.json` |
| Event type literals used by observer | `node_modules/@opencode/protocol/dist/groups/event.d.ts` |

## Observer event field checks

Verified in `node_modules/@opencode/client/dist/promise/generated/types.d.ts`:

- `session.step.started.data`: `sessionID`, `assistantMessageID`, `agent`, `model`, `started`
- `session.step.ended.data`: `sessionID`, `assistantMessageID`, `finish`, `cost`, `tokens`
- `session.tool.input.started.data`: `sessionID`, `assistantMessageID`, `id`, `name`
- `session.tool.called.data`: `sessionID`, `assistantMessageID`, `id`, `input`, `executed`
- `session.idle.data`: `sessionID`
- `session.created.data`: `sessionID`, `projectID`, `location`

The observer records **only** identifiers and enum-like values. It never records
`input`, `result`, `error.message`, `text`, `content`, `title`, `slug`, or `location.directory`.

## Not verified / deliberately excluded

- TUI/GUI plugin surfaces (`@opencode/plugin/tui`, `@opencode/plugin/gui`) — out of scope.
- V1 events (`message.updated`, `message.part.updated`) and V1 `callID` field names — deliberately not used.
- `ctx.session.hook(...)` — not used in this spike.
- Cleanup on abrupt process termination (SIGKILL) — not testable with a one-shot run.
- Behavior of deprecated config key `plugin` — not used.
- Whether every public event reaches a server plugin in multi-location deployments.

## Runtime-verified in Phase 2A (real OpenCode execution)

A deterministic local model fixture (`test/fixtures/fake-model-server.mjs`) supplies a
scripted `shell` tool call; OpenCode 2.4.1 itself parses it, checks permissions, executes
the real built-in tool, and fires hooks. The fixture does **not** invoke plugin handlers.

| Claim | Evidence |
|---|---|
| `ctx.tool.hook("execute.before")` fires for a real tool call | `tool.before` marker with `tool:"shell"`, `callID:"call_smoke_1"`, matching `sessionID`/`messageID` |
| `ctx.tool.hook("execute.after")` fires for the same call | `tool.after` marker with identical IDs and `status:"completed"` |
| Hook ordering is observable | monotonic `seq`: `session.tool.called` (5) → `tool.before` (6) → `tool.after` (7) → `session.tool.success` (8) |
| Config `providers` (plural) is the accepted V2 key | `opencode debug config --standalone` shows the decoded `fake` provider; `opencode run -m fake/tool` executed the tool |
| Custom provider uses built-in package | `"package": "@opencode/ai/providers/openai-compatible"` resolved with no npm install and no credentials |
| `capabilities.tools: true` enables tool-call parsing | real `shell` tool invocation observed with the fixture model |
| Invalid tool name = before-only failure | `tool.before` + `session.tool.failed`, **no `tool.after`** |
| Non-zero shell exit is not a hook-level error | `execute.after` reported `status:"completed"` and `session.tool.success` |
| No content-free exit-code signal is exposed to the correlator | Only `status` and `executed` are allowlisted; `executed:false` also occurs on successful calls, so it cannot classify failure. Non-zero exit remains `COMPLETED_LIFECYCLE` with `lifecycle_completed_unknown` by design. |

Resolved reviewer objection: the deprecated singular `provider` key uses `api/npm/options`;
the V2 `providers` key uses `package/settings/models[].capabilities`. The latter is what
this project uses and what the runtime accepted.

## Phase 3B verified API additions

| Claim | Local source |
|---|---|
| `ctx.session.hook("prompt")` exposes `sessionID`, `messageID`, `prompt`, `metadata?`, `delivery: "steer"\|"queue"`; only the first, second and last are projected | `node_modules/@opencode/plugin/dist/promise/session.d.ts:13-19,199`, `node_modules/@opencode/schema/dist/session-inbox.d.ts:3-4` |
| `session.inbox.delivery.changed` carries `sessionID`, `inboxID`, `delivery`; delivery is mutable after admission | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:1841-1859`; official `PATCH /api/session/{sessionID}/inbox/{inboxID}` docs |
| `session.inbox.enqueued/delivered/cancelled` key on `sessionID` + `inboxID`; `cancelled` has no reason field | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:1800-1859` |
| `session.execution.interrupted` carries `reason: "user"\|"shutdown"\|"superseded"\|"inactivity"` and is not a clean turn boundary | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:1912-1929`; official `POST /api/session/{sessionID}/interrupt?resume=true` docs |
| `session.idle` is ephemeral with only `sessionID`; `SessionMessage.Idle` carries the turn rule and `outcome` | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:2893-2904`, `node_modules/@opencode/schema/dist/session-message.d.ts:1484-1523` |
| Turn = first prompt after last idle until next idle; steered prompts belong to same turn (official API doc) | `https://opencode.ai/docs/api`, operation `GET /api/session/{sessionID}/diff` |
| No `promptID`, `turnID`, `stepID`, `userMessageID`, `parentAgentID`, `parentSessionID`, assistant-message `parentID`, or execution ID in V2 pinned declarations | grep over installed `node_modules/@opencode/**/*.d.ts`; `node_modules/@opencode/schema/dist/session-message.d.ts:978-1186` |
| `session.execution.started/succeeded/failed/interrupted` carry only `sessionID`; they cannot identify a prompt or execution and are not safe turn boundaries | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:1860-1929` |
| `session.idle` groups every step since the previous marker into one turn, including prompts steered in while busy | `node_modules/@opencode/schema/dist/session-message.d.ts:1484-1523` |
| V1 assistant messages have `parentID`, but V1 compatibility is out of scope | `node_modules/@opencode/schema/dist/v1/session.d.ts:1314,1374-1376,1417,1521` |

UNVERIFIED and guarded in code: literal equality `inboxID == prompt-hook messageID`; prompt-hook runtime firing; `session.idle` behavior with queued items; multi-location event visibility.

Internal-only extension: `data.ownerMessageID` is admitted by `src/collect/allowlist.ts` for a caller that can assert an exact assistant-to-user message reference. It is **not** a claimed OpenCode 2.4.1 field and is never inferred from proximity, tool names, turn order or session lineage. With no such assertion, overlapping active prompts stay genuinely unbound.

## Phase 3B runtime note — filtered subscription gaps

`ctx.event.subscribe` is called with a filtered set of 23 event types. Durable `seq` positions for
unsubscribed event types therefore appear as skips to the Phase 3A dedup tracker, which emits
`collector.gap` derived signals. These are recorded as metadata by the correlator plugin but are
**not** used to degrade prompt/step binding confidence, because they are induced by the subscription
filter rather than by missing causal ordering among observed events. `collector.out_of_order` and
`collector.conflict` still degrade confidence. Runtime evidence: simple single-prompt run produced
`bound`/`high` bindings and `degraded: 0` after this decision. See `docs/phase-3b-report.md`.

## Phase 3C Gate 1 — runtime usage evidence (fixture-only probe)

Probe: `test/fixtures/usage-probe-plugin/index.ts` via isolated `test/fixtures/opencode.usage-probe.jsonc`;
full evidence in `docs/usage-probe-report.md`. Real OpenCode 2.4.1 execution with the credential-free
fake model produced:

| Observed | Value / shape | Pinned consistency |
|---|---|---|
| `session.step.ended` | required `tokens` `{input,output,reasoning,cache:{read,write}}`, finite `cost`, `finish`, durable `{aggregateID,seq,version}` | matches `...types.d.ts:2093-2117` |
| Fixture step 1 usage | `{100,20,0,{0,0}}`, cost `0`, `finish:"tool-calls"` | fixture SSE usage mapped by runtime; not fabricated by plugin |
| Fixture step 2 usage | `{0,0,0,{0,0}}`, cost `0`, `finish:"stop"` | zero buckets are **present**, not absent |
| `session.usage.updated` | tokens/cost present, **no `durable`**, identical snapshots `{100,20,0,{0,0}}` | matches ephemeral snapshot declaration `...types.d.ts:2533-2546` |
| Assistant messages via `ctx.session.context()` | `tokens`, `cost`, `finish`, `time.completed`, `model` present; numbers equal matching `step.ended` in this fixture; per-message, not cumulative | matches optional assistant fields `...types.d.ts:3826-3853` |
| Model metadata | `{providerID:"fake", id:"tool", variant:"default"}` from `step.started` and assistant message | matches `ModelRef` `...types.d.ts:615-619` |
| Cost | finite `0` for unpriced fixture provider | present measured zero; no pricing inference |

Conservative semantics retained: step event and assistant-message fallback are **mutually exclusive by rank**
(`step.ended > finalized assistant message > step.failed > none`). Equality was observed twice in this fixture
only and is **not** promoted to a universal fact. Still UNVERIFIED: `step.failed` usage, compaction/auxiliary
usage, retry attempt semantics, `session.idle` in one-shot runs, priced-provider cost, multi-location delivery.

## Phase 3D Gate 1 — tool identity, weight and flush evidence

Probe: `test/fixtures/gate1-probe-plugin/index.ts` via isolated `test/fixtures/opencode.gate1.jsonc`;
script `test/validate-phase3d-gate1.sh`. Real OpenCode v2.4.1 execution with the credential-free
fake model produced:

| Claim | Evidence | Status |
|---|---|---|
| Hook `messageID` equals durable event `assistantMessageID` for a tool call | success/non-zero/unknown runs: identical values across `before`, `after`, `input.started`, `called`, `success`/`failed` | RUNTIME-OBSERVED in fixture; not pinned as general guarantee |
| Hook `id` equals durable event `id` (callID) | same runs; all call IDs `call_smoke_1` | RUNTIME-OBSERVED |
| sessionID matches across hook and event channels | same runs | RUNTIME-OBSERVED |
| Observed order | `input.started → called → before → after → success → step.ended` (local probe seq 10,11,12,13,14,16 in retained log) | RUNTIME-OBSERVED only; no pinned cross-channel order |
| `execute.before.input` runtime representation | `inputKind:"object"`; decoded object, not raw JSON string | RUNTIME-OBSERVED; supports structural byte proxy |
| Weight formula implementable | `nameBytes=5`, `argBytes=51`, `weight=72` in probe; structural serializer with WIDTH 16, caps, no user-code invocation | RUNTIME-OBSERVED + 30 fixture/unit tests |
| Non-zero shell exit | `execute.after.status:"completed"` + durable `session.tool.success` | RUNTIME-OBSERVED (Phase 2A + Gate 1) |
| Before-only unknown tool | `execute.before` + `session.tool.failed`, **no `execute.after`**, matching IDs | RUNTIME-OBSERVED |
| Retry identity | retained log: four `session.step.started` sharing one `assistantMessageID`, retries attempts 2/3/4; only final attempt produced tool events and measured `step.ended` | RUNTIME-OBSERVED; assistantMessageID is finality/usage key with supersede-by-seq, not an attempt key |
| Flush barrier | tool records precede `step.ended`; `session.idle` not delivered; pre-final retries have no token buckets; timestamps invert in retry log | step.ended exposes output, but no reliable all-calls barrier is pinned — allocate at cleanup with late corrections |
| `session.tool.output.*` | absent from pinned declarations | VERIFIED absence |

UNVERIFIED and explicitly guarded: live MCP/Code Mode/subagent hooks, multi-tool/parallel key uniqueness,
`execute.after.status:"error"` occurrence, duplicate/reordered delivery, cross-provider identity behavior.
Details in `docs/phase-3d-gate1-report.md` and `docs/gate1-agent-{a,b}-evidence.md`.

## Phase 3E — complex runtime attribution evidence

All probes used isolated temp `HOME`, project-local fixture config, `--standalone --auto`, credential-free fake
model/local MCP server, and sentinel/privacy scans. Report: `docs/phase-3e-report.md`.

| Gate | Runtime observation | Classification |
|---|---|---|
| MCP | local stdio server methods `initialize`, `tools/list`, `tools/call`; effective tool `alpha_ping`; identity `probable`/`medium`; exact conservation output 20 -> allocated 20, unallocated 0 | RUNTIME-OBSERVED; **not** promoted to L0/high without tool-list confirmation |
| Multi-tool | three distinct native callIDs `call_multi_0/1/2`, identical tool name, distinct weights 71/72/73, exact conservation | RUNTIME-OBSERVED; parallel scheduling itself remains unverified |
| Code Mode | outer `execute` `codemode:false`, nested call distinct `codemode:true`; conserved; nested excluded from allocation | RUNTIME-OBSERVED for this fixture/flag combination (`OPENCODE_FLAGS=full_codemode`) |
| Subagent | parent `subagent` call `call_subagent_1`; derived `session_created_parentID` link; distinct child call `call_child_1`; separate conserved domains | RUNTIME-OBSERVED for this fixture/agent configuration |
| Cross-location | event envelope has optional `location`; collector drops it; no runtime visibility proof | UNVERIFIABLE from one plugin instance; fixture/unit only |

Gate 0 design corrections are active in code: resolver `entry.id` alias, lazy registry refresh, per-call durable seq,
lowest-ordinal duplicate callID canonical, `codemodeConfirmed` eligibility guard, `allocationClass` unavailable for
ineligible rows, scoped rollup `(sessionID, callID)`, and derived session links. MT-07 late-correction injection remains
unit-only because no runtime injection point exists after cleanup.

## Milestone 6 — plugin command API (pinned + runtime-observed)

| Claim | Local source / evidence | Status |
|---|---|---|
| `ctx.command: CommandDomain` | `node_modules/@opencode/plugin/dist/promise/plugin.d.ts:26-32` | PINNED |
| `CommandInvocation { sessionID, prompt, delivery }`; `CommandDefinition { name, description?, execute:(input)=>Promise<void> }`; `CommandEditor.add(definition)`; `CommandDomain.transform` / `reload` | `node_modules/@opencode/plugin/dist/promise/command.d.ts:6-22` | PINNED |
| `Transform<Input>` returns `Registration` with `dispose()` | `node_modules/@opencode/plugin/dist/promise/registration.d.ts:1-2,12` | PINNED |
| Promise adapter wires `host.command.transform/list/reload`; `execute` result is discarded | `node_modules/@opencode/plugin/dist/promise/adapter.js:244-252` | PINNED |
| `SessionSyntheticInput { sessionID, text, description?, metadata?, delivery?, resume? }`; `session.synthetic` is a durable event with `data.text` | `node_modules/@opencode/client/dist/promise/generated/types.d.ts:4499-4512,1951-1969` | PINNED |
| `ctx.command.transform` registers commands; both names appear in `GET /api/command`; `POST /api/session/{id}/command` invokes the handler with exact `sessionID`, `prompt.text` and `delivery:"steer"` | isolated v2.4.1 probe; `docs/milestone-6-stats-m6-0-probe-report.md` | RUNTIME-OBSERVED |
| `ctx.session.synthetic({sessionID,text})` resolves and inserts one `type:"synthetic"` item into `GET /api/session/{id}/inbox`; it is not in `/message` | isolated v2.4.1 probe; same report | RUNTIME-OBSERVED |
| Built-in `opencode.stats` occupies slash name `stats`; plugin `stats` server command can coexist but typed-input precedence is unverified | installed binary (read-only); same report | PARTIAL |
| Literal TUI on-screen rendering, typed-slash precedence, `delivery:"queue"`, multi-location visibility, TUI error surfacing | — | NOT VERIFIED |

Consequence: ship only `ta-stats`; never claim native `/stats` behavior or
literal TUI visibility. Use `session.synthetic` as the sole output route.

## Milestone 6 corrective fix — TUI plugin command API

| Claim | Local source / evidence | Status |
|---|---|---|
| TUI plugin definition is `{ id, setup(ctx) }`; `Plugin.define` is an identity function | `node_modules/@opencode/plugin/dist/tui/plugin.d.ts`, `.../plugin.js` | PINNED |
| Local plugin `tui` entrypoint resolves to `<plugin-dir>/tui` | installed v2.4.1 binary, `PluginModule` resolver (`Ob`: `tui: t(["tui"])`) | BINARY EVIDENCE |
| Plugins exposing a TUI entrypoint are loaded in the TUI via `features.tui` | installed binary (`features:{...h.tui?{tui:!0}:{}}`, active-plugin filter) | BINARY EVIDENCE |
| `ctx.keymap.layer(() => ({ mode, commands }))` registers commands; `KeymapCommand.slash = { name }`, `run(input?)` | `node_modules/@opencode/plugin/dist/tui/context.d.ts:343-408` | PINNED |
| `ctx.ui.slot({ append, render })` claims an app slot and returns a disposer | same file, `SlotClaim`/`UI.slot` (`:200-225`, `:481`) | PINNED |
| `ctx.ui.router.current()` returns `{ type:"session", sessionID }` for an active session | same file, `Route` (`:116-127`) and `UI.router` (`:429-431`) | PINNED |
| `ctx.ui.dialog.alert({ title, message })` displays a modal alert | same file, `DialogAlertOptions` (`:288-291`), `Dialog` (`:332`) | PINNED + RUNTIME-OBSERVED in isolated TUI |
| Built-in `stats` uses the same `ui.slot` → `keymap.layer` → `slash` pattern | installed binary (built-in TUI plugin, `slash:{name:"stats"}`) | BINARY EVIDENCE |

The server-side `session.synthetic` route is deliberately **not** used for this
command: the TUI renders synthetic text only as a short notice built from
`description`, not from `text` (see `docs/milestone-6-stats-tui-output-diagnosis.md`).

## Rule

Any future API claim must be added here with a pinned local declaration path or an
exact-version source URL before it is used in code.
