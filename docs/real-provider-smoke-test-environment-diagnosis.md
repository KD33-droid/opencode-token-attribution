# Real-provider smoke test — environment diagnosis

**Status:** read-only diagnosis. No source, global/project configuration, MCP server, credential, dependency, commit or workload was changed or executed.
**Question:** why the Token Attribution Correlator was reported unavailable in the preceding real-workload / real-provider smoke-test session.
**Conclusion (short):** the correlator is installed, registered, resolvable and loaded. Its only user-facing command, `/ta-stats`, is a **native TUI keymap command**, not an agent tool, MCP tool, or server command. The preceding session was a non-interactive harness/agent session with no interactive TUI and no slash-command dispatch in its tool catalog, so there was no surface through which the correlator could be invoked or observed. This is an interface mismatch, not a broken installation.

---

## 1. Environment identification

| Item | Observation | How established |
|---|---|---|
| OpenCode version | `opencode v2.4.2` | `opencode --version` |
| Executable | `<opencode-binary>` — ELF 64-bit binary, ~275 MB. A 47-byte `opencode2` shim in the same directory simply `exec`s that binary. | `which -a`, `file`, `cat` |
| Current working directory | `/home` (the live server's `location.directory` is `<home>`) | `pwd`, `GET /api/plugin` |
| Config root | `<global-config-dir>` | `opencode debug paths` |
| Data / state / cache / log / tmp | `<opencode-data>`, `<opencode-state>`, `<opencode-cache>`, `<opencode-data>/log`, `/tmp/opencode` | `opencode debug paths` |
| Host / OS / user | Linux host `[redacted]`, Debian 13 kernel `[redacted]`, user `[redacted]` | `uname -a`, `whoami` |
| Isolation | Local host session. No `/.dockerenv`, no `/run/.containerenv`, no remote-machine configuration in effect. `PATH` includes `<opencode-home>/bin`. | filesystem and env checks |
| Session mode | Harness-driven, non-interactive agent session. Marker variables `OPENCODE=1`, `OPENCODE_TERMINAL=1`, `AI_AGENT=opencode`, `OPENCODE_SESSION_ID=…` are present; none is a configuration override. Session ID value is intentionally not reproduced. | `env` |

A separate directory `<opencode-home>` exists (with `bin/`, `node_modules/`, `package.json`), but it contains **no** `opencode.json`/`opencode.jsonc`. OpenCode 2.4.2 resolves its configuration root to `<global-config-dir>`, so the `.opencode` directory is not the active config root.

---

## 2. Configuration resolution

- `opencode debug config` reports exactly **one** loaded configuration document: `<global-config>`, plus the config directory itself. No other config document is in the resolution chain.
- No project-level `opencode.json`/`opencode.jsonc` exists in `/home` or in the correlator checkout. The checkout contains `opencode.attribution.jsonc` and `opencode.dev.jsonc`, which are non-standard names used by project scripts/isolated smoke runs and are **not** auto-loaded by the runtime.
- Override variables `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `OPENCODE_SERVER`, `OPENCODE_PERMISSION` are all unset. Default path resolution applies.
- The correlator is registered under the top-level **`plugins`** array (plural), together with `opencode-usage-quota-tracker` and `@upstash/context7-opencode`:

  ```jsonc
  "plugins": [
    "opencode-usage-quota-tracker",
    "@upstash/context7-opencode",
    "<project>/plugins/token-attribution-correlator"
  ]
  ```

  Only this registration entry is reproduced; no unrelated configuration or credential value is shown. MCP servers remain configured under `mcp.servers` (nine entries); header/authorization values were observed only as OpenCode's own `***` redaction and are not reproduced here.
- `SHA-256(<global-config>)` = `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933`. This is byte-identical to the value recorded in `docs/actual-opencode-integration-report.md`, `docs/opencode-2.4.2-compatibility-verification.md` and `docs/m7-1-real-workload-validation-report.md`. The global configuration was **not** altered after the verified integration and is not the cause.

---

## 3. Plugin installation and loading status

| Check | Result |
|---|---|
| Expected directory | `<project>/plugins/token-attribution-correlator` — **exists** |
| Files present | `index.ts` (24,871 bytes, server plugin) and `tui/index.ts` (3,681 bytes, TUI entrypoint). The shared module imported by the TUI entrypoint, `src/report/stats-command.ts` (5,556 bytes), also exists. |
| Registration entry | Exact absolute path from the verified integration report; no relative-path ambiguity. |
| Resolvability | `opencode plugin list` resolves it as `token-attribution-correlator`, source `local`, version `local`. No install or repair was needed. |
| Live runtime state | `GET /api/plugin` reports this plugin with `source.type: "local"`, `features: {server: true, tui: true}`, `state.status: "active"`. |
| Load history | Server log contains 48 `loading plugin` events for this absolute path (server role), including clusters on 2026-11-26 and at 2026-11-27 04:39, 05:16 and 05:40 UTC, with no post-edit load failure. |
| Historical transient | Three `WARN failed to load plugin` lines at 2026-11-26T11:44:33Z cited `ReferenceError: registerStatsCommand is not defined` during the Milestone 6 removal of the server-side command. No such failure appears after that edit completed; it is not evidence about the preceding session. |

**Finding:** the plugin was installed, registered, resolvable and loaded server-side. Nothing in the installation or configuration explains the reported unavailability.

---

## 4. TUI command availability

- The native TUI entrypoint exists. It defines one command with id `ta-stats.summary`, slash name `ta-stats`, title `Token Attribution`, registered through `ctx.ui.slot({ append: "app" })` → `ctx.keymap.layer({ mode: "global", commands: [...] })`, and rendered with `ctx.ui.dialog.alert(...)`. It reuses the pure `buildStatsText` selector/formatter and performs no write, no model turn and no network access.
- The plugin declares `tui: true` and is `active` in `GET /api/plugin`, so the TUI capability is exposed by the loaded plugin in this runtime.
- The live **server** command catalog (`GET /api/command`) contains six commands (`init`, `review`, two `semgrep:*`, `goal`, `automation`) and **no** `ta-stats`. This is by design: `docs/milestone-6-stats-tui-fix-report.md` records that the server-side `ta-stats` command was deliberately removed because the TUI rendered synthetic messages only as a short notice; the TUI entrypoint became the sole owner of `/ta-stats`.
- `docs/quickstart.md` states that `/ta-stats` is a native TUI command and that **a TUI restart is needed after first installing the plugin** because the TUI entrypoint is loaded at TUI startup.
- This session has no interactive TUI client attached and exposes no slash-command invocation tool (nor does the MCP tool catalog). Per the task boundary, `/ta-stats` was **not executed**; only its registration surface was inspected. On-screen autocomplete/dialog rendering could not be verified here.

**Finding:** `/ta-stats` exists as a TUI command, but there is no headless path to it. It is absent from the server command catalog and from the agent's tool catalog.

---

## 5. Comparison with the previously verified setup

| Check | Previously verified | Observed now | Match |
|---|---|---|---|
| OpenCode version | 2.4.2 | 2.4.2 | Yes |
| Global config integration | `~/.config/opencode/opencode.jsonc`, `plugins` key, hash `6ce8b0…e933` | Same file, same key, identical hash | Yes |
| Plugin path | absolute path under `opencode-token-attribution/plugins/token-attribution-correlator` | Same path, files present, resolvable, `active` | Yes |
| TUI plugin entrypoint | `tui/index.ts`, `/ta-stats` via `KeymapCommand` | Same file and contract present; `features.tui: true` | Yes (file/declaration) |
| Headless command | server `ta-stats` used in earlier isolated validation | intentionally removed; absent from `/api/command` | Changed by design |
| Verified invocation path | isolated credential-free PTY/TUI, `/ta-stats` submitted in an interactive TUI (docs/opencode-2.4.2-compatibility-verification.md) | non-interactive harness/agent session, no TUI | Different |
| Plugin load | successful with `{server, tui}` features | successful with `{server, tui}` features, status `active` | Yes |

Evidence for the verified baseline is in `docs/actual-opencode-integration-report.md`, `docs/opencode-2.4.2-compatibility-verification.md` and `docs/m7-1-real-workload-validation-report.md`.

---

## 6. Root cause

**Primary cause — interface mismatch, not a broken installation.** The correlator is correctly installed, configured and loaded, but it has no callable surface in a non-interactive agent/harness session. Its sole user-facing command, `/ta-stats`, is a native TUI keymap command. It is not an agent tool, not an MCP tool, and no longer a server command. The preceding real-workload session ran without an interactive TUI and without a slash-command dispatch mechanism in its tool catalog, so the correlator was neither visible as a "tool" nor invocable as `/ta-stats`. That is why a preflight/invocation check reported it as unavailable. This does **not** establish that the correlator failed to collect, correlate or finalize attribution data during that session.

**Contributing factor.** Milestone 6 intentionally removed the server-side `ta-stats` command (confirmed by the live command catalog), eliminating the only headless command path. The replacement TUI entrypoint requires an interactive TUI client and, per `docs/quickstart.md` and `docs/milestone-6-stats-tui-fix-report.md`, a TUI restart after installation/code change.

**Explicitly not the cause.** Config hash matches the verified baseline; no config override is active; the plugin path and both entrypoint files exist; the plugin resolves and loads with no post-fix failure; MCP configuration is intact. The 2026-11-26 `registerStatsCommand` warning is a resolved historical transient, not a current failure.

---

## 7. Uncertainty

- The exact start time and TUI attachment state of the preceding session cannot be proven from content-free evidence alone. Load timing is inferred from server-log timestamps and smoke-file mtimes; raw session prompts and results were neither read nor reproduced.
- `features: {server: true, tui: true}` and `state.status: "active"` are plugin declaration/loading states. They do not prove that an interactive TUI actually rendered or registered the slash command in that particular session.
- On-screen autocomplete and dialog rendering could not be verified from this headless session. The isolated PTY/TUI verification in `docs/opencode-2.4.2-compatibility-verification.md` remains the best available rendering evidence.
- Whether the preceding session produced a finalized snapshot was not inspected; the smoke JSONL sink was treated as out of scope for this diagnosis.
- The project checkout is an untracked working tree with no commits, so Git cannot provide an independent change timeline for the config or plugin files.
- There may be additional, unrecorded reasons the previous session's operator described the correlator as "unavailable" (for example, expecting a tool entry in the harness catalog). Only the environment evidence above was used.

---

## 8. Recommended minimal corrective action (not executed)

1. For the required real-provider end-to-end check, run the session in an **interactive OpenCode TUI that has been restarted after the Milestone 6 change**, then type `/ta-stats` there. This uses the existing plugin and config unchanged.
2. If a headless/agent session must be used instead, verify the snapshot through the existing pure formatter/report path (`npm run report` or the read-only snapshot reader) against the attribution JSONL, and explicitly record that `/ta-stats` is TUI-only rather than expecting it in the agent tool catalog.
3. Do **not** re-add a server-side `ta-stats` command, change the global config, reinstall the plugin or alter MCP servers — the verified config hash and the command removal are deliberate.

---

## 9. Integrity

Read-only investigation. The only file written is this report. No source code, global or project configuration, MCP server, credential, dependency, network or commit state was modified, and the previous workload was not rerun. No secret, token, API key, raw prompt, tool argument or raw tool result is reproduced.
