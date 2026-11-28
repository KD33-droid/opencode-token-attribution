# M8.2 — real-session MCP footprint attribution resolution report

**Status:** root causes identified from genuine OpenCode records; MCP-only fixes applied; genuine native MCP session validated with two real calls (success and error results), both visible under `MCP` in `/ta-stats` before cleanup, with footprints retained in the finalized snapshot.

## 1. Current state and plugin loading evidence

- Working tree before work: clean at `6479ac8` (`feat: add tool and MCP footprint attribution`, M8.1). No uncommitted work to preserve.
- OpenCode `v2.4.2`; `@opencode/plugin@2.4.1`; repository `package.json` version `0.1.0`.
- Global config loads the plugin by **absolute repository path**: `/home/kd/projects/opencode-token-attribution/plugins/token-attribution-correlator`. No second correlator copy exists (only the separate `plugins/token-attribution` observer, which does not write `attribution.jsonl`).
- Config SHA-256 unchanged: `bdc7f696f87798aca13dd636731e021f2a1bc1dfec478e2a654fd91e0ecc1823`.
- Runtime is not stale: real `setup` records in `/home/kd/.smoke/attribution.jsonl` at `2026-11-28T04:51Z` and later, and real tool records carrying `footprint.method: fallback_bytes_over_4_v1`, prove the M8/M8.1 code is loaded in actual sessions. Older records without `identity`/`footprint` predate M8 and were excluded from the diagnosis.

## 2. Exact root causes (real-session evidence)

Two independent, MCP-specific failures were observed in genuine records; neither is a fixture artifact.

### Root cause A — valid MCP footprints suppressed by allocation gating

`src/report/format-snapshot.ts` `estimatedUsage()` first required `allocation.classification === "estimated"` before reading a footprint, and deduplicated by callID keeping the **first** row.

Real session facts for two genuine native MCP calls:

| Call | Identity classes across records | Allocation | Footprint |
|---|---|---|---|
| `glab-orbit_get_graph_schema` (error result) | `mcp_unresolved` (durable) → `mcp_resolved` (hook) | `estimated` on first row, `~40` allocation share | first row `unavailable`, later row `estimated` 12 |
| `ghidra_list_instances` (success) | `mcp_inferred` / `mcp_resolved` | `unavailable`, `ineligible_call` on **all** duplicated occurrences (lower-ordinal ineligible occurrence won dedupe) | `estimated` 64 on every row |

Outcome before fix: `ghidra_list_instances` was **absent** from `/ta-stats`, and `glab-orbit_get_graph_schema` displayed the allocation share `~40` instead of its footprint `~12`. This is the reported "works in fixtures, not in actual usage" symptom: fixtures had one clean row per call with eligible allocation.

### Root cause B — MCP error results fail the shared serializer

`execute.after` passed the raw `Tool.Error` object to `estimateFootprintPart()`. Pinned `node_modules/@opencode/schema/dist/tool.d.ts` declares `Tool.Error` as `export declare class Error extends Error_base` — an Effect Schema **class instance**, not a plain object. The shared content-free serializer (`src/allocation/serializer.ts:87`) rejects non-plain objects, producing closed reason `result_serialization_failed`.

Real-session aggregate before fix:

```
mcp_resolved | estimated | arg ok | result ok                        : 1
mcp_resolved | estimated | arg ok | absent (before after-hook)        : 2
mcp_resolved | unavailable | arg ok | result_serialization_failed    : 1
```

Temporary privacy-safe structural diagnostics (closed codes/counts only, since removed) showed successful MCP results were plain objects (`kind:"plain"`, no accessors/functions), confirming the failure is specific to the error/non-plain result path.

## 3. Exact MCP execution path traced

1. Genuine native MCP dispatch (`codemode:false`, native `<server>_<tool>` name, no Code Mode wrapper).
2. `execute.before`/`execute.after` hooks in `plugins/token-attribution-correlator/index.ts`.
3. Structural projection via `src/tools/hook.ts` (namespace captured only when `info.options.namespace` is present).
4. Argument estimation via `estimateFootprintPart()` on `event.input`.
5. Result estimation on `event.result` / `event.error`.
6. `resolveMcpIdentity()` at emit time with the refreshed registry snapshot.
7. JSONL persistence of identity + footprint (counts/closed codes only).
8. `src/tools/cross-channel.ts` reconciliation; M8 reattaches footprint by callID.
9. `src/report/live-snapshot.ts` rebuilds a schema-v2 snapshot.
10. `src/report/format-snapshot.ts` assigns `Tools:` vs `MCP:` and renders `~`.
11. Finalization re-resolves identity and writes `attribution_snapshot`.

**Failure stages:** step 5 for error results (root cause B); step 10 for duplicate/unavailable-allocation rows (root cause A). Capture, identity resolution, emission, persistence, reconciliation and finalization were verified working.

## 4. Targeted MCP-only fixes

1. `src/report/format-snapshot.ts` — MCP branch in `estimatedUsage()`:
   - Groups MCP rows by callID and selects the best row: an estimated footprint first, otherwise an estimated allocation share.
   - Shows a valid MCP footprint even when the output allocation is `unavailable`.
   - The local-tool branch keeps the original first-occurrence/estimated-gate logic unchanged.
2. `src/mcp/payload-normalizer.ts` (new) + `plugins/token-attribution-correlator/index.ts`:
   - At `execute.after`, only when `resolveMcpIdentity()` classifies the call as MCP, normalize `result`/`error` into a plain structural skeleton using descriptor-based reads (no getters, no `toJSON`, no content retained).
   - Local tool payloads bypass normalization entirely.
   - Outcome: MCP error results now produce `result ok` and a combined `estimated` footprint.
3. Temporary diagnostics were removed; no diagnostic code, env var or file remains in source.

Not changed: allocator, ledger, native input/delta, schema v2, estimator math, MCP resolver rules, local tool path, global config.

## 5. Real-session evidence after the formatter fix

Using the genuine `/home/kd/.smoke` records from the active session and the fixed formatter:

- Before fix: only `MCP: glab-orbit_get_graph_schema ~40` (allocation fallback); `ghidra_list_instances` absent.
- After fix:
  ```
  MCP: glab-orbit ~12
  MCP: ghidra ~64
  ```
  Both genuine calls appear under `MCP`, each with its footprint; local `Tools:` entries (shell/write/edit/subagent) remain present with unchanged values.

## 6. Tests and verification

| Gate | Result |
|---|---|
| `npm run typecheck` | PASS |
| MCP-focused tests (`mcp-identity`, `m8-footprint`, `m7-live-*`, format-stats) | PASS |
| New `test/m8-2-real-session-mcp.test.ts` | 8/8 PASS |
| Full test suite | **710/710 PASS, 0 fail** |
| Runtime scripts `test/validate-*.sh` (sequential) | **11/11 exit 0** |
| Aggregate privacy scan of real + validation JSONL and dialogs | 0 hits for `Bearer`, `sk-`, `eyJ`, `BEGIN PRIVATE KEY`, `Authorization`, `apiKey`, `SENTINEL` |

## 7. Genuine native MCP session evidence (fixed code)

Fresh isolated OpenCode v2.4.2 TUI, credential-free fake provider, native `semgrep` MCP server (`codemode:false`, copied structurally from global config), shared log overrides for server and TUI, scripted fake fixture forcing two **direct native MCP tool calls** in one session. No Code Mode wrapper, no proxy, no substitute server.

Structural facts per call:

| Call | Tool | Lifecycle | `codemode` / confirmed | Identity | `namespaceRaw` present | Footprint |
|---|---|---|---|---|---|---|
| A (small/success) | `semgrep_get_supported_languages` | COMPLETED | `false` / `true` | `mcp_resolved` | true | arg 13 + result ok → **estimated 296** |
| B (error result) | `semgrep_get_abstract_syntax_tree` | FAILED | `false` / `true` | `mcp_resolved` | true | arg 31 + result ok → **estimated 49** |

Call B previously produced `result_serialization_failed`; after the MCP-only normalization its result part is `ok:true` and the combined footprint is `estimated`.

Exact content-free `/ta-stats` lines captured from the live dialog **before cleanup**:

```
Token Usage
Prompt 1 — 100 tokens
  Tools: None
  MCP: semgrep_get_supported_languages ~296
Prompt 3 — 100 tokens (+100)
  Tools: None
  MCP: semgrep ~49
```

(Both captures also contained zero-token continuation rows with `Tools: None` / `MCP: None`, as in prior sessions.)

After cleanup:

- Finalized snapshot: `status: final`, schema v2, 4 measured steps.
- Two MCP tool rows, both `identity.sourceClass: mcp_probable` (conservative downgrade from live `mcp_resolved`), footprints `estimated` 296 and 49.
- CLI `npm run report` exit 0; report shows `Status: FINAL`.
- Privacy aggregate over all validation JSONL and dialog captures: 0 credential/payload-sentinel hits.
- Native input/delta unchanged (`100` then `100`, delta `+100`), conservation intact; local tool rows continue to render unchanged.

## 8. Remaining limitations

- MCP footprint is a structural byte heuristic (`ceil(bytes/4)`), not BPE tokenization.
- A normalized class-instance result contributes only its own enumerable data fields; prototype-only fields are not visible, so error-result estimates are conservative.
- `mcp_unresolved` calls with no footprint are still omitted rather than fabricated.
- The CLI `npm run report` does not render footprint fields.
- Validation used credential-free fake-provider fixtures; no real-provider session was run.
- No commit or push; global MCP configuration unchanged.
