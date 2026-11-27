# `/ta-stats` minimal usage view — implementation report

**Status:** implemented and verified. Presentation-only change; no accounting-engine, schema, dependency, SDK, configuration or command-routing change.
**Verification:** `npm run typecheck` PASS; `npm test` 645/645 PASS; 11/11 credential-free runtime scripts PASS.

## 1. Changes made

- Replaced `formatStats` in `src/report/format-snapshot.ts` with a compact per-prompt renderer.
- Removed the supplementary native-usage block, attribution block, MCP internals, unallocated/unavailable sections, accounting section, limitations, status/reason lines, session IDs, schema/SDK versions, native cost and all diagnostics from the TUI output.
- Deleted now-unused native aggregation helpers from the TUI formatter path.
- Updated M6/M7 formatter, selector, command and TUI tests to assert the compact contract while retaining their determinism, privacy, session-isolation and no-side-effect intent.
- `formatSnapshot` (the CLI report) is unchanged; its accounting detail remains available there.

## 2. Display format

```
Token Usage

Prompt 1 — 12,450 tokens
  Tools: Read ~820 · Grep ~240
  MCP: context7 ~1,120
Prompt 2 — 8,320 tokens
  Tools: Bash ~560
  MCP: None
```

Rules:
- One heading, no blank lines between prompts, no trailing sections.
- Prompts are ordered by deterministic `stepKey`; only the invoking session's steps are shown.
- A prompt with unavailable native usage renders `Prompt N — token usage unavailable`.
- A snapshot with no steps for the invoking session renders `No completed prompts for this session yet.`
- Non-v2 snapshots also render that one-line message; no version or historical explanation is displayed.

## 3. Data sources

| Displayed value | Source |
|---|---|
| Prompt total | `measuredSteps[].nativeUsage` (input + output + reasoning + cache.read + cache.write), summed only when all five buckets are present and finite |
| Tool usage | `measuredSteps[].toolCalls[].allocation.row.allocated` where classification is `estimated` and identity is not MCP |
| MCP usage | Same allocated field for tool calls whose `identity.sourceClass` begins with `mcp_`; labelled by `identity.serverKey` or tool name |
| Prompt order | sorted `stepKey` |
| Current session | `CommandInvocation.sessionID` / TUI `ui.router.current()` |

Run-wide `mcpRollups` are not used for the per-prompt MCP line because they have no step association; using them would invent a per-prompt relationship.

## 4. Estimated vs native display handling

- Prompt totals are native-derived sums of measured buckets and are shown as plain counts with a thousands separator.
- Tool and MCP values are estimates and always carry `~`; no `(measured)` wording appears anywhere in the TUI output.
- Unavailable tool rows are omitted rather than shown as zero; no reason codes or eligibility terms are displayed.
- Native cost is preserved in snapshots but no longer shown in `/ta-stats`.
- Missing or partial native buckets produce `token usage unavailable`; no bucket is zero-filled.

## 5. Accounting integrity

- No producer, ledger, allocation, MCP or conservation code was modified.
- `allocated + unallocated == measuredOutput` remains unchanged in schema v2.
- MCP estimates are never added to prompt totals; run-wide unallocated output is not displayed.
- Session isolation is preserved: only steps matching the invoking session are rendered.
- Privacy: output contains only generated ordinals, safe tool/MCP names and bounded integers; no path, prompt, argument, result, credential or diagnostic text.

## 6. Tests and results

- `npm run typecheck`: PASS.
- `npm test`: **645/645 PASS, 0 fail** (same count as baseline; obsolete assertions were replaced, not simply deleted).
- Credential-free runtime scripts: **11/11 exit 0**.
- New/updated tests cover:
  - multiple prompts and deterministic ordering;
  - complete, missing and partial native usage;
  - multiple tools within one prompt;
  - MCP calls within one prompt and `MCP: None`;
  - estimated `~` labels and no measured mislabelling;
  - old v2 snapshots, empty snapshots and historical v1 snapshots;
  - compact output and removal of every forbidden section;
  - privacy sentinels absent;
  - TUI dialog path via stubbed `ui.dialog.alert`;
  - session isolation and no model turn/synthetic message.
- End-user review: opening `/ta-stats` now shows only how many tokens each prompt, tool and MCP used (plus the unavoidable `token usage unavailable` marker when native data is missing). No accounting explanation remains.

## 7. Limitations

- MCP rows are derived from per-call MCP tool identities, not from run-wide rollups; rollup-based MCP totals are no longer displayed in the TUI.
- Native cost remains in snapshots and the CLI path but is intentionally absent from `/ta-stats`.
- No real-provider workload was run for this presentation change; the local fixture model was used in earlier validation.
- A fresh real-TUI visual capture of the final compact view was not obtained; the stub TUI test verifies the dialog payload and prior runtime work verified the dialog mechanism.
- CLI `npm run report` still shows the detailed accounting report by design.

## 8. Files modified

- Modified: `src/report/format-snapshot.ts`, `test/milestone6-format-stats.test.ts`, `test/milestone6-select-snapshot.test.ts`, `test/milestone6-command-stats.test.ts`, `test/milestone6-tui-stats.test.ts`, `test/m7-native-usage.test.ts`.
- Added: this report.
- Not modified: engine, ledger, allocation, MCP, collector, CLI, `package.json`, global config, MCP config, SDK pin, dependencies.
- Git: no commits. Nothing published.

Stop here. No further phase is authorized.
