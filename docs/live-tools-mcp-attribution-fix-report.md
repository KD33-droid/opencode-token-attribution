# Live tools and MCP attribution fix report

**Status:** implemented and verified with a genuine combined live-session workload. No global config, credential, dependency, correlator accounting or snapshot schema change. No commit, push, tag or publish.

## 1. Original symptoms

- Live `/ta-stats` could show `Tools: None` and `MCP: None` even after genuine local tool and MCP activity.
- Native input usage and deltas could work while tool/MCP attribution remained empty, so native input success was not accepted as sufficient.
- Prior live TUI evidence proved only the happy path for local tools (`Tools: shell ~20`) and never showed a non-`None` MCP line.

## 2. Root cause — local tool attribution

The live snapshot builder reconstructed `ToolCallRecord`s from `kind:"tool"` JSONL records but **dropped the `durable` field**. `reconcileCrossChannelCalls()` only reconciles groups containing a durable-bearing record, so the cross-channel fix was a no-op in the live path (`src/tools/cross-channel.ts:59-60`). When hook `messageID` and durable `assistantMessageID` differed, the eligible hook record never attached to the measured step; the attached durable record had `codemodeConfirmed:false` and became ineligible.

The live path also lacked the finalization guard `isFinalizeFlushedMissingAfter`, creating a small eligibility divergence. Fixed for parity.

## 3. Root cause — MCP attribution

The TUI plugin has no registered-tool-list API and passed `toolList: []` into `resolveMcpIdentity()`. Native MCP calls were re-resolved live without the server-side registry, so identities could degrade to `unresolved`/`mcp_unresolved`, be classified as ordinary local tools, or be omitted entirely. Finalization used the full server registry (`plugins/.../index.ts:415-423`), but live readers did not.

## 4. Shared or independent causes

The causes were **independent but adjacent**: local tools failed because durable identity was dropped before reconciliation; MCP failed because identity was re-resolved without the registry. Both were fixed at the live reconstruction boundary, without changing the attribution engine.

## 5. Implementation details

- `plugins/token-attribution-correlator/index.ts`
  - `emitTool()` now resolves content-free MCP identity with the live server registry and persists `identity` on every `kind:"tool"` record.
  - Finalization logic unchanged; it still resolves identity with the full registry.
- `src/report/live-snapshot.ts`
  - Preserves `durable`, `evicted` and stored `identity` from tool records.
  - Runs `reconcileCrossChannelCalls()` on complete records, so cross-channel identity reconciliation is active live.
  - Reuses stored identity instead of re-resolving with an empty tool list; falls back to the resolver only when no stored identity exists.
  - Applies the same `isFinalizeFlushedMissingAfter` eligibility guard as finalization.
  - Withholds estimates only for MCP-specific ambiguous identities (`mcp_unresolved`, `unknown_tool_failed`); plain local `unresolved` remains a valid non-MCP default.
- `plugins/token-attribution-correlator/tui/index.ts`
  - Preserves `null` when the TUI MCP server list is unavailable, so identity resolution can report catalog unavailability.
  - Builds the live snapshot for the invoking session as before.

No changes to allocation weights, MCP resolver rules, ledger, finalization timing, schema version or CLI reporting.

## 6. Files modified

- Modified: `plugins/token-attribution-correlator/index.ts`, `plugins/token-attribution-correlator/tui/index.ts`, `src/report/live-snapshot.ts`.
- Added: `test/m7-live-tools-mcp-attribution.test.ts`, this report.
- Prior uncommitted live-session support files in the working tree were left intact; no unrelated file was modified by this task.

## 7. Tests added

`test/m7-live-tools-mcp-attribution.test.ts` adds 9 tests:

- durable cross-channel reconciliation live;
- emit-time MCP identity consumed without a TUI tool registry;
- stored native identity prevents MCP misclassification;
- local and MCP estimates coexist;
- multiple local tools and multiple MCP calls;
- ambiguous MCP identity conservative;
- finalized records never added to live attribution;
- privacy sentinels absent;
- native input and delta unchanged with both categories.

## 8. Verification results

- `npm run typecheck`: PASS.
- `npm test`: **681/681 PASS, 0 fail** (672 prior baseline + 9 new tests).
- Credential-free runtime scripts: **11/11 exit 0** (`validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, Phase 3D/3E scripts, usage-ledger, usage-probe).
- Existing finalized snapshot, CLI report, privacy and cross-channel suites remain green.

## 9. Genuine local-tool workload evidence

An isolated TUI session completed a harmless prompt whose model tool call executed the native `shell` tool. `/ta-stats` showed before cleanup:

```text
Prompt 1 — 100 tokens
  Tools: shell ~20
  MCP: None
```

The correlator log contained matching `kind:"tool"` records with `codemode=false`, `codemodeConfirmed=true`, a valid weight and a matching session/assistant ID.

## 10. Genuine native MCP workload evidence

In the same session, a second prompt caused a genuine native MCP invocation:

- Tool: `semgrep_get_supported_languages`
- Source: installed `semgrep mcp` server copied structurally into the isolated config; no install, no credential access.
- Record evidence: `namespaceRaw="semgrep"`, `codemode=false`, `codemodeConfirmed=true`, `identity.sourceClass="mcp_resolved"`, `identity.serverKey="semgrep"`; `identity` present in all emitted tool records.
- `/ta-stats` showed before cleanup:

```text
Prompt 3 — 100 tokens (+100)
  Tools: None
  MCP: semgrep_get_supported_languages ~20
```

This is real native MCP dispatch, not Code Mode, shell wrapper, proxy or fabricated record.

## 11. Combined live-session verification

One real OpenCode 2.4.2 TUI session, isolated HOME, credential-free fake provider, native `shell` and native Semgrep MCP in the same session.

Observed final dialog before cleanup:

```text
Token Usage

Prompt 1 — 100 tokens
  Tools: shell ~20
  MCP: None
Prompt 2 — 0 tokens (-100)
  Tools: None
  MCP: None
Prompt 3 — 100 tokens (+100)
  Tools: None
  MCP: semgrep_get_supported_languages ~20
Prompt 4 — 0 tokens (-100)
  Tools: None
  MCP: None
```

- Both Tools and MCP were populated in the same live session.
- Native input and prompt-to-prompt delta were visible.
- Local tool was not misclassified as MCP; MCP was not misclassified as a local tool.
- Both dialog captures preceded the correlator `cleanup` row by ~25 seconds.
- All temporary artifacts/processes were removed; no project or global config was edited.

## 12. Session isolation

- Live ledger and tool records are filtered by exact invoking `sessionID`.
- Prompt rows are filtered by `sessionID` in `formatStats`.
- Cross-channel reconciliation preserves session identity.
- No cross-session data appeared in the captured dialog.
- Empty live state does not inherit another session's data.

## 13. Finalization compatibility

- Finalized snapshots are still produced at cleanup and remain the CLI report source.
- Live records and finalized snapshots are never summed; tests assert no duplication.
- Emit-time identity is additive and does not alter finalization identity resolution.
- Schema v2 compatibility and CLI report regression tests pass.

## 14. Privacy review

- Aggregate scan of workload logs found 0 hits for typed prompts, shell arguments, `apiKey`, `Authorization`, `Bearer`, `eyJ` or `sk-`.
- Tool records contain no forbidden content fields (`prompt`, args, results, error bodies).
- Dialog text contained only generated token counts, tool/MCP names and `~` estimates.
- No raw prompt, tool argument, tool result, credential or sensitive path was displayed.

## 15. Limitations

- The live TUI workload used a credential-free synthetic local fixture model; no real provider was used.
- Tool-result continuation steps are rendered as additional “Prompt N” rows with 0 native input; deltas remain honest but non-monotonic.
- The live MCP row is labelled by tool name because duplicate cross-channel records can keep an earlier `mcp_unresolved` identity with no `serverKey`; the finalized snapshot resolves it to `mcp_probable`/`serverKey:"semgrep"`.
- `/ta-stats` had to be invoked via the command palette in the pty driver; typing `/ta-stats` as model text did not dispatch the command.
- Escape dismissal was not re-verified.
- Real external MCP servers with credentials were not used.

## 16. Verdict

**LIVE TOOL + MCP ATTRIBUTION FIXED AND VERIFIED.**

Both native local tools and native MCP calls are attributed and displayed in `/ta-stats` during an active session, with unchanged accounting, finalization, privacy and session isolation. Stop here.
