# `/ta-stats` live-session implementation report

**Status:** implemented and verified. Finalized snapshots and the CLI reporting pipeline remain intact. No global config, credential, dependency, correlator accounting or engine change.

## 1. Root cause

`/ta-stats` read only `{kind:"attribution_snapshot"}` records from `attribution.jsonl`. Those snapshots are written exclusively by `finalizeAttribution()` during plugin cleanup (`plugins/token-attribution-correlator/index.ts:532-534,575`), so completed prompts in an active session were visible only in the in-memory ledger / `ledger.jsonl` step records, never to the TUI command. The selector also picked the last valid snapshot globally, so a stale snapshot from another session produced "No completed prompts for this session yet."

## 2. Design chosen

Build a **live schema-v2 snapshot** from the correlator's existing active-session records, reusing the existing pure engine:

- `ledger.jsonl`: `kind:"step"` records with `label:"measured"` and all five native token buckets.
- `attribution.jsonl`: `kind:"tool"` records with tool name, namespace, codemode confirmation, weight and lifecycle.
- `allocateStepOutput()`, `resolveMcpIdentity()` and `buildAttributionSnapshot()` perform the same allocation/identity/snapshot work as finalization.
- `/ta-stats` prefers the live snapshot when the invoking session has completed steps; otherwise it falls back to the latest finalized snapshot. It never sums both sources.
- Cumulative `snapshot` ledger records and finalized `attribution_snapshot` records are never used as live addends.

No second attribution engine, no new collector, no accounting changes.

## 3. Implementation details

- New `src/report/live-snapshot.ts`:
  - Parses ledger/tool records, filters strictly by invoking `sessionID`.
  - Dedupes completed steps by `assistantMessageID`; dedupes/reconciles tool calls by `(sessionID, callID)` using the existing `reconcileCrossChannelCalls()` helper.
  - Computes allocation with existing `allocateStepOutput()` and eligibility `codemodeConfirmed ? !codemode : false`.
  - Resolves MCP identity with existing `resolveMcpIdentity()` using TUI-side MCP server list data.
  - Builds a `SnapshotInput` and returns `buildAttributionSnapshot(...)` with native usage preserved.
- Modified `src/report/stats-command.ts`: `buildStatsText` accepts an optional `liveSnapshot` and uses it before file-based selection; fallback behavior unchanged.
- Modified `plugins/token-attribution-correlator/tui/index.ts`:
  - Resolves ledger log path (env override, then beside attribution log).
  - Reads and parses both local JSONL files.
  - Gets MCP server data synchronously from `ctx.data.location.mcp.server.list()`.
  - Builds a live snapshot for the current session and passes it to `buildStatsText`.
  - Keeps the same minimal `ui.dialog.alert` output and slash command name.
- Output contract unchanged: prompt native input, signed delta, `~` tool/MCP estimates; no IDs, status, diagnostics, cost, limitations or raw content.

## 4. Files changed

- Added: `src/report/live-snapshot.ts`, `test/m7-live-session-stats.test.ts`, this report.
- Modified: `src/report/stats-command.ts`, `plugins/token-attribution-correlator/tui/index.ts`.
- Not modified: engine allocation/MCP/ledger/correlator finalization, CLI formatter, global config, fixtures, dependencies.

## 5. Tests added

`test/m7-live-session-stats.test.ts` covers:

1. zero completed prompts in an active session;
2. one completed prompt;
3. multiple prompts;
4. native input rendering;
5. prompt-to-prompt delta;
6. local tool estimation with `~`;
7. MCP estimation shown separately;
8. session isolation;
9. completed prompts without eligible attribution;
10. no double counting when finalized records are also present;
11. finalized-snapshot fallback;
12. cross-channel reconciliation;
13. privacy sentinels absent.

## 6. Verification results

- `npm run typecheck`: PASS.
- `npm test`: **672/672 PASS, 0 fail**.
- Credential-free runtime scripts: **11/11 exit 0**.
- Existing CLI report regression tests remain green.
- Privacy tests pass; dialog contains no prompts, tool arguments/results, paths or credentials.
- Finalized snapshot tests remain green; cleanup still produces `attribution_snapshot`.

## 7. Actual live TUI verification

A fresh isolated OpenCode TUI session with a credential-free fake provider was driven through a pseudo-terminal. Two prompts completed while the session remained alive, and `/ta-stats` was invoked after each.

Observed dialog excerpts (ANSI-stripped, content-free):

```text
Token Usage
Prompt 1 — 100 tokens
  Tools: shell ~20
  MCP: None
Prompt 2 — 140 tokens (+40)
  Tools: shell ~20
  MCP: None
```

- Live data appeared **before cleanup/termination** (dialog capture mtime preceded the correlator `cleanup` row).
- Prompt-to-prompt input delta was visible (`+40`).
- Local tool attribution appeared as `Tools: shell ~20`, not `None`.
- The same session's data was shown; no other session was mixed in.
- No raw prompt sentinel, tool command, tool result, path, `apiKey`, `Bearer`, `eyJ` or `sk-` appeared in the dialog.
- A separate run with a fixture-generated `(+100)` / `(-100)` delta also showed live prompt rows before cleanup.

This is real interactive TUI evidence, not only unit-test evidence. The model was a synthetic local fixture, not a real provider.

## 8. Snapshot/finalization compatibility

- Finalized snapshots are still generated only at cleanup and remain the CLI report source.
- `/ta-stats` uses live data only when the current session has completed steps; otherwise it falls back to the previous finalized path.
- Live and finalized sources are never summed; test LIVE-08 proves no duplication.
- Existing cross-channel reconciliation remains active for live tool records.

## 9. Session isolation

- Ledger and tool records are filtered by exact invoking `sessionID` before aggregation.
- Live snapshots are built only for that session.
- Empty live data does not inherit another session's snapshot unless no live steps exist and the finalized fallback is explicitly used.
- Forked sessions retain separate IDs.

## 10. Privacy review

- Live builder reads only allowlisted content-free fields from JSONL records.
- No prompt text, tool input, tool output, credential or sensitive path enters the snapshot or dialog.
- Throwing/invalid records are skipped; missing native fields remain unavailable.
- The TUI capture was scanned for sentinels and secret patterns; clean.

## 11. Limitations

- Live MCP identity uses TUI-side MCP server list data without a registered-tool list API; identity may degrade conservatively to `probable`/`unresolved` rather than `resolved/high`.
- Tool allocation remains estimated from byte proxies, never measured.
- Some fixture steps with no native usage render `0 tokens`/`Tools: None` honestly; that is not a fabrications.
- No real-provider TUI run was performed; the live TUI check used a credential-free local fixture.
- Escape dismissal was not re-verified in this implementation.
- Live data requires the correlator's JSONL sinks to be writable in the running environment.

## 12. Verdict

**LIVE `/ta-stats` SUPPORT IMPLEMENTED AND VERIFIED.**

The command now displays completed prompts, native input, deltas and estimated tool/MCP usage during an active session, with finalized reporting and accounting semantics unchanged. No commit, push, tag or publish.

Stop here.
