# OpenCode token attribution (V2 plugin)

An experimental OpenCode V2 plugin that records local, content-free token usage
and shows a compact `/ta-stats` summary inside the TUI.

This is an alpha for evaluation, not a production-ready package. It is
`private`, unpublished, and has no releases or install matrix yet.

## What the user sees

`/ta-stats` opens a native TUI dialog with token usage grouped by prompt:

```
Token Usage

Prompt 1 — 12,450 tokens
  Tools: Read ~820 (allocation share) · Grep ~240 (allocation share)
  MCP: context7 ~1,120 (allocation share)
Prompt 2 — 8,320 tokens
  Tools: Bash ~560 (allocation share)
  MCP: None
```

- Token usage per prompt: a derived total from native usage buckets.
- Token usage per tool: a supplementary estimate marked with `~` and labelled
  as either a byte-proxy footprint or an estimated allocation share.
- Token usage per MCP: the same labelled estimate, shown separately.

The dialog deliberately contains no session IDs, schema/version text, status
codes, accounting equations, diagnostics, limitations, cost, or run-wide
totals. The detailed report remains available through the CLI (`npm run report`).
`/ta-stats` builds a live view from the current session's recorded activity before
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
| Tool allocation | Estimated share of measured output; shown in CLI report and as `~… (allocation share)` in `/ta-stats` |
| MCP allocation | Estimated share of measured output; never added to prompt totals |
| Tool/MCP footprint | Independent byte-proxy estimate; shown as `~… (footprint)` in `/ta-stats` and as a separate CLI field; never billed or added to native totals |
| Unavailable usage | Omitted from the compact view; retained as a first-class value in the snapshot |

No per-tool or per-MCP number is presented as measured model output. MCP
rollups are run-wide derived metadata and are not a token addend. Cost is
preserved in snapshots but not shown in `/ta-stats`.

## Compatibility

- OpenCode CLI 2.4.1 and 2.4.2 have been exercised. Current verification target
  is 2.4.2 with documented limitations.
- `@opencode/plugin` is pinned to 2.4.1; an SDK bump has not been performed.
- Node.js >= 22 is the declared minimum; no fresh-clone install matrix exists.
- The correlator uses native V2 server and TUI plugin entrypoints. Built-in
  `/stats` is not modified or overridden.

## Installation and configuration

1. Install dependencies from the project root: `npm install`.
2. Use the checked-in [`opencode.attribution.jsonc`](opencode.attribution.jsonc)
   template. Keep it at the project root: OpenCode 2.4.x resolves relative
   plugin paths against the config document's directory.
3. Start OpenCode with an isolated `HOME` and select the config explicitly:

   ```sh
   SMOKE="$(mktemp -d /tmp/opencode/ta-smoke.XXXXXX)"
   mkdir -p "$SMOKE/home/.config/opencode" .smoke
   HOME="$SMOKE/home" OPENCODE_CONFIG="$PWD/opencode.attribution.jsonc" opencode
   ```

4. Restart the TUI after first installing the plugin: the TUI plugin
   entrypoint is loaded at TUI startup.
5. Verify with `opencode --version`, `opencode debug config --standalone`, and
   the presence of a `setup` marker plus an `attribution_snapshot` line in the
   attribution JSONL after a session reaches cleanup.

Do not edit the user's global OpenCode config unless separately and explicitly
authorized. See [quickstart](docs/quickstart.md) for the isolated procedure,
environment variables, and troubleshooting.

## Logs and reporting

The correlator writes `.smoke/correlator.jsonl`, `.smoke/ledger.jsonl` and
`.smoke/attribution.jsonl` by default. Each path can be overridden:

- `OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG`
- `OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG`
- `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG`

Set the same attribution-log override for both the TUI command and the CLI.
Read the latest valid snapshot with:

```sh
npm run report -- "${OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG:-.smoke/attribution.jsonl}" [sessionID]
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

- Estimated tool/MCP shares are byte-proxy estimates, never measured tokens.
- Native input, reasoning and cache buckets are reported as a derived total,
  not attributed to tools; cost is not shown in the TUI.
- Finalized snapshots are written at cleanup; `/ta-stats` can show live usage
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
- No packaging configuration, CI, fresh-clone validation matrix, release workflow or public installation path exists yet. The repository is MIT-licensed; publication infrastructure remains incomplete.

## Verification status

- `npm run typecheck`: PASS
- `npm test`: 750/750 PASS
- Credential-free runtime scripts: 11/11 PASS
- OpenCode 2.4.2 compatibility: VERIFIED COMPATIBLE WITH LIMITATIONS
- Real-workload validation: PASSED WITH LIMITATIONS

See `docs/` for methodology, milestone reports, verification evidence and
known limitations.

## License

MIT License. See [LICENSE](LICENSE). The repository is private and unpublished; licensing applies if it is published later.
