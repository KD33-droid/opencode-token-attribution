# Native MCP exposure — seven configured servers

**Status:** authorized configuration change applied and validated. No source, correlator, dependency, credential, plugin or other global configuration change. No commit, push, publish or install.

## 1. Backup and configuration

- Active configuration: `/home/kd/.config/opencode/opencode.jsonc`
- Confirmed active via `opencode debug paths` and the runtime config-document API.
- Backup used: `/tmp/opencode/global-config-backup/opencode.jsonc.pre-native-mcp`
- Backup verified before change; SHA-256: `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`
- No secret or credential value was displayed, copied or logged.

## 2. Authorized change

Exactly seven existing MCP server entries were modified:

- `crawl4ai`
- `firecrawl`
- `ghidra`
- `glab-orbit`
- `google-search`
- `playwright`
- `semgrep`

For each, the single added field was:

```jsonc
"codemode": false
```

Server names, commands, URLs, headers, environment variables, authentication and all other server-specific options were preserved byte-for-byte except for the inserted line.

`context7` was **not modified**: it is not an `mcp.servers` entry and is provided by the active Context7 plugin.

## 3. Validation results

- Configuration syntax: valid JSONC parse.
- Raw diff against backup: **7 changed lines**, all additions of `"codemode": false`.
- Semantic comparison after removing the seven authorized fields: **identical** to the backup.
- All seven authorized entries contain `codemode: false`.
- `gitlab-mcp` and `logseq`: unchanged, no `codemode` added.
- `context7`: not present in `mcp.servers`, not modified.
- Top-level config keys unchanged; plugin count unchanged at 3.
- `opencode debug config --standalone`: exit 0.
- Post-change SHA-256: `bdc7f696f87798aca13dd636731e021f2a1bc1dfec478e2a654fd91e0ecc1823`.

## 4. Restart status

The configuration change is complete. A normal OpenCode restart is recommended to guarantee persistence across processes. No process was killed, no session was force-closed, and no unsafe restart was attempted.

In this session, the harness tool catalog changed immediately after the edit: the seven Code Mode namespaces (`crawl4ai`, `firecrawl`, `ghidra`, `glab-orbit`, `google-search`, `playwright`, `semgrep`) disappeared, and native MCP server instructions for four of them were injected. This indicates the running environment reloaded the exposure setting without a manual restart.

## 5. Post-change verification

Verified:

- All seven servers report `connected` via the read-only MCP status API.
- The Code Mode catalog no longer exposes the seven namespaces (catalog reduced from 123 to 18 tools).
- Native MCP server instructions were injected into the session context for the changed servers.
- No credentials or sensitive config values were exposed during verification.

Not completed:

- Direct native invocation of a safe read-only tool was attempted but the agent harness could not resolve the native MCP tool names (tool-resolution errors). Therefore **native tool invocation is not verified by this run**.
- A full post-restart verification was not performed because no restart was performed here.

## 6. Manual verification steps

After the user restarts OpenCode:

1. Confirm each of the seven servers is `connected` via `/api/mcp` or the TUI MCP status view.
2. In a normal interactive prompt, invoke one safe read-only native tool per server, e.g.:
   - `crawl4ai.balance`
   - `firecrawl_search` with a harmless documentation query (only if cost/usage is acceptable)
   - `ghidra.list_instances`
   - `glab-orbit.get_graph_schema`
   - `google-search.search` with a harmless query (only if cost/usage is acceptable)
   - `playwright.browser_snapshot` (only if a browser session is already open)
   - `semgrep.get_supported_languages`
3. Confirm results arrive as direct native tool calls, not through Code Mode.
4. Share only sanitized, content-free evidence.

## 7. Limitations

- Native invocation remains unverified in this agent session due to tool-name resolution limitations.
- `firecrawl`, `google-search` and `playwright` had no obviously cost-free, side-effect-free native tool suitable for invocation here; their native availability is inferred from catalog changes, not direct invocation.
- `context7` remains plugin-provided and outside this change.
- No correlator source, engine, schema, dependency, credential or other global setting was modified.

Stop here.
