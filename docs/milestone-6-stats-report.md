# Milestone 6 implementation report — native `/ta-stats` command

**Status:** implementation and verification complete. No engine accounting change, dependency, config change, publication, commit or next milestone.
**Authority:** explicit Build authorization after Gate M6-0 returned READY WITH COMMAND-NAME RESTRICTION.
**Frozen inputs:** `docs/milestone-6-stats-plan.md`, `docs/milestone-6-stats-test-catalog.md`, `docs/milestone-6-stats-preflight-report.md`, `docs/milestone-6-stats-m6-0-probe-report.md`.

## 1. Features implemented

- Registered a native read-only V2 command **`ta-stats`** via the verified `ctx.command.transform(editor => editor.add(...))` API. **`stats` is never registered** and built-in `/stats` is not replaced or overridden.
- Command uses the invoking `sessionID` verbatim, has no arguments, reads no prompt text, writes nothing, schedules no model turn, and delivers exactly one `ctx.session.synthetic({ sessionID, text, description, resume:false })` message.
- Added a pure latest-valid-snapshot selector shared by the command and the existing CLI; `scripts/report.ts` behavior and exit codes are unchanged.
- Added `formatStats(snapshot, currentSessionID)`, a pure deterministic plain-text summarizer that preserves the measured / estimated / unavailable / unallocated distinction, prioritizes the invoking session, suppresses non-v2 figures as historical, labels MCP as derived/run-wide/non-additive, and emits warnings only when relevant.
- Handles missing file, missing snapshot, malformed lines, incomplete snapshot, absent current-session data and delivery failure without throwing into the user or fabricating values.

## 2. Files changed

**Production / wiring**
- `src/report/select-snapshot.ts` (new, pure): `selectLatestSnapshot`, `sawJsonRecord`.
- `src/report/format-snapshot.ts`: added `formatStats`; existing `formatSnapshot` untouched.
- `src/report/stats-command.ts` (new): command definition, registration helper, handler, outcome type.
- `scripts/report.ts`: replaced inline selection loop with the shared helper; behavior unchanged.
- `plugins/token-attribution-correlator/index.ts`: registers command in `setup`, closes over `attributionPath`, adds existing registration to cleanup disposal. No collector/ledger/allocation/MCP/accounting code touched.

**Tests (22 new)**
- `test/milestone6-command-stats.test.ts` (8), `test/milestone6-format-stats.test.ts` (10), `test/milestone6-select-snapshot.test.ts` (3), `test/milestone6-report-cli-parity.test.ts` (1).

**Docs**
- `docs/api-verification.md`, `docs/quickstart.md`, `docs/output-guide.md`, `README.md`, this report.

Not modified: `package.json`, `opencode.attribution.jsonc`, global config, engine modules, fixtures, dependencies. No commits.

## 3. Frozen test catalog results (M6-01 … M6-24)

| ID | Result | Evidence |
|---|---|---|
| M6-01 registration/lifecycle | PASS | `test/milestone6-command-stats.test.ts`: exactly one `ta-stats` definition, never `stats`; `dispose()` called once; no-op path for mock contexts without `command`. |
| M6-02 invocation context | PASS | Same file: exact `sessionID`, prompt argument ignored, one delivery with `resume:false` and constant description. |
| M6-03 name precedence | PASS (runtime, restricted) | Isolated v2.4.1 server catalog listed `ta-stats` and **no** `stats`; `POST /api/session/{id}/command` with `ta-stats` reached the handler. Confirms the M6-0 restriction; typed `/stats` precedence remains deliberately unclaimed. |
| M6-04 synthetic visibility | PARTIAL — session-state delivery verified, literal TUI rendering unverified | Inbox item with correct session and exact text observed; no TUI available headlessly. See §6. |
| M6-05 latest valid snapshot | PASS | `test/milestone6-select-snapshot.test.ts`: setup/snapshot/cleanup JSONL selects last valid snapshot; malformed lines ignored. |
| M6-06 mixed v1/v2 | PASS | Same file: v2 selected, v1 not presented as current. |
| M6-07 no/malformed snapshot | PASS | Same file: `undefined` returned; `sawJsonRecord` distinguishes object records from malformed-only input. |
| M6-08 CLI unchanged | PASS | `test/milestone6-report-cli-parity.test.ts`: exit codes 0/1/1/2 and report behavior preserved after selector extraction. |
| M6-09 current-session priority | PASS | `test/milestone6-format-stats.test.ts`: only current-session figures in `CURRENT`; no cross-session pooling. |
| M6-10 classification labels | PASS | Same file: `(measured)`, `(estimated)`, `(unallocated)` labels; estimate never labelled measured. |
| M6-11 no measured input | PASS | Same file: exact `input / reasoning / cache / cost: not in snapshot — unavailable`; no inferred or zero input. |
| M6-12 unavailable/unallocated | PASS | Same file: unavailable count-only, unallocated labelled and not added. |
| M6-13 conservation warning | PASS | Same file: warning present only for non-conserving step. |
| M6-14 MCP non-double-count | PASS | Same file: derived/run-wide/not-an-addend header; rollup value never added to tool total. |
| M6-15 finality reasons | PASS | Same file: status/reasons before figures, closed messages, deterministic order, no raw `detail`. |
| M6-16 historical v1 | PASS | Same file: schema v1 suppressed, no token figures. |
| M6-17 privacy | PASS | Same file: sentinels in non-authoritative fields absent from output; safe IDs retained. |
| M6-18 determinism | PASS | Same file: shuffled arrays and repeated calls byte-identical. |
| M6-19 missing snapshot | PASS | `test/milestone6-command-stats.test.ts`: no-snapshot text delivered, no fabricated digits/path. |
| M6-20 in-progress session | PASS | Same file: "no completed snapshot data for this session yet" with run-wide summary; other session ID absent. |
| M6-21 read-only, no model turn | PASS | Same file: one read, no writes, no `session.prompt`, no side effects through deps. |
| M6-22 malformed data | PASS | Same file: no crash, no raw JSON/path/credential. |
| M6-23 session isolation | PASS | Same file: each invocation shows only its own `CURRENT` block. |
| M6-24 runtime output | PASS (headless) | Isolated runtime: readable delivered text, labels preserved, privacy scan clean, no model turn. Literal TUI rendering not observed. |

Totals: 22 automated tests added; 624/624 tests pass. M6-03/04/24 are runtime-probe rows whose evidence is recorded here, not as additional node tests.

## 4. Verification results

- `npm run typecheck`: **PASS** (exit 0, no diagnostics).
- `npm test`: **624/624 PASS, 0 fail** (602 baseline + 22 Milestone 6 tests).
- Credential-free runtime scripts: **11/11 exit 0** (`validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, `validate-phase3d-gate1.sh`, `validate-phase3d.sh`, `validate-phase3e-codemode.sh`, `validate-phase3e-mcp.sh`, `validate-phase3e-multi.sh`, `validate-phase3e.sh`, `validate-phase3e-subagent.sh`, `validate-usage-ledger.sh`, `validate-usage-probe.sh`).
- Change inventory by mtime: only the production/wiring, test and doc files in §2 plus existing `.smoke/` runtime-script outputs changed. No engine module changed.

## 5. Runtime evidence (observed, credential-free)

Environment: fresh `<smoke-dir>` with isolated HOME, project copy, absolute plugin path, local fake OpenAI-compatible provider (`apiKey:"fake"`, `127.0.0.1:8765`), no global config modification. `opencode debug paths` confirmed home/data/config/state/cache/log/db under the temp HOME.

1. **Snapshot generation:** `opencode run --standalone --auto -m fake/tool` exited 0, produced 1 `attribution_snapshot` line with `status:"final"`, 2 measured steps, `unattributedOutput:0`.
2. **Registration:** after the first session prompt, `GET /api/command` listed built-ins plus exactly one new entry:
   `{"name":"ta-stats","description":"Show the latest token-attribution snapshot (measured/estimated/unallocated)"}`. Count of `"name":"stats"` = 0.
3. **Dispatch + current session:** `POST /api/session/{id}/command` with `{"name":"ta-stats","text":""}` returned no error. The exact snapshot session received one inbox item:
   - `output 20 (measured) · tool allocation 20 (estimated) · unallocated 0`
   - `conservation 2/2 steps exact (allocated + unallocated = output)`
   - `tools (estimated): shell 20`
   - MCP header `estimated, derived, run-wide, not a token addend`; no rollups reported.
   - `input / reasoning / cache / cost: not in snapshot — unavailable`.
4. **Different session:** same snapshot, different invoking session → `no completed snapshot data for this session yet` plus run-wide summary; no unrelated session figures.
5. **Missing snapshot:** empty attribution JSONL → `Token Attribution — no completed snapshot available yet. Snapshots are written when the plugin cleans up.`
6. **No model turn:** message list before and after dispatch was byte-identical (1587 bytes both), with the same `assistant`, `tool`, `idle`, `user` types. Only the inbox gained a `type:"synthetic"` item.
7. **Cleanup:** temp environment removed (`temp_removed=yes`); global config unchanged (below).

## 6. TUI visibility evidence and limitation

Observed: `ctx.session.synthetic` resolved and inserted exactly one `type:"synthetic"` inbox item containing the full generated text, with the correct `sessionID`, `description:"token-attribution stats"`, `delivery:"steer"`. Pinned declarations identify this as a durable `session.synthetic` event with `data.text` (`docs/api-verification.md`), and the M6-0 probe established the same route.

**Not observed:** literal on-screen rendering in an interactive TUI. The validation environment is headless; typed-slash input does not dispatch server commands through `opencode run`. Therefore "visible in the TUI" is **not claimed as verified**. What is verified is delivery into the session's inbox, which is the runtime-verified route and the TUI's consumption channel. Any future claim of literal visual rendering requires an in-TUI check.

## 7. Privacy findings

- Privacy scan of delivered inbox text: no `Bearer`, `sk-`, `eyJ`, key headers, real paths (`<home>/`, `<smoke-dir>`), synthetic setup prompt text, or credentials.
- Units tests place space-bearing sentinels in non-authoritative fields (reason `detail`, `limitations`, raw fields, tool names); none appear in output (M6-17, M6-22).
- The command ignores `prompt.text` entirely; no argument, tool argument, tool result or file path is read or emitted. The attribution path is used only for reading and never printed.

## 8. Accounting integrity

- No collector, ledger, correlator, allocation, MCP or snapshot-builder source changed; no accounting semantics altered.
- Displayed `output 20 (measured)` is the sum of `measuredSteps[].measuredOutput`; `tool allocation 20 (estimated)` is the sum of conservation/allocation estimates; `unallocated 0` is the per-session leftover. They are not mixed.
- MCP figures are labelled derived, run-wide and non-additive; no rollup value is added to the tool total. Run-wide `unattributedOutput` is never added to per-session unallocated values.
- Input/reasoning/cache/cost are explicitly unavailable — no zero substitution. Unavailable steps/calls are counts only. Historical (non-v2) snapshots show no figures.

## 9. Remaining limitations

- Literal TUI rendering and typed-slash precedence remain unverified; `/ta-stats` is the only supported name.
- Ephemeral `delivery:"queue"`, multi-location visibility, TUI error surfacing under `Command.ExecutionError`, cleanup `dispose()` invocation at real shutdown, and duplicate/reordered dispatch were not exercised in runtime.
- Snapshots are still emitted only at cleanup; `/ta-stats` cannot show live in-progress usage and does not trigger an on-demand finalize.
- MCP rollups are run-wide and cannot be attributed to the invoking session from the snapshot alone.
- No packaging, publishing, dashboard, historical browser, optimization suggestions, telemetry, dependency or Phase 4C-4 work was performed.

## 10. Integrity confirmations

- Global config mtime: `2026-11-25 12:52:34.052654926 +0530`, unchanged.
- Global config sha256: `7403df735c4a05dba92e5042f3009d0fedebb0f0c1bd1880e63e9c554712e3d9`, unchanged.
- Git: `master`, **no commits**; project files untracked. Nothing published.

## 11. Acceptance

Milestone 6 is complete within the frozen scope: native `/ta-stats`, shared pure selector/formatter, 22 tests covering M6-01…M6-24 evidence, clean typecheck/full suite/runtime scripts, credential-free isolated runtime validation, honest labels and accounting, and no global config change or commit. Stop here; await explicit authorization for any further milestone.
