# OpenCode 2.4.2 compatibility verification — Token Attribution Correlator

**Status:** verification only. No production source, global config, dependency or SDK change; no fix attempted; no commit.
**Verdict:** **VERIFIED COMPATIBLE WITH LIMITATIONS**.

## 1. Runtime and SDK versions

| Item | Value |
|---|---|
| Active OpenCode CLI | `opencode v2.4.2` |
| Pinned authoring SDK | `@opencode/plugin@2.4.1` (`node_modules/@opencode/plugin/package.json`) |
| Other deps | `@types/node@24.19.2`, `typescript@5.9.3` |
| Global config hash | `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933` (unchanged) |

The runtime is one patch ahead of the pinned SDK. No helper, declaration or API used by the plugin was found changed in a way that breaks the plugin; the 2.4.2 binary still exposes the local plugin `tui` resolver, `features.tui`, `KeymapCommand.slash`, `ui.slot`/`keymap.layer` and `ui.dialog.alert` behavior used by the implementation. Patch skew is a maintenance consideration, not an observed compatibility failure.

## 2. Verification environment

- Isolated `<smoke-dir>*` with a fresh `HOME`, project copy (including `tui/index.ts`), isolated config, symlinked `node_modules`, and a credential-free local OpenAI-compatible fixture (`apiKey:"fake"`, `127.0.0.1:8765`).
- `opencode debug paths` confirmed all state under the temp HOME.
- No MCP servers, real credentials or authenticated external services were used.
- Real interactive TUI driven through a Python pseudo-terminal with `opencode --standalone --session <id>`; separate captures of autocomplete, dialog and post-input phases.
- Temporary environment removed after verification; global config untouched.

## 3. Scope results

### 3.1 Plugin loading — PASS

- `GET /api/plugin` after session setup reported the correlator with `features: {server: true, tui: true}` and `state.status: "active"`. The TUI entrypoint is therefore loaded by 2.4.2.
- Log scan: `loading plugin` present; `failed to load plugin`, `incompatible`, `deprecated`, `plugin error`, `WARN`, `ERROR` all zero.
- `opencode debug config --standalone` decoded the isolated config successfully.

### 3.2 Slash command registration — PASS

- Real TUI autocomplete phase contained exactly one suggestion line:
  `/ta-stats  Show the latest token-attribution snapshot in a dialog`.
- `POST`/`GET /api/command` on the isolated server contained zero `ta-stats` entries and zero plugin `stats` entries, confirming the duplicate server command remains removed.
- No source registers `stats`; built-in `/stats` is untouched by this plugin. Literal built-in `/stats` TUI rendering was not re-opened in this probe.

### 3.3 Command execution / dialog — PASS except Escape (limitation)

- Submitting `/ta-stats` in the isolated 2.4.2 TUI opened a visible native dialog titled `Token Attribution — Latest Completed Snapshot`, with a multi-line body.
- The dialog showed the `esc` hint. Repeated ESC keystrokes produced no observable repaint or dismissal in the pseudo-terminal capture, so **"Escape closes the dialog" is NOT VERIFIED** in this environment. No failure was proven; the dialog opened correctly and no UI crash occurred. This requires an interactive user check.

### 3.4 Statistics output — PASS

A deterministic snapshot (target `2.4.2`, current session) was supplied through the documented `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG` override. The 2.4.2 TUI dialog visibly rendered:

- `schema v2 · target 2.4.2 · status INCOMPLETE`
- `Why: allocation_incomplete (ses_...) — allocation is incomplete for at least one step`
- `Why: correlation_degraded (ses_...) — correlation degradation was observed`
- `CURRENT ses_...`
- `output 340 (measured) · tool allocation 210 (estimated) · unallocated 130`
- `unavailable 1 step (conflict), 1 tool call(s) (no estimate)`
- `conservation 0/1 steps exact (allocated + unallocated = output)` and `warning: 1 of 1 steps did not conserve output`
- `MCP (estimated, derived, run-wide, not a token addend)` with `srv_alpha`
- limitations text

Measured, estimated, unavailable and unallocated categories stayed distinct; MCP was explicitly estimated/derived/non-additive; incomplete-accounting reasons appeared before figures. A missing-data run (no active session / no snapshot) produced a readable one-line dialog and did not crash the UI.

### 3.5 No unintended model turn / synthetic message — PASS

- Clean single-session run: after one harmless `hello` prompt and one `/ta-stats` invocation, persisted messages were one user message plus the fixture's tool-call assistant message, final assistant text and `idle` — a single model turn, with no additional turn attributable to `/ta-stats`.
- Inbox count 0; synthetic-message count 0; no session mutation from the command.
- Server command catalog still had no `ta-stats`, so no server-side synthetic route exists.

### 3.6 Regression checks — PASS

- `npm run typecheck`: exit 0.
- `npm test`: **635/635 PASS, 0 fail**.
- Credential-free runtime scripts: **11/11 exit 0** (`validate-correlator-runtime.sh`, `validate-native-tool-hook.sh`, `validate-phase3d-gate1.sh`, `validate-phase3d.sh`, `validate-phase3e-codemode.sh`, `validate-phase3e-mcp.sh`, `validate-phase3e-multi.sh`, `validate-phase3e.sh`, `validate-phase3e-subagent.sh`, `validate-usage-ledger.sh`, `validate-usage-probe.sh`).
- No 2.4.2-specific error or deprecation warning in logs.

## 4. Failures and limitations

1. **Escape dismissal not verified.** Repeated ESC bytes in the pty capture produced no observable dialog dismissal; no crash or error was seen. This is a verification gap, not a proven 2.4.2 regression.
2. **Plugin config options not observed in the TUI plugin.** An isolated config entry with `options.attributionLog` decoded correctly, but the TUI plugin did not appear to receive it in 2.4.2; the documented `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG` override worked and was used successfully. No code change was made.
3. **SDK patch skew.** Runtime 2.4.2 vs pinned SDK 2.4.1 remains; no incompatible warning was observed, but the pinned declarations were authored against 2.4.1.
4. Snapshots are still emitted only at cleanup; `/ta-stats` cannot show live in-progress usage.
5. The user's already-running TUI was not restarted; visual verification was performed in a fresh isolated TUI, not the user's session.
6. Privacy scan of captured TUI output found no prompts, tool arguments/results, credentials, key headers or file paths. A scan of a raw API response matched `eyJ…` only in a base64 pagination cursor, not a credential.

No check unambiguously failed because of 2.4.2. No remediation was attempted, as required.

## 5. Minimal remediation if follow-up is authorized (not performed)

- Ask the user to press Escape in their interactive TUI after opening `/ta-stats`; if it does not dismiss, investigate the 2.4.2 dialog keybinding with a dedicated interactive probe.
- If config-plugin options must control the attribution log path in the TUI, probe whether 2.4.2 forwards `ctx.options` to TUI plugins; otherwise keep the env override as the supported mechanism.
- Optionally pin `@opencode/plugin` to 2.4.2 after explicit authorization and rerun the suite.

## 6. Compatibility verdict

**VERIFIED COMPATIBLE WITH LIMITATIONS.**

The correlator loads with both server and TUI features under OpenCode 2.4.2; `/ta-stats` appears exactly once in autocomplete, opens the native dialog with correct, honestly labelled multi-line statistics, creates no synthetic message or extra model turn, and all automated regression checks pass. Escape dismissal and TUI-plugin config-option delivery were not verified in this environment, and the SDK remains pinned one patch behind the runtime.
