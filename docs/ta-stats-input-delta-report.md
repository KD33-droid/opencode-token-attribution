# `/ta-stats` native input delta — implementation report

**Status:** scoped presentation change complete. No engine, collector, correlator, ledger, MCP, snapshot-schema, CLI, config, dependency or commit change.

## 1. Inspection findings

- The compact formatter previously displayed a **derived five-bucket total** (`nativeUsage.input + output + reasoning + cache.read + cache.write`) as the prompt figure. It was not cumulative session usage, but it was also not specifically the native input bucket.
- The required native field is `measuredSteps[].nativeUsage.input`, preserved verbatim from `MeasuredStepView.tokens.input`.
- Each `measuredSteps[]` entry represents one measured assistant/model step (invocation), identified by `assistantMessageID` and `stepKey`.
- The formatter orders prompts by `stepKey` using the existing deterministic sort. The snapshot has no `at` field, so this is the only available ordering; it is not an independent chronological timestamp.
- Missing or malformed `nativeUsage` was already rendered as `token usage unavailable`; tool/MCP estimates are separate and were unaffected.

Because the requested delta is explicitly based on native input tokens, the prompt figure now shows `nativeUsage.input` rather than the previous derived five-bucket sum. This keeps the displayed number and its delta consistent. The derived total and full accounting remain available in the unchanged CLI report and snapshot.

## 2. Implementation

- Added `promptInput(step)` returning only the finite native `input` bucket, or unavailable.
- Added `deltaText(current, previous)`:
  - no annotation for the first comparable prompt;
  - `(+N)` for a positive delta;
  - `(-N)` for a negative delta;
  - `(0)` for a zero delta.
- The formatter keeps a baseline of the last comparable native input value. A prompt with missing input renders `token usage unavailable` and neither emits nor establishes a delta.
- Tools and MCP lines are unchanged, including `~` estimated markers and deterministic name grouping.
- No session IDs, diagnostics, cost, status, reason codes, limitations, accounting text or other UI clutter were added.

Rendered example:

```text
Token Usage

Prompt 1 — 60,000 tokens
  Tools: Read ~820
  MCP: context7 ~1,120
Prompt 2 — 64,000 tokens (+4,000)
  Tools: Read ~820
  MCP: context7 ~1,120
Prompt 3 — 71,500 tokens (+7,500)
  Tools: Read ~820
  MCP: context7 ~1,120
Prompt 4 — 69,200 tokens (-2,300)
  Tools: Read ~820
  MCP: context7 ~1,120
```

## 3. Data sources and calculation

- Figure: `measuredSteps[].nativeUsage.input`
- Delta: `current input - previous comparable input`
- Order: existing `stepKey` sort used by `/ta-stats`
- Estimated tool/MCP allocations are never used in the delta.

The delta represents the change in native input usage between consecutive invocations. It is **not** a count of tokens typed by the user and is not presented as such.

## 4. Tests and verification

- `npm run typecheck`: PASS
- `npm test`: **650/650 PASS, 0 fail** (645 baseline + 5 new delta tests; existing formatter assertions updated for the native-input figure)
- Runtime scripts: **11/11 exit 0**
- New tests cover:
  - first prompt without a delta;
  - positive delta;
  - negative delta;
  - zero delta;
  - missing native input with no fabricated delta and preserved comparable baseline;
  - multiple prompts in deterministic order;
  - delta independence from estimated tool/MCP allocations.
- Existing tests still cover historical v1 suppression, old v2 snapshots, missing native usage, session isolation, privacy, no extra UI sections and TUI dialog delivery.
- Sample rendered output was reviewed and matched the requested delta format.

## 5. Limitations

- Ordering is the formatter's `stepKey` sort; the snapshot has no timestamp, so strict wall-clock chronology is not independently provable.
- Prompts with missing native input are skipped as delta participants; the next comparable prompt is compared with the last available input value.
- The derived five-bucket total is no longer shown in the compact prompt line; it remains in the CLI report and snapshot.
- No real-provider session was run for this presentation-only change; runtime verification used credential-free existing scripts.

## 6. Files changed

- Modified: `src/report/format-snapshot.ts`, `test/m7-native-usage.test.ts`, `test/milestone6-format-stats.test.ts`.
- Added: this report.
- Not modified: engine, collector, correlator, ledger, MCP, allocation, snapshot schema, CLI, global config, dependencies.
- No commit, push, tag or publish.

Stop here.
