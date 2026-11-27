# Milestone 6 plan — Native `/stats` command (FROZEN PLANNING PROPOSAL)

**Status:** FROZEN planning proposal for review only. No implementation is authorized by this document.
**Project:** `<project>`. Baseline: Phase 5 ACCEPTED, typecheck PASS, 602/602 tests PASS, 11 credential-free runtime scripts PASS, schema v2, 20 reason codes, no commits.
**Research:** two disjoint local-only agents; main orchestrator source verification and reconciliation. No independent reviewer invoked, per task scope.

## 1. Verified API feasibility

**Registration is feasible and confirmed.** Pinned evidence:

- `Context.command: CommandDomain` — `node_modules/@opencode/plugin/dist/promise/plugin.d.ts:26-32`.
- `CommandEditor.add(definition)`, `CommandDomain.transform`, `CommandDomain.reload` — `node_modules/@opencode/plugin/dist/promise/command.d.ts:16-22`.
- `CommandInvocation {sessionID, prompt, delivery}` and `CommandDefinition {name, description?, execute:(input)=>Promise<void>}` — `node_modules/@opencode/plugin/dist/promise/command.d.ts:6-15`.
- `Transform<Input>` returns a `Registration` with `dispose()` — `node_modules/@opencode/plugin/dist/promise/registration.d.ts:1-2,12`.
- Promise host adapter wires `host.command.transform/list/reload` — `node_modules/@opencode/plugin/dist/promise/adapter.js:244-252`.
- Installed v2.4.1 binary evidence (read-only): server command registry keyed by `name`, `command.updated` publication, slash suggestions from `location.command.list`, `session.command` dispatch with `sessionID: session.id`, raw argument string in `prompt.text`.

Registration pattern (conceptual only; not implemented here):
```ts
const registration = await ctx.command.transform((editor) => {
  editor.add({ name: "stats", description: "...", execute: async (input) => { /* ... */ } });
});
// cleanup: await registration.dispose();
```

**Hard constraints:**

1. `execute` returns `Promise<void>` — a command **cannot directly return formatted text**. The adapter discards resolved values.
2. `/stats` is already a built-in TUI command (`opencode.stats` slash name `stats`, binary evidence). A plugin server command with the same name can coexist in the registry, but typed-input precedence is runtime-unverified.
3. Arguments are a raw `prompt.text` string; no schema or typed validation is provided by `CommandDefinition`.
4. No special permission is needed for a plugin-internal file read; permissions apply to model tool calls.
5. Multi-location visibility and TUI error surfacing are runtime-unverified.

**Name decision:** plan for the requested name `stats`, but Gate M6-0 MUST run a runtime precedence probe. If built-in `/stats` wins, register and ship the reliable alias `/ta-stats` and explicitly document that native `/stats` is occupied; do not claim `/stats` works. Registering both names is allowed only after the precedence probe confirms both callbacks are reachable.

## 2. Output routing constraint

No direct return channel exists. The smallest viable route is `ctx.session.synthetic({ sessionID, text, description?, delivery?, resume:false })`, declared at `node_modules/@opencode/client/dist/promise/generated/types.d.ts:4499-4512` and exposed through `SessionDomain`. Whether a synthetic message renders as a visible text bubble in the conversation is **runtime-unverified**.

Gate M6-0 MUST verify visibility. If synthetic output is not visible, this milestone is blocked; do not substitute `ctx.session.prompt` (it schedules a model turn) without explicit authorization. A file-only fallback would not satisfy "directly inside OpenCode" and is excluded.

## 3. Data availability (strict map)

Snapshot source: latest valid `kind:"attribution_snapshot"` line from the attribution JSONL. `attribution_snapshot` is written only at plugin cleanup; a mid-session command cannot see a finalized snapshot for the current run.

| Display concept | Exact field path | Rule |
|---|---|---|
| schema / target | `schemaVersion`, `targetVersion` | `schemaVersion !== 2` → historical-only, no current figures |
| status | `status` | uppercase `FINAL`/`INCOMPLETE`/`UNAVAILABLE`, shown first |
| reasons | `finalityReasons[].code`, `.sessions[]` | closed message map from `format-snapshot.ts`; no raw `detail`; only when relevant |
| current session | filter `measuredSteps[].sessionID === input.sessionID` | label current; if absent, one-line "no completed snapshot data yet" |
| measured output | `measuredSteps[].measuredOutput` summed for current session | measured; sum of step outputs entering allocation, not cumulative session usage |
| estimated tool allocation | `measuredSteps[].allocation.allocated` summed; `toolCalls[].allocation.row.allocated` for per-tool lines | estimated |
| unallocated | `measuredSteps[].conservation.unallocated` summed | unallocated; do not add to run-wide `unattributedOutput` |
| unavailable calls | `toolCalls[].allocation.classification === "unavailable"` | count only, allocated 0, no fabricated value |
| unavailable steps | `unavailableSteps[]` filtered by session, `.basis`, `.reason` | count only; no token magnitude |
| conservation | `measuredSteps[].conservation.equalsOutput` | derived count "N/M exact", not global completeness |
| MCP rollups | `mcpRollups[]` | derived, estimated, **run-wide**, never an addend; unresolved labelled |
| run-wide unattributed | `unattributedOutput` | run-wide unallocated; never add to per-session unallocated |
| confidence | `mcpRollups[].minConfidence`, `diagnostics.correlation.sessions[].degraded` | ordinal bands only; never probabilities or one global score |
| limitations | `limitations[]` | verbatim subset plus pointer to `npm run report` |

**Must not display:** measured input tokens (not in snapshot), reasoning/cache/cost numbers (not in snapshot), `diagnostics.evictions.collectorEphemeral` (hard-coded 0), run-wide counters split per session, raw JSON/diagnostics, timestamps/run IDs (none exist), `promptConfidence` as token confidence, `mcpRollups[].allocated` as measured or additive, `rollup_classification_conflict` as observed (reserved code only).

## 4. Proposed user experience

Concise output, current session first, measured/estimated/unallocated labels explicit, warnings only when relevant. Synthetic example:

```
/stats  schema v2 · target 2.4.1 · INCOMPLETE
Source: last completed snapshot (cleanup); not live per-session data

CURRENT ses_cur_7f3a
  output 340 measured · tools 210 estimated · unallocated 130
  unavailable 1 step (conflict), 1 tool call (no estimate)
  conservation 2/2 steps exact (allocated + unallocated = output)
  tools (estimated): srv_alpha__lookup 120 · srv_unknown__ping 65 · native_review 25

MCP (derived, run-wide, not a token addend)
  srv_alpha 120 est (1 call, high) · unresolved 65 est (1 call, low)

Run-wide unattributed output 150 (includes other sessions/fallback; do not add)
Other sessions: ses_other_91c2 output 50 measured · tools 30 estimated · unallocated 20
Input / reasoning / cache / cost: not in snapshot — unavailable

Why: step_conflict — a measured step was quarantined by conflict (ses_cur_7f3a)
Why: allocation_incomplete — allocation is incomplete for at least one step (ses_cur_7f3a)
Confidence: ordinal bands only; correlation degraded for ses_cur_7f3a
Limits: tool/MCP tokens estimated, never measured · input/reasoning/cache unattributed · full list: npm run report
```

If `status === "final"` and reasons are empty, `Why:` lines are omitted. If the current session is absent, only the run-wide summary is shown with a one-line current-session notice.

## 5. Architecture (smallest viable, no engine changes)

1. **`src/report/select-snapshot.ts`** (new, pure): export `selectLatestSnapshot(text: string): Record<string, unknown> | undefined`. Extract the latest-valid selection loop from `scripts/report.ts:26-45`; preserve v1/v2 and malformed-line behavior.
2. **`scripts/report.ts`**: import helper, remove inline loop. Behavior and exit codes unchanged; Phase 5 CLI tests must stay green.
3. **`src/report/format-snapshot.ts`**: add one exported pure function `formatStats(snapshot: unknown, currentSessionID: string): string`. Reuse private helpers (`isObject`, `scalar`/`safeScalar`, `figure`, `Sum`/`add`/`render`, `REASON_MESSAGES`). No clock, file access or network.
4. **`plugins/token-attribution-correlator/index.ts`**: in `setup`, register the command via `ctx.command.transform`, close over `attributionPath`, read JSONL with `node:fs`, call selector + formatter, emit via `ctx.session.synthetic`. Add `registration.dispose()` to cleanup. No writes, no model calls, no engine state mutation.
5. **Tests**: `test/milestone6-format-stats.test.ts`, `test/milestone6-command-stats.test.ts`, `test/milestone6-select-snapshot.test.ts`, `test/milestone6-command-runtime.test.ts` (probe, conditional).
6. **Docs**: update `docs/api-verification.md` with verified command API claims and runtime limitations; update `README.md`, `docs/quickstart.md`, `docs/output-guide.md`; create `docs/milestone-6-report.md` at Build.

No dependency, package.json, config, engine, ledger, allocation, MCP, collector or correlator accounting changes.

## 6. Files expected to change at Build

- New: `src/report/select-snapshot.ts`, tests above, `docs/milestone-6-report.md`.
- Modified: `src/report/format-snapshot.ts`, `scripts/report.ts`, `plugins/token-attribution-correlator/index.ts`, `README.md`, `docs/quickstart.md`, `docs/output-guide.md`, `docs/api-verification.md`.
- Not modified: `package.json`, `opencode.attribution.jsonc`, global config, fixtures (except runtime probe config if explicitly gated), engine modules.

## 7. Gate sequence

- **M6-0 — API/runtime feasibility probe:** verify command registration, name precedence (`/stats` vs `/ta-stats`), synthetic visibility, sessionID delivery, and args. Stop if `/stats` cannot be made reliable or synthetic output invisible.
- **M6-1 — pure helpers:** selector + `formatStats` with unit tests.
- **M6-2 — plugin command wiring:** stub-context tests; no runtime claims yet.
- **M6-3 — CLI integration:** ensure selector extraction preserves Phase 5 CLI behavior.
- **M6-4 — isolated runtime validation:** fresh HOME, synthetic local model, invoke command, inspect rendered text, privacy scan.
- **M6-5 — final verification:** typecheck, full suite, runtime scripts, docs consistency; stop.

## 8. Acceptance criteria

1. A plugin command is registered through the verified `ctx.command.transform` API and disposed on cleanup.
2. The command name is reachable in an isolated runtime probe; if `/stats` collides with built-in, `/ta-stats` is the documented reliable name and the collision is recorded.
3. `input.sessionID` is used for current-session prioritization; no fabricated session ID.
4. Output text is rendered inside the session via verified `ctx.session.synthetic`; no model turn is scheduled.
5. Status/reasons appear before figures; labels preserved; measured input shown as unavailable; MCP derived/run-wide/non-additive; no double counting.
6. Missing snapshot, in-progress session, historical v1, malformed data and privacy sentinels are handled explicitly.
7. Existing 602 tests and Phase 5 CLI behavior remain green; no engine changes.
8. No dependencies, global config, publishing, dashboard, historical browser, optimization hints, Phase 4C-4 or other scope-excluded work.

## 9. Risks and limitations

- `/stats` built-in collision may make the requested name unreliable; fallback `/ta-stats` is planned.
- Synthetic message rendering is runtime-unverified and is the largest feasibility risk.
- Snapshots exist only at cleanup; `/stats` is never live current-session usage.
- MCP rollups are run-wide and cannot be filtered to the current session from the snapshot.
- No measured input/reasoning/cache/cost exists in the snapshot.
- Multi-location command visibility, TUI error surfacing, structured arguments, and host cleanup invocation remain unverified.
- Runtime probe must avoid credentials; headless slash dispatch may not be possible, in which case runtime-in-command rendering remains NOT TESTED and no claim is made.

## 10. Scope exclusions

No engine redesign, no new telemetry/network/tokenizer/pricing, no dashboard, no historical session browser, no optimization suggestions, no packaging/publishing, no global config changes, no commits, no Phase 4C-4, no unrelated tests or audits.

## 11. Stop condition

This is a plan only. Await explicit Build authorization. Do not implement `/stats` from this document.
