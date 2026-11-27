# Actual OpenCode integration report — token-attribution correlator / `/ta-stats`

**Status:** integration applied and validated at config and headless-runtime level. Interactive TUI visual verification is **pending user interaction** and is not claimed here.
**Scope:** integration of the existing correlator into the user's real OpenCode environment only. No feature development, engine change, dependency, publishing, commit or other milestone.

## 1. Integration path

- Global config: `<global-config>`.
- Plugin entry: `<project>/plugins/token-attribution-correlator` (absolute path).
- The plugin loads directly from TypeScript source; no build artifact is required. `@opencode/plugin@2.4.1` resolves from the project's `node_modules`. OpenCode CLI is v2.4.1.
- Absolute path was chosen because v2.4.1 resolves `./` plugin specifiers relative to the config document's directory (`<global-config-dir>/`), which would point at a nonexistent `plugins/` directory for this project.

## 2. Configuration change

Before (plugin block only):

```jsonc
"plugins": [
  "opencode-usage-quota-tracker",
  "@upstash/context7-opencode"
],
```

After (plugin block only):

```jsonc
"plugins": [
  "opencode-usage-quota-tracker",
  "@upstash/context7-opencode",
  "<project>/plugins/token-attribution-correlator"
],
```

No other bytes changed. Top-level keys remain `$schema`, `plugins`, `mcp`.

## 3. Backup and hashes

- Backup: `<smoke-dir>/opencode.jsonc.pre-ta` (preserved for rollback; contains the original file byte-for-byte).
- Pre-integration SHA-256: `7403df735c4a05dba92e5042f3009d0fedebb0f0c1bd1880e63e9c554712e3d9`.
- Post-integration SHA-256: `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`.
- Pre-integration mtime: `2026-11-25 12:52:34 +0530`.

No secret values are recorded in this report or in validation logs. The config was parsed with a local JSON parser; `Authorization` values were never printed.

## 4. Preservation of existing configuration

Verified after the edit by both raw JSON parse and `opencode debug config --standalone` (exit 0):

- Plugins still present: `opencode-usage-quota-tracker`, `@upstash/context7-opencode`, plus the new correlator entry. No duplicates.
- MCP servers still present (9): `crawl4ai`, `firecrawl`, `ghidra`, `gitlab-mcp`, `glab-orbit`, `google-search`, `logseq`, `playwright`, `semgrep`.
- No global permission, model, provider or other setting changed. No unrelated config file was touched.
- No OpenAI-style keys, bearer tokens or authorization values were copied into any report or log.

## 5. Plugin-loading evidence (observed)

- `opencode debug config --standalone` with the real `HOME=<home>` decoded successfully and contained the new absolute plugin entry alongside both existing plugins and all nine MCP server names.
- The already-running OpenCode service hot-reloaded the config: `GET /api/command` returned `ta-stats` with description `Show the latest token-attribution snapshot (measured/estimated/unallocated)`. The server command catalog contained **no** `stats` entry from this plugin.
- The live OpenCode log contained 3 `loading plugin` signals and watcher events for the correlator path, with no `failed to load plugin` signal.
- No new server was started for validation, so no MCP server was additionally initialized and no credentials were sent anywhere.

## 6. `/ta-stats` runtime results (observed in the live environment)

A harmless temporary session was created through the live API, used only for this check, and deleted afterward (`DELETE /api/session/{id}` exit 0).

- Session ID used by dispatch was the exact created session ID (no fabricated ID).
- `POST /api/session/{id}/command` with `{"name":"ta-stats","text":""}` exited 0 with no error body.
- The session inbox gained exactly one `type:"synthetic"` item with `description:"token-attribution stats"`.
- Delivered text: `Token Attribution — no completed snapshot available yet. Snapshots are written when the plugin cleans up.`
- Message list before and after dispatch was byte-identical (51 bytes each): no assistant turn, no tool call, no model turn.
- `<home>/.smoke/attribution.jsonl` currently contains setup and tool markers but **no** `attribution_snapshot` line, which explains the no-snapshot message. This is the designed cleanup-time behavior, not a command failure.
- `stats` was not registered by this plugin; the built-in TUI `/stats` is untouched. The live server catalog showed 7 commands, including `ta-stats` and no plugin `stats`.
- Existing MCP functionality remained visible in the same live catalog (e.g. `semgrep:*` commands).

## 7. Visual output verification status

**NOT VERIFIED IN THE INTERACTIVE TUI.** This validation environment is headless/terminal-only and cannot observe on-screen rendering or autocomplete appearance. Headless API evidence confirms registration, handler dispatch, sessionID use, and one synthetic inbox delivery; it does not prove what the TUI displays.

The user must perform this check. Exact steps:

1. In the normal interactive OpenCode TUI, type `/` at the prompt. Confirm that `ta-stats — Show the latest token-attribution snapshot (measured/estimated/unallocated)` appears in the slash-command autocomplete list.
2. Type `/ta-stats` and press Enter in the current session.
3. Confirm one message appears containing either the no-snapshot notice above or a `Token Attribution — Latest Completed Snapshot` block with `measured`, `estimated`, `unallocated`/`unavailable` labels.
4. Confirm that no extra assistant reply or model turn is produced by the command.
5. Type `/stats` and confirm the built-in stats view still opens normally (it must not be replaced by this plugin).
6. Report what was observed. If a snapshot summary appears, confirm it contains no raw prompts, tool arguments, file paths or credentials.

Until those steps are performed, TUI autocomplete presence and literal visual output remain **unverified**. Do not treat the headless inbox delivery as proof of on-screen rendering.

## 8. Privacy findings

- No prompts, tool arguments, tool results, credentials, bearer tokens or authorization headers were sent to external services or copied into reports/logs.
- Validation used only local read-only API calls and a temporary session with no prompt text; the test session was deleted.
- The delivered synthetic text is generated locally from content-free IDs and enum-like values; the privacy scan found no credential/path/sentinel content.
- No telemetry, dependencies, global permission changes, commits or publications were added.

## 9. Remaining limitations

- TUI autocomplete entry and literal visual rendering are pending user verification (§7).
- No completed snapshot exists in the live environment yet; snapshots are written only at plugin cleanup, so a long-running TUI session may continue to show the no-snapshot notice until cleanup has occurred. This is by design and is documented in `docs/output-guide.md`.
- Metric formatting with real snapshot data was verified in the isolated credential-free Milestone 6 runtime (`docs/milestone-6-stats-report.md`), not in the live TUI.
- MCP rollups remain run-wide derived estimates, never an addend; measured input/reasoning/cache/cost remain unavailable in the snapshot.
- The plugin was not reloaded by restarting OpenCode; the live service hot-reloaded the config. Behavior on a fresh process start with the real config was not separately exercised because that would reinitialize existing MCP servers.

## 10. Stop condition

Integration is complete and safely validated at config and headless-runtime level. Await the user's interactive TUI check (§7) before claiming visual verification. No further milestone, release, packaging or feature work is authorized.
