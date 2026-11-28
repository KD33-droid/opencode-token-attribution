# Installation and first run

This is a local, unpublished plugin. There is no npm release and no public
installer. The installer below copies the repository to a stable directory,
installs its pinned dependencies and registers an **absolute local path** in
the OpenCode global configuration.

## Prerequisites

- OpenCode CLI **2.4.1 or 2.4.2** (2.4.2 is the verification target). The V2
  plugin API is required; V1 is not supported.
- Node.js **>= 22.19.0** and npm (required by the pinned dependency tree).
- **Verified host:** Linux. The Node-based installer, uninstaller, doctor,
  smoke and fresh-tree verification use portable APIs but have **not** been
  executed on macOS or Windows. The `test/validate-*.sh` runtime suite and its
  fixtures are Linux-only (bash, GNU `timeout`, absolute fixture paths).
  See [docs/m11-cross-platform-report.md](m11-cross-platform-report.md).
- A local clone of this repository. No credentials or network model access are
  required for installation or the smoke test.

## Install

From the repository root:

```sh
npm run install:plugin
```

The installer:

1. Verifies Node >= 22.19.0, npm and OpenCode 2.x.
2. Copies the source to `$XDG_DATA_HOME/opencode-token-attribution` (default
   `~/.local/share/opencode-token-attribution`).
3. Runs `npm ci` in that directory (plain `npm ci` includes devDependencies;
   `@opencode/plugin` is listed there but is required at plugin runtime). The
   installer reads and backs up the full global config; it does not parse,
   expose or transmit credentials found there.
4. Finds the global config via `opencode debug paths` and adds one absolute
   plugin registration to `plugins`.
5. Writes a timestamped backup before changing the config.
6. Is idempotent: a second run leaves the config unchanged.

Useful overrides for testing (never needed for normal use):

```sh
node scripts/install.mjs --install-dir /tmp/example/install --config /tmp/example/opencode.jsonc
node scripts/install.mjs --skip-deps          # source-only copy
```

**Restart OpenCode after installation.** The server plugin loads at server
start and the TUI part (`/ta-stats`) loads at TUI start; an already-running TUI
will not see either.

## Verify

```sh
npm run doctor
npm run smoke          # credential-free, fixture-based
npm run verify:fresh   # source-only clean-copy check (8 gates, Linux)
npm test
```

`doctor` exits 0 when all structural checks pass, 1 on a failed check and 2 on
usage errors. It reports metadata only: versions, paths, registration counts,
entrypoint presence, log sizes and record-kind counts. It never prints prompts,
tool arguments, results, credentials or raw session/call IDs.

The global config is read by the doctor and written by the installer/uninstaller. During development,
test with `--config` pointing at an isolated file, or with an isolated `HOME`
and `OPENCODE_CONFIG` as shown in `docs/quickstart.md`.

## First run

1. Start OpenCode from a directory where you want `.smoke/` logs written.
2. Use at least one prompt that causes a tool call.
3. In the TUI, open the command palette (`Ctrl+P`) and search for
   `Token Attribution`, or type `/ta-stats` in the prompt input.
4. The dialog shows one line per prompt with native input and deltas, plus
   `Tools:` and `MCP:` estimates marked `~`. Empty categories show `None`.
5. Finalized snapshots appear at cleanup. Read the full report with:
   ```sh
   npm run report -- "${OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG:-.smoke/attribution.jsonl}"
   ```

`/ta-stats` is a **TUI** command. It is not available in `opencode run`, API or
agent sessions. If the command is missing, restart the TUI and run `doctor`.

## How live statistics work

While a session is active, `/ta-stats` selects the attribution/ledger pair that
contains that session's records (explicit env overrides, then cwd, home and
plugin-relative candidates). It builds a schema v2 view from live step records
and per-call tool/MCP records. A finalized snapshot is used only as a fallback
when no live steps exist for the session, so a stale snapshot is never silently
presented as current-session data.

Native input/output/reasoning/cache values come from OpenCode usage events.
Tool and MCP `~` figures are independent structural estimates; they are never
added to native totals and are never presented as measured or billed usage.

## Uninstall

```sh
npm run uninstall:plugin
```

This removes only registrations pointing at the installed plugin directory,
backs up the config first, and deletes the install directory only when it has
the installer marker. Unrelated plugins, settings and files are preserved.
Restart OpenCode afterwards. Use `--keep-files` to leave the copied source in
place, or `--config` / `--install-dir` for isolated testing.

## Known limitations

- Node >= 22.19.0 is required; Linux is verified, macOS/Windows are untested
  and the bash runtime suite and fixture smoke test are Linux-only.
- OpenCode 2.4.2 does not propagate plugin `options` to the TUI plugin; the
  environment overrides for log paths do work.
- The CLI report renders supplementary footprint fields in a labelled section;
  they are estimates and are never added to native totals.
- Estimates are byte heuristics, not model tokenizers.
- No telemetry, credentials or external model calls are used by installation,
  diagnostics or the smoke test.
