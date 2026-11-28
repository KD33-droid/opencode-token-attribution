# OpenCode token attribution (V2 plugin)

An experimental OpenCode V2 plugin that records local, content-free token usage
and shows a compact `/ta-stats` summary inside the TUI.

This is an alpha for evaluation, not a production-ready package. It is
`private`, unpublished, with no release or multi-OS install matrix. A Linux
clean-checkout verification exists (`npm run verify:fresh`).

## What the user sees

`/ta-stats` opens a native TUI dialog with token usage grouped by prompt:

```
Token Usage

Prompt 1 — 12,450 tokens
  Tools: Read ~820 · Grep ~240
  MCP: context7 ~1,120
Prompt 2 — 8,320 tokens
  Tools: Bash ~560
  MCP: None
```

- Token usage per prompt: a derived total from native usage buckets.
- Token usage per tool: estimated allocation, marked with `~`.
- Token usage per MCP: estimated allocation, marked with `~`, shown separately.

The dialog deliberately contains no session IDs, schema/version text, status
codes, accounting equations, diagnostics, limitations, cost, or run-wide
totals. The detailed report remains available through the CLI (`npm run report`).
`/ta-stats` builds a live view from the current session's active records before
cleanup and falls back to a finalized snapshot only when no live steps exist; it
never presents partial data as final.

## What it does

- Captures native per-step token buckets: input, output, reasoning, cache read,
  cache write, plus native runtime cost where available.
- Correlates prompts, events, tool hooks and assistant-message fallback with
  per-step records using IDs and content-free evidence only.
- Allocates each step's measured **output** bucket to eligible tool calls with
  a bounded byte-size proxy. Conservation is exact:
  `allocated + unallocated == measured output`.
- Resolves MCP identity through a closed evidence ladder and emits MCP rollups
  as derived metadata only.
- Quarantines conflicting or malformed usage as `unavailable` rather than
  clamping, zero-filling or inventing values.
- Computes snapshot finality from explicit completeness signals, never from
  timestamps.
- Persists schema v2 snapshots to local JSONL at cleanup; supplementary native
  usage is additive and optional, so older snapshots remain readable.

## Native vs estimated

| Value | Classification |
|---|---|
| Prompt total | Derived sum of native input, output, reasoning and cache buckets; shown as a plain count |
| Tool allocation | Estimated share of measured output; shown with `~` |
| MCP allocation | Estimated share of measured output; shown with `~`, never added to prompt totals |
| Tool/MCP footprint | Independent byte-proxy estimate (`ceil(structural bytes / 4)`) of argument + result payload; shown with `~` in TUI and a labelled CLI section |
| Unavailable usage | Omitted from the compact view; retained as a first-class value in the snapshot |

Native usage comes from OpenCode's own accounting and is never modified. Attributions
divide the measured output bucket. Footprints are separate supplementary estimates,
are not provider billing or tokenizer-exact counts, and are never added to native
totals. MCP identity uses a closed ladder (`mcp_resolved`, `mcp_probable`,
`mcp_inferred`, `mcp_unresolved`); ambiguous identities are withheld from estimates
rather than guessed. MCP rollups are run-wide derived metadata and are not a token
addend. Cost is preserved in snapshots but not shown in `/ta-stats`.

## Compatibility

- OpenCode CLI 2.4.1 and 2.4.2 have been exercised; 2.4.2 is the target.
- `@opencode/plugin` is pinned to 2.4.1; V1 APIs are not supported.
- Node.js **>= 22.19.0** is required by the pinned dependency tree. Installation and
  genuine validation have been exercised on **Linux only**. The Node-based
  tooling is portable by construction but macOS/Windows are untested; the bash
  runtime scripts and the fixture smoke test are Linux-only. See
  [docs/m11-cross-platform-report.md](docs/m11-cross-platform-report.md).
- Native V2 server and TUI entrypoints are used. Built-in `/stats` is untouched.

## Quick install

```sh
npm run install:plugin   # copy + npm ci + register absolute path in global config
npm run doctor           # metadata-only checks; exit 0 healthy / 1 failed / 2 usage
npm run smoke            # credential-free fixture smoke test
npm run uninstall:plugin # remove only our registration and marker-scoped files
```

Restart OpenCode (and the TUI) after installing. The full first-run guide,
configuration changes, diagnostics, troubleshooting and uninstall instructions
are in [docs/installation.md](docs/installation.md). For isolated testing with
an explicit config and fresh `HOME`, see [docs/quickstart.md](docs/quickstart.md).
Never edit a user's global config during development without authorization;
the installer supports `--config` for isolated test files. Normal installation
reads and backs up the global config; the installer does not parse, expose or
transmit credentials found there.

## Logs and reporting

The correlator writes `.smoke/correlator.jsonl`, `.smoke/ledger.jsonl` and
`.smoke/attribution.jsonl` by default. Each path can be overridden:

- `OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG`
- `OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG`
- `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG`

Set the same attribution-log override for both the TUI command and the CLI.
Read the latest valid snapshot with:

```sh
npm run report -- "${OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG:-.smoke/attribution.jsonl}"
```

The CLI prints the full accounting report; `/ta-stats` intentionally shows
only per-prompt, per-tool and per-MCP usage.

## Privacy

Local-only. No telemetry, pricing, tokenizer or external model call is added by
this plugin. Collection-boundary allowlists retain IDs, closed enums, derived
ordinals and bounded integers; prompts, tool arguments, tool results, error
bodies, credentials and unnecessary paths are not recorded. Treat generated
JSONL as project data and scan it before sharing.

## Limitations

- Estimated tool/MCP shares and footprints are byte-proxy estimates, never
  measured tokens. Footprints use `ceil(bytes/4)` with 1 MiB/depth-32 caps;
  escaping, non-text payloads, compaction and provider-specific accounting all
  reduce fidelity. No model-specific tokenizer is claimed.
- Native input, reasoning and cache buckets are reported as a derived total,
  not attributed to tools; cost is not shown in the TUI.
- Finalized snapshots are written at cleanup; `/ta-stats` can build a live view
  from active-session records before cleanup. There is no per-run ID or
  timeline reconstruction.
- MCP rollups are run-wide and non-additive; per-prompt MCP values come from
  per-call MCP identities.
- Real-provider end-to-end validation remains a pilot-entry condition;
  executed workloads used the credential-free local fixture and are documented
  as such.
- Escape dismissal of the TUI dialog is not verified; config-option propagation
  to the TUI plugin was not observed under 2.4.2 (the environment override
  works).
- No npm publishing, CI or public release; installation is local-only.
- `/ta-stats` is TUI-only; it is absent from headless/API sessions.
- Plugin `options` are not propagated to the TUI in 2.4.2; environment log-path
  overrides work.

## Verification status

- `npm run typecheck`: PASS
- `npm test`: 749/749 PASS
- Credential-free runtime scripts: 11/11 PASS
- Fresh-checkout install check (`npm run verify:fresh`): 8/8 PASS
- Fixture smoke test (`npm run smoke`): 13/13 PASS
- OpenCode 2.4.2 compatibility: VERIFIED COMPATIBLE WITH LIMITATIONS
- Real-workload validation: PASSED WITH LIMITATIONS

See `docs/` for methodology, milestone reports, verification evidence and
known limitations.

## License

MIT License. See [LICENSE](LICENSE). The repository is private and unpublished;
licensing applies if it is published later.
