# M8 — tool/MCP token footprint estimation implementation report

**Status:** implemented and verified in a genuine isolated OpenCode TUI session. No new dependency, network call, tokenizer data, global config, credential, commit, push or publication.

## 1. Architecture

M8 extends the existing correlator rather than creating a plugin, CLI or service:

```
tool hook (before/after)
  -> transient structural byte measurement + bytes→tokens heuristic
  -> additive footprint fields on emitted tool JSONL records
  -> existing cross-channel reconciliation / live snapshot builder
  -> additive footprint fields on snapshot ToolAttributionRecord
  -> existing formatStats Tools:/MCP: renderer
```

Finalization remains unchanged except that reconciled calls now carry the footprint already computed at hook time into the finalized snapshot. Native usage, allocation, conservation and MCP rollup logic are untouched.

## 2. Tokenizer selection and rationale

`docs/m8-tokenizer-feasibility-audit.md` documents the evidence:

- The active model identifier (`opencode/hy4-flash-free`) is known, but no tokenizer is exposed by pinned declarations, model metadata, local model cache or the installed OpenCode binary.
- No usable tokenizer library or vocabulary is available locally; vendoring one would add dependencies, license/data risk and unverifiable model mapping.
- Therefore M8 uses a modular estimator interface with a documented fallback: `fallback_bytes_over_4_v1`.

The interface is extensible: a verified tokenizer can be added later without changing the correlator or formatter contract. M8 does not silently substitute a model tokenizer.

## 3. Estimation methodology

- `src/estimation/footprint.ts`:
  - `estimateFootprintPart()` reuses the existing bounded structural serializer (`measureWeight`) on `event.input` at `execute.before` and on `event.result`/`event.error` at `execute.after`.
  - Estimate: `ceil(structuralBytes / 4)`, method `fallback_bytes_over_4_v1`.
  - Missing payloads and serialization failures produce closed reason codes (`argument_missing`, `result_missing`, `argument_serialization_failed`, `result_serialization_failed`).
  - `buildToolFootprint()` combines argument and result estimates additively; classification is `estimated` only when all present parts are valid, otherwise `unavailable`.
  - No raw content is returned, logged or persisted.
- Footprints are supplementary estimates, never provider-billed usage, and are never added to native input/output usage or output allocation.

## 4. Local tool attribution

At `execute.before`, the correlator computes the argument footprint from the decoded tool input using the existing content-free serializer. At `execute.after`, it computes the result/error footprint from the pinned hook payload. Because multiple records per callID are normal (durable, before, after), `live-snapshot.ts` carries the emitted footprint onto the reconciled canonical record. Finalization likewise merges the footprint onto reconciled calls.

The existing `Tools:` line now displays the footprint when present, with `~`; older records without footprint keep the established allocation-share estimate.

## 5. MCP attribution

Native MCP calls use the same estimator and footprint fields. Existing MCP identity resolution remains authoritative: emit-time identity persists on tool records, live snapshot consumes it, and ambiguous identities are withheld from estimates. The existing `MCP:` section displays the MCP footprint with `~`, using server key when resolved, or tool name when identity is unresolved. No second MCP subsystem was added.

## 6. Privacy handling

- Estimation runs transiently inside hook callbacks.
- Only integers, closed reason codes and method identifiers persist.
- No raw prompts, tool arguments, tool results, MCP payloads, credentials, secrets or sensitive paths are stored.
- Getters/`toJSON` are never invoked; the existing descriptor-based serializer, depth cap, byte cap and cycle guard are reused.
- Real-session aggregate scan of JSONL and dialogs: 0 hits for typed prompt markers, shell result markers, long payload fragments, `Bearer`, `sk-`, `eyJ`, `BEGIN PRIVATE KEY`, `Authorization` or `apiKey`.

## 7. UI changes

The minimal `/ta-stats` contract is preserved:

```text
Token Usage
Prompt 1 — 100 tokens
  Tools: shell ~3,144
  MCP: None
Prompt 3 — 140 tokens (+140)
  Tools: None
  MCP: semgrep_get_supported_languages ~296
```

- No new section, no diagnostics, no schema/status/cost/limitations.
- Native input and deltas unchanged.
- Estimates carry `~`; unavailable footprints are omitted rather than shown as zero.
- Footprint figures are never presented as measured or billed tokens.

## 8. Accuracy limitations

- `ceil(bytes/4)` is a heuristic, not BPE tokenization; non-text payloads, JSON escaping, chat templates, tool schemas, cache, compaction, retries and provider-specific accounting all reduce fidelity.
- Serialization caps (1 MiB args, depth 32) can undercount large payloads.
- Structural bytes are not identical to the model's rendered tool representation.
- Estimating tool footprint does not prove the footprint appears in a subsequent native input delta; conversation history, system prompts, compaction and concurrent context changes confound that comparison.
- No model-specific tokenizer is claimed.

## 9. Files changed

- Added: `docs/m8-tokenizer-feasibility-audit.md`, `src/estimation/footprint.ts`, `src/estimation/index.ts`, `test/m8-footprint-estimation.test.ts`, this report.
- Modified: `src/tools/types.ts`, `src/report/types.ts`, `src/report/live-snapshot.ts`, `src/report/format-snapshot.ts`, `plugins/token-attribution-correlator/index.ts`.
- Not modified: engine allocation math, MCP resolver rules, ledger, schema version, CLI formatter, dependencies, global config.

## 10. Tests and results

- `npm run typecheck`: PASS.
- `npm test`: **699/699 PASS, 0 fail** (686 prior + 13 M8 tests).
- Runtime scripts: **11/11 exit 0** in a valid sequential run.
- M8 tests cover deterministic estimates, Unicode/multilingual/large/empty payloads, missing/invalid input, additive combined estimates, unavailable classification, live forwarding, duplicate callID footprint preservation, formatter ~ display, old-record compatibility, MCP section placement, native input/delta/conservation stability and privacy sentinels.

## 11. Real-session evidence

A genuine OpenCode 2.4.2 TUI session with credential-free fake provider and native `semgrep` MCP was validated before cleanup:

- shell argument 4,164 bytes → 1,041 estimated tokens; result 8,411 bytes → 2,103; combined **3,144**.
- semgrep argument 49 bytes → 13; result 1,129 bytes → 283; combined **296**.
- `/ta-stats` displayed `Tools: shell ~3,144` and `MCP: semgrep_get_supported_languages ~296` before cleanup.
- Native inputs `[100,0,140,0]` and deltas `[none,-100,+140,-140]` unchanged.
- Finalized snapshot: `status=final`, 2 tool rows, both carrying footprint, all conservation checks true.
- CLI `npm run report` exit 0; it still prints allocation-share tool lines (does not render footprints).
- Privacy aggregate scan clean.

## 12. Remaining limitations

- Real-provider validation not performed; fake-model fixture only.
- CLI report does not yet render footprint fields, although snapshots carry them.
- Live MCP row can show tool name instead of server key when the first identity is unresolved.
- Fixture produced extra zero-input continuation steps rendered as additional prompt rows; deltas remain honest.
- Escape dismissal not re-verified.
- A future verified tokenizer can be added behind the estimator interface without engine changes.

## 13. Verdict

**M8 TOKEN FOOTPRINT ESTIMATION IMPLEMENTED AND VERIFIED.**

Tool and MCP footprint estimates are produced locally, preserved through live and finalized snapshots, and visibly reported in `/ta-stats` with `~` during an active session. Native usage, accounting, privacy and compatibility remain intact. Stop here.
