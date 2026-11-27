# Real-session `/ta-stats` Tools/MCP failure — root cause and fix

**Status:** root cause identified from the real execution path, targeted fix implemented and verified in a real isolated TUI session with stale project logs present. No commit, push, publish, global config, credential or dependency change.

## 1. Actual root cause(s)

### Primary confirmed cause — live reader selected a stale JSONL file
The correlator server writes attribution/ledger JSONL relative to its own process cwd (`/home/kd/.smoke/…` in the real environment, with no env overrides). The TUI plugin previously selected the **first non-empty** candidate: `<TUI cwd>/.smoke/attribution.jsonl`. When the TUI was launched from the project checkout, a stale project-local `.smoke/attribution.jsonl` existed and was selected. That file had no records for the invoking session, so live snapshot construction returned `undefined` and `/ta-stats` fell back to an old finalized snapshot or showed no prompts — making Tools/MCP appear `None` despite genuine live activity.

Evidence:
- Server cwd `/home/kd`; TUI cwd `/home/kd/projects/opencode-token-attribution`.
- No attribution/ledger/correlator env overrides in any relevant process.
- Live correlator appended to `~/.smoke/*.jsonl`; stale project `.smoke/*.jsonl` existed with different-session records.
- Reader logic `plugins/token-attribution-correlator/tui/index.ts` previously chose first non-empty candidate, not the candidate containing the current session.

### Contributing causes already fixed but necessary
- Live tool records originally dropped `durable`, so cross-channel reconciliation could not repair hook/durable `assistantMessageID` mismatches.
- MCP identity was re-resolved live with `toolList: []`, causing misclassification/unavailability; emit-time identity persistence was required.
- The ambiguity guard was initially too broad, withholding legitimate local `unresolved` identities.
- These were real defects, but the isolated fixture passed because it pinned env paths and did not include a stale project log. The real session still failed until source selection was fixed.

## 2. Production execution path traced

1. Native local tool or native MCP tool invocation fires `execute.before`/`execute.after` hooks (`plugins/token-attribution-correlator/index.ts`).
2. `emitTool()` writes `kind:"tool"` records with content-free weight, namespace, durable refs and stored MCP identity.
3. Durable events append `kind:"event"` records to correlator log; measured steps append `kind:"step"` with five native token buckets to ledger log.
4. `/ta-stats` TUI resolves current session ID from `ctx.ui.router.current()`.
5. Reader builds candidate source pairs (explicit env/option, cwd `.smoke`, home `.smoke`, plugin-relative).
6. New `selectLiveSource()` chooses the first candidate containing records for the invoking session.
7. `buildLiveSnapshot()` filters by session, reconciles tool calls, applies allocation eligibility and stored identity, and calls the existing snapshot builder.
8. `formatStats()` renders native input, delta, estimated Tools and MCP; finalized snapshot remains fallback.

The exact point where attribution was lost in the real session was **step 5/6**: the wrong JSONL pair was selected before live reconstruction began.

## 3. Why the earlier fix and isolated fixture passed

- The isolated verification set `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG` / `LEDGER_LOG`, or had no competing stale `.smoke` file in the TUI cwd, so the reader necessarily chose the live file.
- The real session had no env overrides and a non-empty stale project `.smoke` file; old reader logic preferred it by cwd.
- Therefore the earlier fix proved reconstruction correctness but not real source selection.

## 4. Targeted changes made

- Added `src/report/live-source.ts`:
  - pure `selectLiveSource(candidates, sessionID)`;
  - chooses the first candidate containing current-session records, preserving explicit env/option precedence and avoiding stale non-empty files.
- Modified `plugins/token-attribution-correlator/tui/index.ts`:
  - builds explicit/cwd/home/plugin-relative source candidates;
  - reads candidate records and selects by session presence before building the live snapshot;
  - keeps MCP-list null handling and the existing minimal dialog.
- Added `test/live-source-selection.test.ts` with 5 tests: correct session selection, explicit precedence, no candidate, tie order, malformed records.
- No engine, accounting, finalization, schema, CLI, global config or dependency change.

## 5. Tests and results

- `npm run typecheck`: PASS.
- `npm test`: **686/686 PASS, 0 fail** (681 prior + 5 new source-selection tests).
- Existing finalized snapshot, CLI, cross-channel, privacy and live attribution suites remain green.

## 6. Genuine real-session verification evidence

An actual OpenCode 2.4.2 TUI session was run with:
- temp isolated HOME and project copy;
- **stale non-empty project `.smoke` log for a different session**;
- live correlator writing `~/.smoke` with no env overrides;
- server cwd = HOME, TUI cwd = project (verified by `/proc/*/cwd` booleans);
- native local `shell` tool and genuine native `semgrep_get_supported_languages` MCP tool.

Aggregate source-selection result: project candidate score 0, home candidate score 20, selected source = home. MCP records had `codemode=false`, `codemodeConfirmed=true`, stored identities, and real native tool dispatch.

Observed `/ta-stats` before cleanup:

```text
Token Usage

Prompt 1 — 100 tokens
  Tools: shell ~20
  MCP: None
Prompt 2 — 0 tokens (-100)
  Tools: None
  MCP: None
Prompt 3 — 140 tokens (+140)
  Tools: None
  MCP: semgrep_get_supported_languages ~20
Prompt 4 — 0 tokens (-140)
  Tools: None
  MCP: None
```

- Both Tools and MCP populated in the same live session.
- Native input and deltas visible.
- Stale project snapshot would have produced "No completed prompts for this session yet"; it was not selected.
- Cleanup rows occurred after both dialog captures.

## 7. Session isolation

- Selection requires the invoking session ID to be present in candidate records.
- Live builder filters ledger/tool records by exact session ID.
- `formatStats` filters measured steps by the same session ID.
- No cross-session records appeared in the dialog.

## 8. Finalization compatibility

- Finalized snapshots still generated at cleanup and remain the CLI report source.
- Live data and finalized snapshots are never summed.
- Existing snapshot, CLI and finalization tests pass.

## 9. Privacy review

Aggregate scan of captured dialogs and logs found zero hits for: typed prompts, tool arguments, `apiKey`, `Authorization`, `Bearer`, `eyJ`, `sk-`, prompt/result sentinels or sensitive path fragments. No raw identifiers were printed in verification evidence.

## 10. Limitations

- Reproduced with a credential-free synthetic model and isolated MCP config, not the user's exact machine state or a real provider.
- OpenCode `--standalone` spawns its private server with launcher cwd; the reproduction explicitly arranged server cwd = HOME and TUI cwd = project. Other launch patterns may differ.
- Some MCP records resolve `mcp_unresolved` before registry refresh; emit-time identity normally resolves them, but the live row can be labelled by tool name rather than server key.
- Tool-result continuation steps are rendered as extra prompt rows with 0 native input; deltas remain honest but non-monotonic.
- Escape dismissal not re-verified.

## 11. Verdict

**REAL-SESSION TOOLS/MCP FAILURE FIXED AND VERIFIED.**

The confirmed failure was stale JSONL source selection in the live `/ta-stats` reader. Session-aware source selection fixes it, with both local tool and native MCP estimates visible in a real active TUI session before cleanup. Stop here.
