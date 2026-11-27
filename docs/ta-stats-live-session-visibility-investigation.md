# `/ta-stats` live-session visibility investigation

**Status:** READ-ONLY investigation. No source, test, config, runtime, dependency or correlator change.

## 1. Symptom

In a native OpenCode TUI session where at least one prompt had completed, `/ta-stats` displayed:

```text
No completed prompts for this session yet.
```

The user expected that completed prompt to be visible.

## 2. Relevant implementation paths

- TUI entrypoint: `plugins/token-attribution-correlator/tui/index.ts:60-79`
  - `ctx.ui.router.current()` supplies the session ID only when `route.type === "session"` (`:66-72`).
  - `buildStatsText({ attributionPath }, { sessionID })` is called (`:73-76`).
- Shared text builder: `src/report/stats-command.ts:70-98`
  - Validates the session ID via `safeScalar`; empty/invalid yields `invalid_session` (`:72-73`).
  - Reads only the configured attribution JSONL (`:76-81`).
  - No snapshot → different message: `NO_SNAPSHOT` = "no completed snapshot available yet. Snapshots are written when the plugin cleans up." (`:55-56`, `:86-88`).
- Snapshot reader: `src/report/select-snapshot.ts:31-48`
  - Accepts `kind === "attribution_snapshot"` OR numeric `schemaVersion` + string `status`.
  - **Last valid snapshot in file order wins** (`:44-46`); it is not selected per session.
- Formatter: `src/report/format-snapshot.ts:443-453`
  - Non-v2 snapshot → "No completed prompts for this session yet." (`:446`).
  - Filters `snapshot.measuredSteps` by exact `sessionID` equality (`:448-451`).
  - Zero matching steps → the reported message (`:452-453`).
- Producer: `plugins/token-attribution-correlator/index.ts:348-535`
  - `finalizeAttribution()` builds and writes `{kind:"attribution_snapshot", ...snapshot}` at `:532-534`.
  - It is called **only** from the cleanup/dispose function at `:575` (`await stage("finalize", ...)`).
  - Comment at `:350-351`: allocation is finalized only at cleanup/flush; `step.ended` is not an all-calls barrier.

## 3. Data lifecycle

| Stage | What happens | Visible to `/ta-stats`? |
|---|---|---|
| Prompt completion | prompt hook ingests admission (`index.ts:214-217`); events recorded as markers in correlator/ledger/attribution logs (`:319-333`) | No |
| Step completion (`session.step.ended`) | triggers assistant-message fallback inspection (`:334-336`); writes ledger records via `writeLedger` | No |
| Tool invocation | writes `{kind:"tool"}` records (`:174-186`) | No |
| Plugin cleanup/flush | `finalizeAttribution()` reads `ledger.listMeasuredSteps()`, builds snapshot, writes `attribution_snapshot` (`:359`, `:532-534`) | Yes — this is the only snapshot source |

Measured steps exist in the ledger before cleanup, but `/ta-stats` never reads the ledger file or live in-memory ledger. It reads only `attribution.jsonl` and only snapshot records.

## 4. Command data source

- File resolution: plugin option → `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG` → `<cwd>/.smoke/attribution.jsonl` → `<homedir>/.smoke/attribution.jsonl` → plugin-relative fallback (`tui/index.ts:31-48`).
- It reads that single file with `readFileSync` (`tui/index.ts:74`; `stats-command.ts:78`).
- It selects the **last valid snapshot anywhere in the file**, not the latest snapshot for the invoking session (`select-snapshot.ts:44-46`).
- It filters that snapshot's `measuredSteps` by the invoking session ID (`format-snapshot.ts:451`).

## 5. Session identity handling

- Source: TUI `ui.router.current()`; if not a session route, the user gets a different "no active session is available" message (`tui/index.ts:66-72`, `:77`).
- Session IDs are validated by `SAFE_SCALAR` (`src/privacy/scalars.ts:10-14`).
- Filtering is exact string equality (`format-snapshot.ts:451`); no normalization or cross-session mapping.
- Forked sessions receive new IDs (`index.ts:196-209`), so parent/child IDs need not match.
- Because `selectLatestSnapshot` is global, a stale snapshot from a prior session can be selected even when the current session has completed prompts in the live ledger.

## 6. Existing test coverage

- Zero completed prompts / no snapshot: `test/milestone6-tui-stats.test.ts:169-185,208-232`; `test/milestone6-command-stats.test.ts:236-265,267-298,347-381`.
- One completed prompt: fixtures are pre-written snapshots (`test/milestone6-tui-stats.test.ts:121,188-206`; `test/m7-native-usage.test.ts:236-265`).
- Multiple completed prompts: only direct formatter tests (`test/m7-native-usage.test.ts:218-234,276-319`), not the TUI dialog.
- "Active session": always a stub router (`test/milestone6-tui-stats.test.ts:4-6,32-53`). No test uses a live OpenCode session with a completed prompt.
- Finalized snapshot: covered (`test/milestone6-command-stats.test.ts:300-345,383-420`).
- Documented timing: `docs/quickstart.md:149-151,177-179`; `docs/milestone-6-stats-report.md:84,111`; `docs/milestone-6-stats-tui-fix-report.md:81`; `docs/ta-stats-minimal-usage-view-implementation-report.md:31`.

No test or runtime evidence shows `/ta-stats` displaying data for prompts completed inside a still-active session.

## 7. Root cause

**Confirmed lifecycle limitation, not a UI rendering defect and not a session-ID bug in the current path.**

The observed message means a valid v2 snapshot was found, but its `measuredSteps` had no entry for the invoking session ID (`format-snapshot.ts:448-453`). This is expected for a still-running session because:

1. Snapshots are written only during plugin cleanup (`index.ts:575`), not at prompt completion.
2. `/ta-stats` reads only `attribution_snapshot` records from the JSONL file.
3. The reader selects the last valid snapshot globally, which may belong to a previous session/plugin lifetime, so the current session ID does not match.
4. Live ledger data for completed prompts is not exposed to the TUI command.

Therefore the correlator is behaving according to its current design.

## 8. Evidence and limitations

- Source evidence is exact and consistent across producer, reader and formatter.
- Test evidence confirms all "completed prompt" cases use pre-written cleanup snapshots.
- No live TUI reproduction was performed here; the screenshot was supplied by the user.
- Cannot prove whether the selected snapshot came from a previous session or from a v1/unknown record without inspecting the user's sanitized JSONL; both produce the same message.
- No credentials, raw prompts, tool arguments or private results were inspected or reproduced.

## 9. Recommended minimal remediation

No source change is authorized by this investigation. If remediation is later authorized, the smallest presentation-only improvement would be:

1. Select the latest snapshot whose `measuredSteps` contain the invoking session ID, rather than the last snapshot globally.
2. Change the message to explicitly state the lifecycle cause, e.g. "No finalized snapshot for this session yet — snapshots are written at plugin cleanup."

This would improve truthfulness and avoid showing a stale global snapshot, but **would not make live completed prompts visible**. True live visibility requires a producer/lifecycle change (e.g. emitting a snapshot or safe live summary at prompt completion) and would change attribution engine behavior; it is out of scope for this investigation.

Stop here. No fix implemented.
