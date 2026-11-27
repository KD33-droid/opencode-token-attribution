# Native Context7 + local-tool attribution verification — stopped

**Verdict:** **NOT EXECUTED — interface limitation**. The pass criteria were not met, but no test workload was run and no failure of the correlator is claimed.

## 1. Environment summary

- OpenCode: `v2.4.2`; SDK pin `@opencode/plugin@2.4.1`.
- Live plugin catalog: `token-attribution-correlator` active with `server: true` and `tui: true`; `context7` active with `server: true`.
- Global config: correlator and Context7 plugin present; no credentials or secret values inspected or printed.
- Native command catalog: 6 commands, **no Context7 command entry**.
- No native tool-catalog API is exposed (`GET /api/tool` → 404).

## 2. Interface limitation

In this agent session, Context7 is available only through the **Code Mode** tool catalog (`tools.context7.resolve-library-id` and `tools.context7.query-docs`). It is not exposed as a direct native interactive tool to this session.

The task explicitly prohibits Code Mode and requires direct native MCP invocation by the interactive OpenCode session. Per the failure-handling rule, I stopped rather than fall back to Code Mode.

This is an interface limitation of the current execution environment, not evidence that Context7 is unavailable in the user's interactive TUI.

## 3. Workload results

| Test | Status | Reason |
|---|---|---|
| A — native Context7 MCP calls | **NOT EXECUTED** | Direct native Context7 tools are unavailable to this session; Code Mode is prohibited |
| B — native local tools | **NOT EXECUTED** | Test stopped under the failure-handling rule before the local workload began |
| C — three distinct user prompts | **NOT EXECUTED** | A single agent turn cannot create three distinct user prompts; prior-session prompts do not satisfy this workload requirement |

No Code Mode, subagent, wrapped execution, synthetic record or replayed event was used as a fallback.

## 4. Verification and evidence

- `/ta-stats` was not opened for this workload.
- No attribution records from this workload were produced or inspected.
- Cross-channel reconciliation was **not exercised** and is therefore **not validated** by this test. No `cross_channel_identity_reconciled` disclosure is claimed.
- No duplicate attribution, eligibility result or classification is claimed.
- No raw prompts, tool arguments, results, credentials or sensitive paths are reproduced.

## 5. Integrity / scope

- No code, config, dependency, SDK, credential or global OpenCode change.
- No commit, push, tag, publish or telemetry.
- Global config hash unchanged: `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`.

## 6. Minimum manual follow-up required

To perform this verification, the user must run it in the actual interactive OpenCode TUI where Context7 is exposed as a native tool:

1. Issue at least three distinct user prompts in one session.
2. Across those prompts, call Context7 native tools directly (resolve + query, twice) and use native local tools (create two isolated files under `/tmp`, read both, validate structure).
3. Open `/ta-stats` in that same session after the workload reaches a finalized snapshot.
4. Share only sanitized, content-free evidence: tool names/sources, allocation classification, prompt input/deltas, and whether reconciliation disclosure appears.

No such manual run or result is claimed here. Stop after this report.
