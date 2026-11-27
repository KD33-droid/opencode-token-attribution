# Native MCP tool dispatch — root cause and remediation report

**Verdict:** **ROOT CAUSE IDENTIFIED — EXTERNAL REMEDIATION REQUIRED**

A genuine native Semgrep MCP invocation succeeded in a **fresh session created after the config change**. The originally affected session still cannot resolve native MCP tools; its callable tool list was captured before the change and is not refreshed mid-session. No safe in-session code, config or permission fix exists; a normal OpenCode restart / fresh session is the required remediation.

## 1. Executive summary

- OpenCode `v2.4.2`; SDK pin `@opencode/plugin@2.4.1`.
- The active global config `/home/kd/.config/opencode/opencode.jsonc` has `codemode: false` on exactly the seven authorized MCP servers.
- All seven servers remain connected.
- OpenCode's own MCP registration path correctly registers native tools when `codemode: false`.
- The failure is at the **agent/harness callable tool-list boundary**: the affected session's tool list was fixed at session creation, before the config change; injected server instructions are advisory text and are gated on either Code Mode or native definitions, so they do not prove callability.
- A fresh subagent session created after the change exposed the seven servers' native tools and successfully invoked `semgrep_get_supported_languages` directly.
- No correlator, config, dependency, credential or permission change was made in this task.

## 2. OpenCode/runtime version

- `opencode v2.4.2`
- `@opencode/plugin@2.4.1`
- Active config documents confirmed via runtime API: global config, config dir, `.opencode` dir.
- Config SHA-256 during this investigation: `bdc7f696f87798aca13dd636731e021f2a1bc1dfec478e2a654fd91e0ecc1823` (unchanged).

## 3. Root cause

The earliest point where the tool becomes unavailable is **the model-facing callable tool list of the already-open session**, not MCP connectivity or OpenCode tool registration.

Contributing specifics:

1. **Static/fixed-at-creation harness registry** — the affected agent session captured its callable tools before `codemode: false` was applied. The config change hot-reloaded OpenCode's service registry and Code Mode catalog, but did not refresh that session's callable tool list. Direct calls failed with `No tool named … is currently available`, including for built-ins, indicating a harness dispatch/name-resolution boundary.
2. **Instructions are not registration** — `McpInstructions.load` injects server instructions when a tool appears in *either* the Code Mode catalog *or* native definitions. Therefore advertised `<mcp_instructions>` cannot be used as proof of native callability.
3. **Name-form mismatch in prior attempts** — OpenCode native MCP tool names are `<sanitized-server>_<sanitized-tool>` (e.g. `semgrep_get_supported_languages`). Code Mode paths use `<server>.<tool>`. Prior attempts used dotted or harness-prefixed forms, which were not valid native names.

## 4. Evidence for the root cause

### Layer-by-layer

| Layer | Finding | Evidence |
|---|---|---|
| 1. MCP connectivity | Seven servers connected; Semgrep connected | read-only `/api/mcp`; fresh-session checks |
| 2. `tools/list` | OpenCode fetches and tags MCP tools; no HTTP endpoint exposes tool names | binary @174824280, @179640666; no `/api/tool` |
| 3. OpenCode tool registration | `@opencode/McpTool` registers native tools with `codemode: false` | binary @179658562, @179656500–179659500 |
| 4. Name normalization | native `<server>_<tool>`; Code Mode `<server>.<tool>` | binary @178875824, @179549437 |
| 5. Permission filtering | Build agent allows `*`; no MCP deny; not the cause | sanitized `/api/agent`, Agent B |
| 6. Agent tool catalog | Session tool list materialized in `SessionContext.select`; instructions gated on either catalog | binary @179713060, @179662396 |
| 7. Provider request catalog | Not directly observable; harness list stale in affected session | Agent D; direct-call errors |
| 8. Invocation dispatch | Affected session: tool absent; fresh session: tool present and callable | direct failures vs fresh-session success |
| 9. Execution | Fresh session native Semgrep call succeeded | subagent verification |

### Fresh-session native invocation

- Tool name: `semgrep_get_supported_languages`
- Interface: direct native MCP tool call, not Code Mode, not shell, not proxy/wrapper.
- Result: succeeded; returned a flat list of supported language identifiers. No scan, file access or external write was performed.
- This proves OpenCode native MCP dispatch works after a fresh tool registry is created.

## 5. Failure boundary identified

**Agent/harness callable dispatch registry**, between OpenCode's native tool registration and the model's per-session tool list. The correlator is not involved.

## 6. Parallel investigation findings

- **Agent A — MCP registration:** exact connect → `tools/list` → `McpTool` native registration path confirmed; `codemode:false` maps to `options.codemode:false`; native names use underscore separator; `tools/list` not exposed over HTTP.
- **Agent B — permissions:** Build agent has `*/* allow`; only browser/skill denies; no MCP deny; `mcp.use` policy absent; permissions cannot explain tool absence.
- **Agent C — catalog timing:** native tools registered at service startup and corrected on first prompt via `flush`/100 ms debounced reload; instructions are gated on catalog OR definitions, so advertising is not proof; stale session snapshots persist until a new session context.
- **Agent D — harness boundary:** fresh session after config change contains all seven servers' native tools; affected session's registry was fixed at creation; Code Mode catalog dropped 123 → 18 tools but native callability required new session.

## 7. Remediation applied

**None in this task.** No safe in-session fix was available: the proven cause is the external harness/session tool-list lifecycle. The required remediation is:

1. Restart OpenCode normally, or create a fresh interactive session.
2. Use the exact native tool name `<server>_<tool>` (e.g. `semgrep_get_supported_languages`).
3. Do not use Code Mode or wrappers.

This is reversible and does not change permissions, credentials, config, dependencies or the correlator.

## 8. Files changed

- Added: `docs/native-mcp-tool-dispatch-root-cause-and-fix-report.md` only.
- No production, config, test, dependency, credential or correlator change.
- No commit, push, tag or publish.

## 9. Verification results

- Seven servers still configured with `codemode: false`; config hash unchanged.
- Seven servers still connected where previously reported connected.
- No additional MCP entries introduced; `context7` remains plugin-provided and excluded.
- No permission or credential change.
- Genuine native Semgrep invocation succeeded in a fresh session; affected session remains unverified/unfixed until restart.

## 10. Genuine native MCP invocation evidence

- Tool: `semgrep_get_supported_languages`
- Direct native interface: yes
- Code Mode: no
- Shell/proxy/wrapper: no
- Execution: succeeded
- Result: content-free list of language identifiers; no file or external mutation.

## 11. Regression results

No source or config change was made, so no regression suite was required. Scope checks confirmed no unauthorized modification.

## 12. Remaining limitations

- The originally affected session was not restarted; its native tool dispatch remains broken until a restart/fresh session.
- `context7` is plugin-provided, absent from `mcp.servers`, and remains Code-Mode-only.
- `gitlab-mcp` (`needs_auth`) and `logseq` (`failed`) remain unavailable.
- Whether a literal OpenCode process restart (versus any fresh session) is needed was not directly tested; fresh-session evidence is decisive for tool-list creation, not process persistence.
- No native tool-list HTTP API exists, so direct invocation is the only reliable proof.

## 13. Final verdict

**ROOT CAUSE IDENTIFIED — EXTERNAL REMEDIATION REQUIRED.**

The root cause is a stale harness/session callable tool registry, not OpenCode MCP registration, permissions or the correlator. Native MCP dispatch is verified working in a fresh session; restart the affected OpenCode session and use exact native tool names to proceed.

Stop here. No further work is authorized by this report.
