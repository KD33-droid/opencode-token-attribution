# M8.1 — MCP footprint attribution root-cause report

**Verdict:** root cause identified and fixed with a single MCP-only resolver change. A genuine native MCP call produces an estimated footprint and appears under `MCP` in `/ta-stats` before cleanup. Local tool attribution, native input/delta accounting, privacy boundaries and finalization were not touched.

## 1. Root cause and supporting evidence

### Primary root cause — native short-circuit before MCP evidence

`resolveMcpIdentity()` contained a short-circuit:

```ts
// pre-fix src/mcp/resolver.ts
const exactEntries = toolEntries.filter((entry) => entryMatches(entry, toolName, normalizedFull!));
if (exactEntries.length === 1 && exactEntries[0].namespace === null) {
  return nonMcpIdentity("native", normalizedFull, "high", undefined, ["tool_list_native_match"]);
}
```

It ran **before** the MCP server snapshot was read and before namespace/prefix analysis. Native MCP tools are registered by OpenCode in `ctx.tool.list()` under their bare `<server>_<tool>` name, and `src/mcp/registry.ts:38-42` deliberately drops a null `options.namespace`. Therefore a genuine native MCP call can present exactly one bare exact-name tool-list entry with no namespace, which the resolver labelled `native`.

Direct pre-fix resolver probe (read-only):

| Input | Result |
|---|---|
| `toolName: semgrep_get_supported_languages`, `namespaceRaw: semgrep`, `codemode:false`, `toolList:[{name: semgrep_get_supported_languages}]`, `mcpList:[{name: semgrep}]` | `sourceClass: native`, `serverKey: null`, `evidence:["tool_list_native_match"]` |

Downstream consequences:

- `src/mcp/types.ts:29-42` — MCP_IDENTITY_CLASSES are only `mcp_resolved|mcp_probable|mcp_inferred|mcp_unresolved`; `native` is not an MCP class.
- `src/report/format-snapshot.ts:426-428` — `isMcp = scalar(identity?.sourceClass).startsWith("mcp_")`. A `native` MCP call is skipped by `estimatedUsage(step, true)` and is instead rendered under `Tools`, so it never appears under `MCP`.

### Why existing tests masked it

`test/mcp-identity.test.ts:262-273` asserted the `native` short-circuit only for a local name (`shell`); every MCP-like L0/L1 case supplied `options.namespace`. The M8/M7 fixture helpers injected `mcp_resolved`/`mcp_probable` identities directly and used `toolList: []`. No fixture contained a bare MCP tool-list entry, so the production shape that triggers the bug was never exercised.

### Secondary contributors investigated (not changed)

These can also suppress an MCP footprint, but the requested minimal fix targets the confirmed primary misclassification:

- `src/tools/cross-channel.ts:26-38` — `copyFacts()` promotes `namespaceRaw`, `codemode`, `codemodeConfirmed`, `weight` and `registeredID`, but not `identity` or `footprint`. M8 reattaches footprint by callID in both consumers; identity is reused from the durable anchor in the live path.
- `src/report/live-snapshot.ts:60-65,194-200` — `mcp_unresolved` is ambiguous and is excluded from allocation inputs, yielding `allocation.classification:"unavailable"`.
- `src/report/format-snapshot.ts:414` — a row with `unavailable` allocation is dropped before the footprint is considered, even when a footprint exists.
- `plugins/token-attribution-correlator/index.ts:434-436` and `src/report/live-snapshot.ts:204-206` — `eligible = codemodeConfirmed ? !codemode : false`; a durable-first MCP call without a confirmed hook becomes unavailable.
- `src/report/format-snapshot.ts:409-411` — first-occurrence dedupe by callID can select an earlier row lacking MCP identity/footprint.

## 2. Exact MCP execution path

1. **Invocation** — genuine native `semgrep_get_supported_languages` (native `<server>_<tool>` name, `codemode:false`, no Code Mode wrapper).
2. **Hook capture** — `execute.before`/`execute.after` in `plugins/token-attribution-correlator/index.ts:244-283` project structural fields via `src/tools/hook.ts` (only `sessionID`, `messageID`, `id`, `tool`, `agent`, `codemode`, `info.options.namespace`, `status`). Input/result are never retained.
3. **Estimation** — `estimateFootprintPart()` runs transiently on `event.input` and `event.result`/`event.error`; method `fallback_bytes_over_4_v1`, classification `estimated`.
4. **Identity resolution at emit** — `emitTool()` (`plugins/.../index.ts:187-211`) calls `resolveMcpIdentity()` with the registry snapshot and writes `{kind:"tool", ...record, identity}` to JSONL. **This is where the pre-fix misclassification occurred.**
5. **JSONL persistence** — only counts, closed codes, identities, lifecycle and reconciliation metadata.
6. **Cross-channel reconciliation** — `src/tools/cross-channel.ts:45-72` merges hook/durable duplicates by `(sessionID, callID)`; M8 reattaches footprint by callID.
7. **Live snapshot** — `src/report/live-snapshot.ts:172-240` resolves identities, applies ambiguity/eligibility, allocates output, and copies footprint onto `ToolAttributionRecord`.
8. **Finalization** — `plugins/.../index.ts:398-490` re-resolves identity with the post-refresh registry snapshot and writes schema-v2 `attribution_snapshot`.
9. **Rendering** — `src/report/format-snapshot.ts:404-479` `estimatedUsage()` groups by `identity.sourceClass` into `Tools:` vs `MCP:` and renders `~` figures.

## 3. Why local tools work but MCP does not

Local tools (`shell`, `read`, …) have no MCP server prefix and no namespace matching an MCP server. Even with a bare no-namespace tool-list entry, `hasMcpEvidence` is false, so they legitimately resolve to `native` and render under `Tools:`. MCP tools share the same bare-entry shape **and** carry MCP server evidence, but the pre-fix resolver never examined that evidence before returning `native`. Local tools and MCP tools both had footprints; only MCP rows were misclassified or dropped.

## 4. Targeted MCP-only fix

Single production change in `src/mcp/resolver.ts`:

- Compute the MCP server snapshot before the native short-circuit.
- Compute `namespaceHits` (unique or colliding namespace matches) and `prefixHits` (unique or colliding server-prefix matches).
- Gate the `native` short-circuit with `&& !hasMcpEvidence`, where `hasMcpEvidence = available && (namespaceHits.length > 0 || prefixHits.length > 0)`.
- Remove the now-redundant later `readMcpServers()` call.

Effects:

- Genuine native MCP tools with a bare no-namespace tool-list entry now proceed to namespace/prefix analysis and resolve to `mcp_resolved`, `mcp_probable`, `mcp_inferred` or conservatively `mcp_unresolved` (collision).
- Local tools with no MCP server evidence are unchanged; the `native shell stays non-MCP` guarantee is preserved.
- No change to estimator code, local tool attribution, allocation engine, ledger, native input/delta, schema version or formatter.

Three MCP-only regression tests were added to `test/mcp-identity.test.ts`: bare-entry native MCP with namespace evidence → `mcp_resolved`; bare-entry native MCP with prefix-only evidence → `mcp_inferred`; colliding namespace → `mcp_unresolved` with `collision:true`. All assert no sentinel retention.

Direct post-fix probe:

| Input | Result |
|---|---|
| bare MCP entry + namespace | `mcp_resolved`, `serverKey: semgrep` |
| bare MCP entry + prefix only | `mcp_inferred`, `serverKey: semgrep` |
| local `shell` | `native`, `serverKey: null` |

## 5. Verification results

| Gate | Result |
|---|---|
| `npm run typecheck` | PASS |
| MCP-focused tests (`mcp-identity`, `m8-footprint`, `m7-live-*`, format-stats) | 78/78 PASS |
| Full test suite `npm test` | **702/702 PASS, 0 fail** |
| Runtime scripts `test/validate-*.sh` (sequential) | **11/11 exit 0** |
| Diff privacy scan (sensitive literals) | 0 hits |
| Genuine live native MCP session (post-fix) | PASS — see §6 |

One runtime script (`validate-phase3e-mcp.sh`) initially failed because an orphaned fake-model server from earlier work held port 8765; after killing that process and re-running sequentially, it and all others passed. No repository file was changed by that cleanup.

Local tool attribution, native input `[100,0]` and delta `[-100]`, conservation and finalization were unchanged in both genuine sessions.

## 6. Genuine native MCP session evidence

Credential-free isolated OpenCode v2.4.2 TUI, fake provider, native `semgrep` MCP server (`codemode:false`) copied structurally from global config, shared log-dir overrides for server and TUI, native tool `semgrep_get_supported_languages` invoked directly (0 Code Mode wrappers, all tool records `codemode:false`), `/ta-stats` opened through the command palette **before cleanup**.

Before-fix controlled session: `MCP: semgrep_get_supported_languages ~296` was visible because that fixture supplied `namespaceRaw` and tool-list confirmation. This established that the pipeline works when MCP evidence is visible, and that the missing-MCP symptom is shape-dependent rather than universal.

After-fix session (exact content-free dialog lines):

```text
Token Usage
Prompt 1 — 100 tokens
  Tools: None
  MCP: semgrep_get_supported_languages ~308
Prompt 2 — 0 tokens (-100)
  Tools: None
  MCP: None
```

Structural facts for the MCP call:

- 5 tool records for 1 callID; `codemode:false` on all 5.
- `codemodeConfirmed`: false on 2 durable-first records, true on 3 hook records.
- Identity classes: `mcp_unresolved` ×2 (early, before registry refresh), `mcp_resolved` ×3 (after refresh).
- `namespaceRaw` PRESENT: `[false, false, true, true, true]`.
- Footprint PRESENT: `[false, false, true, true, false]`; estimated, method `fallback_bytes_over_4_v1`, combined tokens `25` then `308`.
- Finalized snapshot: `status: final`, schema v2, conservation true; single tool row `mcp_probable`, footprint `estimated`, combined `308`; MCP rollup `mcp_probable`, 1 call. CLI `npm run report` exit 0.
- Aggregate privacy scan over all JSONL sinks and dialog: 0 hits for prompt fragments, `Bearer`, `sk-`, `eyJ`, `BEGIN PRIVATE KEY`, `Authorization`, `apiKey` or long payload-like runs.

## 7. Remaining limitations

- Early durable-first records remain `mcp_unresolved`; finalization downgrades live `mcp_resolved` to `mcp_probable` because tool-list confirmation is absent at cleanup. This is a confidence downgrade, not a native reclassification.
- `mcp_unresolved` calls are still withheld from allocation by the existing ambiguity safeguard; a footprint on such a row is not shown by `/ta-stats` because the formatter gates on `allocation.classification:"estimated"`. Left unchanged to preserve ambiguity discipline and avoid touching local tool behaviour.
- The CLI `npm run report` still renders allocation-share tool lines and does not display footprint fields.
- Validation used a credential-free fake-provider fixture only; no real-provider session was run.
- The fixture produced an extra zero-input continuation prompt row (`MCP: None`).
- No commit, push, global config change or Code Mode substitution was performed.
