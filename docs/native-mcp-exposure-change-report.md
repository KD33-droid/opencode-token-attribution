# Native MCP exposure configuration change — stopped

**Status:** **STOPPED before modification**. A pre-change validation stop condition was reached: `context7` has no `mcp.servers` entry in the active global configuration. No configuration was changed.

## 1. Backup

- Active configuration: `/home/kd/.config/opencode/opencode.jsonc`
- Confirmed active via `opencode debug paths` and the runtime config-document API.
- Backup created: `/tmp/opencode/global-config-backup/opencode.jsonc.pre-native-mcp`
- Backup SHA-256: `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`
- No secret values were printed, copied or logged.

## 2. Pre-change validation

- Config format: JSONC; parse succeeded.
- Documented field support: `@opencode/schema/dist/mcp.d.ts` declares optional `codemode` on both local and remote MCP server configs; official docs state `"codemode": false` exposes tools directly instead of through Code Mode.
- Content-free baseline SHA-256: `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`

| Authorized server | Config entry | `codemode` before |
|---|---|---|
| context7 | **MISSING** | n/a |
| crawl4ai | present | absent |
| firecrawl | present | absent |
| ghidra | present | absent |
| glab-orbit | present | absent |
| google-search | present | absent |
| playwright | present | absent |
| semgrep | present | absent |

The global `mcp.servers` names were: `crawl4ai`, `firecrawl`, `ghidra`, `gitlab-mcp`, `glab-orbit`, `google-search`, `logseq`, `playwright`, `semgrep`.

## 3. Stop condition

The task explicitly requires stopping if any of the eight entries are missing or ambiguous. `context7` is not in `mcp.servers`; it is provided by the active `context7` plugin (`features: { server: true }`) and appears as a connected MCP through that plugin. Setting `codemode: false` on a config entry is therefore not possible for `context7` without adding a new MCP server entry or changing the plugin/provider — both outside the narrowly scoped authorization.

No assumption was made about how to expose the plugin-provided server.

## 4. Change performed

**None.** The configuration file was not modified. Its SHA-256 remains `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`.

No unrelated settings, agent permissions, credentials, SDK, dependencies, correlator source or other files were changed.

## 5. Validation and restart

- Validation of the authorized change: **not applicable** (change not performed).
- Unrelated configuration modified: **none**.
- Restart required: **not applicable**; no change was applied.
- Post-restart verification: **not performed**.
- No unsafe restart or process termination was attempted.

## 6. Limitations and required clarification

- Seven authorized servers could be changed by adding `"codemode": false` to their existing `mcp.servers` entries.
- `context7` requires a separate decision: either explicit authorization to add a real MCP server entry for it, or confirmation that the plugin-provided server is out of scope for this change.
- Until that is resolved, native tool exposure for all eight servers is not enabled, and native MCP workload testing cannot proceed for `context7`.

## 7. Scope confirmation

Backup created; no commit, push, publish, install, credential change or correlator modification. No secret or credential value appears in this report.

Stop here pending clarification about `context7`.
