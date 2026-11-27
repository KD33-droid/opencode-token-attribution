# Real-workload verification — Context7 + local tools

**Verdict:** **FAIL** against the stated pass criteria. Real Context7 MCP calls and local tool calls occurred through the normal runtime lifecycle, but they did not appear as attributed tool/MCP usage in the finalized snapshot or `/ta-stats` view. No records were fabricated and no code was changed.

## 1. Environment summary

- OpenCode: `v2.4.2`; pinned SDK `@opencode/plugin@2.4.1`.
- Source: current working tree with the cross-channel reconciliation fix; no SDK/config/credential changes for this task.
- Live plugin catalog: `token-attribution-correlator` active with `server: true` and `tui: true`; `context7` active with `server: true`.
- Global config: correlator, Context7 plugin and nine MCP servers present; no values or credentials printed, no global config modified.
- Context7 tools discovered normally: `context7.resolve-library-id` and `context7.query-docs`.

## 2. Workload performed

- Resolved the OpenCode library ID through Context7.
- Retrieved current OpenCode Skills documentation via Context7 (`/anomalyco/opencode`).
- Retrieved OpenCode plugin tool/hook documentation via a second successful Context7 query.
- Used local shell tools to create an isolated skills example under `/tmp/opencode/ctx7-workload` and validate its JSON structure.
- The session already contained multiple user prompts; prompt input values and deltas were exercised.

One Context7 query against `/websites/opencode_ai_plugins` returned no matching documentation and was not counted as successful.

## 3. Actual successful invocation counts

| Category | Count | Evidence |
|---|---:|---|
| Context7 MCP — successful | **3** | 1 `resolve-library-id`, 2 `query-docs` calls returned documentation text |
| Context7 MCP — failed | 1 | `query-docs` on `/websites/opencode_ai_plugins` returned "No documentation matched" |
| Local tool invocations (deliberate workload) | **2+** | shell create of isolated example, shell/Python validation; additional read-only inspection tools used |
| Failed invocations counted as success | 0 | failed Context7 query excluded |

## 4. `/ta-stats` result

The formatter was run against the actual latest finalized snapshot for the active session. It showed correct prompt input figures and prompt-to-prompt deltas, for example:

```text
Prompt 1 — 50,454 tokens
Prompt 2 — 2,246 tokens (-48,208)
...
```

But tool/MCP lines were `Tools: None` / `MCP: None` throughout. The interactive TUI dialog itself was not opened by this agent; the formatter view was inspected from the real snapshot. A user-visible TUI check remains outstanding.

## 5. Cross-channel reconciliation evidence

- Attribution log contained 14 `context7_*` tool records and 9,442 total tool records from the live runtime path.
- Finalized snapshots contained **2** `context7_*` tool calls, both with `identity.sourceClass: nested` and `allocation.classification: unavailable`.
- `cross_channel_identity_reconciled` appeared **0** times; no call group had two distinct `assistantMessageID` values for the same `(sessionID, callID)`.
- Therefore reconciliation conditions were not satisfied in this environment; the new fix was not exercised by this workload, and no ambiguous merge occurred.
- No duplicate allocation evidence was observed: the two Context7 calls were distinct call IDs.

## 6. Why the pass criteria were not met

- The Context7 tools were invoked through Code Mode (`tools.context7...`). Their hook records show `codemode: true` with `codemodeConfirmed: true`.
- The correlator deliberately marks Code Mode calls ineligible for output allocation (`eligible = codemodeConfirmed ? !codemode : false`) so nested tool activity is not counted as model-emitted output.
- Consequently Context7 MCP calls are captured as records but render as `MCP: None`, which is honest but fails the requirement that Context7 attribution appear in `/ta-stats`.
- Local tool attribution was also absent in the finalized snapshot view: only one `edit` tool call appeared in the snapshot, classified `native`/`unavailable`, with durable-only evidence; most live tool records were not present in that snapshot's measured steps.

## 7. Regression / integrity observations

- Prompt native input values and deltas were intact.
- No conservation violation or invented measured value was observed.
- No raw prompt, tool argument, tool result, credential or secret value was copied into this report.
- No source, config, dependency, SDK or engine change was made for this verification.

## 8. Remaining limitations

- Code Mode exposure of Context7 cannot be treated as a native MCP allocation source under the current attribution contract; a TUI-exposed non-Code-Mode Context7 tool would be required to exercise MCP attribution truthfully.
- The actual intern system was not available; this run does not confirm or refute its specific identity mismatch.
- Snapshots appear only at cleanup; live in-progress `/ta-stats` remains limited by design.
- Interactive TUI visual rendering of this workload was not observed by the agent.

## 9. Required follow-up (not performed)

To satisfy the pass criteria, a future authorized run must invoke Context7 through a non-Code-Mode tool path in an interactive OpenCode session and confirm that the resulting MCP tool call is allocation-eligible, appears under `MCP:` in `/ta-stats`, and does not disturb prompt input/delta behaviour. No such change or retry was performed here.

Stop after verification.
