# MCP native tool exposure audit

**Status:** discovery and audit complete. No configuration, code, dependency, credential or correlator change. **Stopped before native exposure** because the only supported mechanism requires modifying the global OpenCode config, which was not authorized.

## 1. Runtime and servers

- OpenCode `v2.4.2`; SDK pin `@opencode/plugin@2.4.1`.
- MCP status API (sanitized names/status only):

| Server | Status |
|---|---|
| context7 | connected |
| crawl4ai | connected |
| firecrawl | connected |
| ghidra | connected |
| gitlab-mcp | needs_auth |
| glab-orbit | connected |
| google-search | connected |
| logseq | failed |
| playwright | connected |
| semgrep | connected |

## 2. Tool inventory

Tools were enumerated from the Code Mode tool catalog only for discovery; no MCP tool was invoked.

| Server | Tools exposed in catalog | Native tool interface | Notes |
|---|---:|---|---|
| context7 | 2 | No | Code Mode only |
| crawl4ai | 29 | No | Code Mode only |
| firecrawl | 3 | No | Code Mode only |
| ghidra | 8 | No | Code Mode only |
| glab-orbit | 3 | No | Code Mode only |
| google-search | 4 | No | Code Mode only |
| playwright | 51 | No | Code Mode only |
| semgrep | 7 | No | Code Mode only |
| gitlab-mcp | unknown | No | `needs_auth`; tools not enumerated |
| logseq | unknown | No | server `failed`; tools unavailable |

Total connected-server tools in Code Mode catalog: **107**. None appear in this session's native tool list.

## 3. How tools are currently exposed

- OpenCode 2.4.2 defaults each MCP server's `codemode` option to `true` (official docs: "Set to `false` to expose tools directly instead of through Code Mode. Defaults to `true`").
- The global config's MCP server entries contain no `codemode` field, so all connected servers use the default Code Mode exposure.
- This session's native tool list contains built-in tools only; MCP tools are reachable exclusively via the Code Mode catalog.
- Agent permissions are not the blocker: the active `build` agent has `action: "*", resource: "*", effect: "allow"` plus specific allows/denies unrelated to MCP tools.

## 4. Native availability classification

| Category | Servers / tools |
|---|---|
| Available natively | None |
| Code Mode / intermediary only | context7 (2), crawl4ai (29), firecrawl (3), ghidra (8), glab-orbit (3), google-search (4), playwright (51), semgrep (7) |
| Configured but unavailable | gitlab-mcp (`needs_auth`), logseq (`failed`) |
| Disabled by permission | None observed |

## 5. Required change not performed

Per-server global config change required:

```jsonc
"mcp": {
  "servers": {
    "<server>": {
      "type": "...",
      // add:
      "codemode": false
    }
  }
}
```

This must be applied to `/home/kd/.config/opencode/opencode.jsonc` and followed by an OpenCode restart/reload. That is a global configuration modification and was not explicitly authorized for this task, so it was not made.

A project-local config override was not used because it would duplicate MCP integrations and would modify the correlator's own configuration, both prohibited.

## 6. Verification performed

- Confirmed server connection states through the read-only `/api/mcp` endpoint.
- Enumerated Code Mode catalog entries without invoking any MCP tool.
- Confirmed active agent permissions do not deny MCP tool use.
- Confirmed no `codemode` field exists in any global MCP server entry.
- Confirmed official OpenCode documentation states `codemode: false` is the supported native-exposure switch.
- No native MCP invocation was performed: no MCP tool is exposed natively to invoke.

A diagnostic config endpoint returned secret-bearing fields; reading was stopped immediately and no value is reproduced here.

## 7. Limitations / stop conditions reached

- **Global config modification required** — stop condition reached.
- **Native exposure cannot be verified** until config is changed and OpenCode restarted — stop condition reached.
- `gitlab-mcp` requires authentication changes; `logseq` is failed. Neither can be exposed without addressing those server states.
- No Code Mode substitute was used for native invocation.
- No correlator source, config, dependency or engine change was made.

## 8. Minimum manual action

Explicitly authorize adding `"codemode": false` to each connected MCP server entry in the global config (backup first), then restart OpenCode and verify native tools by direct invocation. Do not change credentials for `gitlab-mcp` or `logseq` unless separately authorized.

Stop here.
