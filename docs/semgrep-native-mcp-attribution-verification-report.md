# Native Semgrep MCP attribution verification — stopped

**Verdict:** **NOT EXECUTED — native MCP tool interface unavailable in this session.** No Semgrep MCP tool invocation was performed, no substitute MCP was used, and no correlator failure is claimed.

## 1. Environment summary

- OpenCode: `v2.4.2`; SDK pin `@opencode/plugin@2.4.1`.
- Correlator: active with `server: true` and `tui: true`.
- Global MCP server list includes `semgrep`.
- MCP status API: `semgrep` reports `connected`.
- Native command catalog contains two Semgrep prompt commands: `semgrep:setup_semgrep_mcp` and `semgrep:write_custom_semgrep_rule`.
- Those entries are MCP **prompt templates**, not direct MCP tool invocations.

## 2. Interface limitation

The tools available to this session do not include native Semgrep MCP tools. Semgrep tools are present only in the Code Mode tool catalog, which this task explicitly forbids. The normal native interactive tool pathway for this session therefore cannot invoke Semgrep MCP tools.

Per the task's failure-handling rule, I stopped the test rather than fall back to Code Mode or substitute another MCP server.

## 3. Test results

| Test | Status | Reason |
|---|---|---|
| A — genuine Semgrep MCP invocations | **NOT EXECUTED** | No native Semgrep MCP tools exposed; Code Mode prohibited |
| B — native local tools on sample app | **NOT EXECUTED** | Test stopped before workload creation; only read-only environment checks were performed |
| C — three distinct prompts | **NOT EXECUTED** | Workload stopped; no workload prompts issued |
| D — `/ta-stats` and reconciliation | **NOT EXECUTED** | No workload evidence produced to inspect |

## 4. Counts and observations

- Genuine MCP invocations: **0**
- Substitute MCP used: none
- Native local workload files created: none
- Prompts observed for this workload: none
- `/ta-stats`: not opened
- Cross-channel reconciliation: not exercised, not validated
- No fabricated tool records, MCP results, prompts or attribution data

## 5. Integrity and scope

- No code, correlator, config, global config, credential, dependency or SDK change.
- No install, commit, push, tag, publish or telemetry.
- No raw prompts, tool arguments, tool results, sensitive paths or credentials reproduced.
- Global config hash unchanged: `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`.

## 6. Required manual follow-up

Run this test in an interactive OpenCode TUI where Semgrep MCP tools are exposed natively (not via Code Mode). Confirm at least two genuine Semgrep MCP tool calls, create the isolated sample with local tools, issue three prompts, then open `/ta-stats` and inspect only sanitized, content-free evidence.

Stop here.
