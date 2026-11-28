# Quickstart

This guide gets a real correlator run producing attribution JSONL, then shows
how to verify it. Read [the output guide](output-guide.md) to interpret the
records.

## Observer vs correlator

| Plugin | Role | Output | Use it for |
|---|---|---|---|
| `token-attribution-correlator` (`plugins/token-attribution-correlator/index.ts`) | Canonical attribution engine. Correlates prompts/events/tools, ingests authoritative usage, allocates estimated tool shares, builds snapshots. | `.smoke/correlator.jsonl`, `.smoke/ledger.jsonl`, `.smoke/attribution.jsonl` | Attribution, snapshots, and the report reader. |
| `token-attribution` (`plugins/token-attribution/index.ts`) | Passive observer. Records safe metadata and read-only tool-hook events; no attribution, no allocation, no snapshots. | `.smoke/observer.jsonl` | Low-level runtime validation only. |

The observer is not an attribution source. Enabling only the observer will
never produce an `attribution_snapshot` or a reportable result. Both plugins
can coexist, but the report consumes only the correlator's attribution log.

## Prerequisites

- Node.js **>= 22.19.0** and npm (required by the pinned dependency tree and the `.ts` entrypoints; built-in type
  stripping). `npm run verify:fresh` provides a Linux source-only clean-copy
  install check (8 gates).
- OpenCode CLI **2.4.1 or 2.4.2** (2.4.2 is the verified target);
  `@opencode/plugin@2.4.1` is pinned through `npm install`. Do not use the V1
  `@opencode-ai/plugin` package.
- Run all commands from the project root. Log defaults are resolved relative to
  the process working directory.
- No credentials are needed for the credential-free local fixture. Free
  `opencode/*` models returned "Free usage limit reached" in this environment,
  so use any model available to you or the local fixture; do not treat a
  free-model failure as a plugin failure.

## Isolated setup

The user's global config (`~/.config/opencode/opencode.jsonc`) must never be
modified. Isolation is achieved with a fresh `HOME`, which redirects data,
state, cache, DB, log and repo paths. `OPENCODE_CONFIG` is used only to select
the config document; verified with OpenCode 2.4.1/2.4.2, it does not replace the
isolated `HOME` for state paths. Do not use unrelated `OPENCODE_CONFIG_*`
variables for isolation.

1. Use the checked-in `opencode.attribution.jsonc` at the project root. Keep it
   there: OpenCode 2.4.x resolves `./` plugin paths relative to the config
   file's own directory, not the process working directory. Copying this file
   into the isolated HOME makes `./plugins/...` point at the wrong directory
   and silently prevents plugin load.

   The template registers only the canonical correlator, has no credentials or
   MCP servers, and allows the fixture's `printf ... > .smoke/<marker>` shell
   command (plus `echo ...`). Replace the model with one available in your
   environment if the free model is rate-limited.

2. Create the isolated home and select the project-root config explicitly:

   ```sh
   npm install
   SMOKE="$(mktemp -d <smoke-dir>)"
   mkdir -p "$SMOKE/home/.config/opencode" .smoke
   export HOME="$SMOKE/home"
   export OPENCODE_CONFIG="$PWD/opencode.attribution.jsonc"
   ```

   The `.smoke` directory is required by the synthetic tool fixture because a
   shell redirect does not create parent directories. It is created above even
   when correlator log paths are overridden to `$SMOKE/logs`.

   If you prefer to keep the config inside the isolated HOME instead, symlink
   the plugin to the resolved location:

   ```sh
   mkdir -p "$SMOKE/home/.config/opencode/plugins"
   ln -s "$PWD/plugins/token-attribution-correlator" \
         "$SMOKE/home/.config/opencode/plugins/token-attribution-correlator"
   cp opencode.attribution.jsonc "$SMOKE/home/.config/opencode/opencode.jsonc"
   unset OPENCODE_CONFIG
   ```

3. Confirm isolation and config selection before running a session:

   ```sh
   opencode --version          # expect 2.4.1 or 2.4.2 (2.4.2 verified)
   opencode debug paths        # data/state/cache/DB/log under the temp HOME
   opencode debug config --standalone   # must list the project-root config
                                        # document, with no global credentials
   ```

   A missing `setup` line in the correlator log means the plugin was not
   loaded. Check `$HOME/.local/share/opencode/log/opencode.log` for
   `failed to load plugin` / `loading plugin` messages.

4. Run a short session that triggers one harmless tool call, using a model
   available to you. Do not include secrets or real prompts in your own
   verification:

   ```sh
   timeout 240 opencode run --standalone --auto -m <your-model> "<short harmless prompt>"
   ```

   Because the config's plugin path is relative, run from the project root.
   Confirm the plugin loaded by checking for a `setup` line in the correlator
   log; if it is absent, plugin path resolution differs in your OpenCode build
   and the `package` entry in your local config copy needs to point at your
   checkout.

## Log paths and environment variables

All paths are resolved against the process working directory; parent
directories are created on a best-effort basis. Write failures are swallowed by
design so observation never blocks OpenCode — therefore "no file" can mean a
misconfigured path, not a clean run. Verify by reading the files.

| Plugin | Environment variable | Default (relative to cwd) | Precedence |
|---|---|---|---|
| Correlator | `OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG` | `.smoke/correlator.jsonl` | env override > default. No plugin `options` key exists for this sink. |
| Correlator | `OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG` | `.smoke/ledger.jsonl` | env override > default. No plugin `options` key exists for this sink. |
| Correlator | `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG` | `.smoke/attribution.jsonl` | env override > default. No plugin `options` key exists for this sink. |
| Observer | `OPENCODE_TOKEN_ATTRIBUTION_LOG` | `.smoke/observer.jsonl` | env override > `options.logPath` > default. |

Example override (optional):

```sh
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/attribution.jsonl"
```

The report reader consumes the attribution log (`attribution_snapshot` lines),
not the observer log.

## Verify it worked

Core verification (run from the project root):

```sh
npm run typecheck
npm test
./test/validate-native-tool-hook.sh   # credential-free real-runtime tool-hook check
```

Current verification: typecheck PASS, **749/749** tests PASS, and 11/11
credential-free runtime scripts exit 0. See `docs/ta-stats-minimal-usage-view-implementation-report.md`
for the current suite and `docs/m7-1-real-workload-validation-report.md` for
workload evidence. The full script set is listed in `docs/phase-4c-3-report.md`.

Confirm a correlator run produced data:

```sh
ls -l .smoke/correlator.jsonl .smoke/ledger.jsonl .smoke/attribution.jsonl
grep -c '"kind":"setup"' .smoke/attribution.jsonl
grep -c '"kind":"attribution_snapshot"' .smoke/attribution.jsonl
```

A missing `attribution_snapshot` usually means the session did not reach plugin
cleanup, the path was overridden, or the correlator was not loaded. Snapshots
are intentionally emitted only at cleanup.

Readable report (wired as `npm run report` in `package.json`):

```sh
npm run report -- "${OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG:-.smoke/attribution.jsonl}"
```

The command is read-only: it picks the latest valid snapshot, ignores other
JSONL lines, and prints a plain-text summary. See
[the output guide](output-guide.md) for the fields, labels, and finality codes
it displays.

### In-conversation summary: `/ta-stats`

The correlator also provides a native, read-only TUI command. Type `/ta-stats`
in OpenCode to open a dialog with a concise view of the current session's live
usage (falling back to the latest finalized snapshot when no live steps exist).
The name `ta-stats` is deliberate: OpenCode
already has a built-in `/stats` command, which this project does not replace.

The command reads the same attribution log as `npm run report` plus the paired ledger log to assemble its live view, uses a compact
formatter separate from the CLI one, and opens `ui.dialog.alert(...)` directly.
It does **not** create a synthetic session message and does not start a model
turn. A TUI restart is needed after first installing the plugin because the TUI
entrypoint is loaded at TUI startup.

- Before cleanup, `/ta-stats` builds a live view from the current session's
  records; `No completed prompts for this session yet.` appears only when that
  live view has no measured steps for the session. It never presents partial
  data as final.
- The dialog shows only per-prompt native token totals and estimated tool/MCP
  allocations marked with `~`. It contains no accounting status, reason codes,
  cost, limitations, run-wide totals or session IDs.
- See `docs/ta-stats-minimal-usage-view-implementation-report.md` for the
  current display contract and limitations.


### Optional: validating from an isolated project copy

`npm run report` reads `scripts/report.ts`, which imports
`src/report/format-snapshot.ts` and `src/privacy/scalars.ts`. A partial copy of
the checkout will not work. Copy the whole checkout, keep the plugin path
absolute in the copied config, and report the log you actually wrote:

```sh
PROJ_COPY="$SMOKE/project"
mkdir -p "$PROJ_COPY/.smoke" "$SMOKE/logs"
cp -a . "$PROJ_COPY/"
# In "$SMOKE/home/.config/opencode/opencode.jsonc", set
# "package" to "$PROJ_COPY/plugins/token-attribution-correlator" and unset OPENCODE_CONFIG.
cd "$PROJ_COPY"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$SMOKE/logs/correlator.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$SMOKE/logs/ledger.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/logs/attribution.jsonl"
timeout 240 opencode run --standalone --auto -m <your-model> "<short harmless prompt>"
npm run report -- "$SMOKE/logs/attribution.jsonl"
```

## Known limitations

- Tool and MCP token figures are **estimated** from a content-free byte proxy;
  they are never measured. Native `input`, `reasoning` and cache buckets are
  preserved as supplementary measured usage where available, but remain
  unattributed at tool level and never enter output allocation.
- No pricing, cost estimation, tokenizer, standalone UI/dashboard, or external telemetry; `/ta-stats` is the only TUI surface.
- Snapshots appear only at cleanup; there is no per-run ID and no `at` field on
  snapshots, so no timeline can be reconstructed.
- Run-wide counters are global; do not split them per session.
  `diagnostics.evictions.collectorEphemeral` is hard-coded to `0` and must not
  be presented as an observed zero.
- Conflicted or malformed authoritative usage is quarantined as `unavailable`;
  it is never clamped, zero-filled, or redistributed.
- Bounded dedup/eviction can drop records under saturation; explicit counters
  and finality reasons disclose this rather than hiding it.
- Runtime-unverified areas: L0/high MCP confirmation, real-provider parallel
  scheduling, live duplicate/reordered delivery, and SIGKILL cleanup.
- Historical v1 JSONL artifacts may show `sourceClass:"unresolved"` with
  `minConfidence:"high"`; that combination is forbidden in current v2 and must
  not be treated as current output. See [the output guide](output-guide.md#schema-v1v2-warning).
- This repository has local commits (not pushed) and is not published; the package is private.

## Privacy

Local-only. No external telemetry. Collection-boundary filters keep IDs,
closed enums, derived ordinals, and bounded integers only: no prompt text, tool
arguments, tool results, credentials, unnecessary absolute paths, or global
config data. Generated JSONL is content-free, but still treat local artifacts
as project data and check them before sharing.
