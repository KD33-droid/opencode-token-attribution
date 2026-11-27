> **Historical note:** this report documents the earlier rich TUI view. The
> current `/ta-stats` display is the compact per-prompt view described in
> `docs/ta-stats-minimal-usage-view-implementation-report.md`. Snapshot fields
> and engine behaviour described here remain valid.

# Supplementary native token usage — implementation report

**Status:** implemented and verified. No engine/allocation/MCP change, no schema-version bump, no dependency, no global config change, no commit, no pilot work.
**Basis:** `docs/ta-stats-total-usage-investigation.md` (read-only investigation).

## 1. Implementation summary

The correlator now preserves the five native token buckets and native runtime cost that the collector and ledger already held, and `/ta-stats` displays them in a supplementary `SESSION NATIVE USAGE` section. Output attribution, conservation, MCP rollups and run-wide accounting are unchanged.

Two read-only review agents audited the change. They found a contradictory availability label, an order-dependent cost float, and weak tests; all were corrected before final verification.

## 2. Snapshot changes

- `src/report/types.ts`: `StepAttributionRecord` gains optional additive fields:
  - `nativeUsage?: Tokens` — `{ input, output, reasoning, cache: { read, write } }`, copied from `MeasuredStepView.tokens`.
  - `nativeCostUSD?: number` — native runtime-reported cost, copied from `MeasuredStepView.costUSD`.
- `src/report/snapshot.ts`:
  - `nativeUsageOf()` validates all five buckets and omits the field unless every bucket is finite. A partial or malformed bucket set is absent, never zero-filled.
  - `nativeCostUSD` is emitted only when a finite number is supplied by the ledger.
  - `measuredOutput`, `allocation`, `conservation`, `toolCalls`, `unattributedOutput` and MCP rollup construction are untouched.
- No new collector, no duplicated collection logic, no schema-version bump (`schemaVersion` remains `2`).

## 3. Compatibility behavior

- Existing v2 snapshots without `nativeUsage`/`nativeCostUSD` render correctly: the new section shows `no complete native usage for this session in this snapshot` and `Native cost unavailable`, while the original attribution section and the original `input / reasoning / cache / cost: not in snapshot — unavailable` line are preserved.
- Snapshots with supplementary fields show the new section and replace the old line with `input / reasoning / cache / cost: not attributed at tool level (native buckets shown above)` — no contradictory "not in snapshot" claim.
- `formatStats` still suppresses non-v2 snapshots as historical; `formatSnapshot` (CLI) is deliberately unchanged to preserve the Phase 5 CLI contract.
- Existing exact-JSON snapshot tests continue to pass; the new fields are omitted when unavailable, so unchanged fixtures remain byte-identical.

## 4. Native usage semantics

The five buckets are the ledger's "five independently measured token buckets" (`src/ledger/types.ts:13-17`). OpenCode's `TokenUsageInfo` exposes no native total. Values are native runtime fields passed through allowlist validation (`src/collect/allowlist.ts:106-117`), not plugin-computed. Cumulative `session.usage.updated` snapshots live in a separate non-additive ledger namespace and are never summed with per-step buckets.

## 5. Derived total formula and completeness rules

```
Derived total = input + output + reasoning + cache.read + cache.write
```

- The five buckets are additive under the ledger contract; cache read/write are counted once each, not inferred from or folded into input.
- The total is labelled `Derived total ... (sum of the five native buckets; derived, not a native OpenCode field)`. It is explicitly not a native OpenCode field.
- Only steps whose `nativeUsage` has all five finite buckets contribute. Steps with a missing/non-finite bucket are excluded entirely, never zero-filled.
- When all current-session steps contribute, the total is unqualified. When only some do, it is labelled `partial N/M steps`.
- If no complete bucket set exists, the line is `Derived total unavailable`.
- `measuredOutput`, estimated tool allocation, MCP rollups, unallocated output and run-wide figures are never addends.

## 6. Native cost semantics

- `nativeCostUSD` is taken only from the ledger's measured cost value; no pricing table, model lookup, estimation or external service is used.
- It is labelled `Native cost ... (runtime-reported; not estimated)` and is summed across contributing steps with a compensated sum so float order cannot change rendered digits.
- Partial coverage is labelled `partial N/M steps`; absent cost renders `Native cost unavailable`.

## 7. UI changes

`formatStats` now emits, after finality reasons and before the existing `CURRENT` attribution block:

```
SESSION NATIVE USAGE (measured; supplementary, not part of output attribution)
  Input 100 · Native output 20 · Reasoning 5 · Cache read 80 · Cache write 10
  Derived total 215 (sum of the five native buckets; derived, not a native OpenCode field)
  Native cost 0.001 (runtime-reported; not estimated)
```

The existing `CURRENT`, `MCP`, `UNALLOCATED / UNAVAILABLE`, `ACCOUNTING`, finality reasons and limitations sections are preserved. Built-in `/stats` is untouched. No model turn or synthetic message is introduced.

## 8. Accounting invariants preserved

- `allocated + unallocated == measuredOutput` remains the only conservation equation (`src/report/snapshot.ts`); native buckets never enter allocation.
- Verified by tests and review: MCP rollups, run-wide unallocated output, estimated tool allocation, cumulative session snapshots and derived totals are not added to native usage.
- Measured native values are never presented as estimates; estimated tool/MCP values are never presented as measured.
- Schema v2 remains additive; old snapshots are readable; no accounting code was modified.

## 9. Tests and results

- `npm run typecheck`: **PASS** (exit 0).
- `npm test`: **645/645 PASS, 0 fail** (635 baseline + 10 new M7 tests).
- Credential-free runtime scripts: **11/11 exit 0**.
- New `test/m7-native-usage.test.ts` covers:
  - all five buckets and native cost survive finalization;
  - divergent native output vs measured output proves no substitution;
  - missing/malformed/NaN buckets and null cost remain absent, never zero-filled;
  - deterministic snapshot and allocation/conservation unchanged;
  - complete, missing and partial native usage formatting;
  - derived total excludes MCP (+30), run-wide unallocated (+150), estimated allocation (+12) and duplicated output (+20);
  - shuffled cost steps produce byte-identical output;
  - injected sentinels in non-authoritative fields do not appear;
  - the TUI dialog path (`ui.dialog.alert` via `buildStatsText`) displays the new section with labels and no file path leakage.

Review-driven fixes: removed the contradictory availability line when native usage is present; made cost summation compensated and step-order deterministic; strengthened privacy, partial-data and divergence assertions; added TUI-path coverage.

## 10. Runtime verification

Credential-free isolated environment with fresh HOME, project copy, absolute plugin path, local fake provider (`apiKey:"fake"`), no MCP servers, no real credentials.

- One-shot run produced a real v2 snapshot containing `nativeUsage = {input:100, output:20, reasoning:0, cache:{read:0,write:0}}`, `nativeCostUSD: 0`, `measuredOutput: 20` — confirming preservation on the real producer path.
- Fresh isolated TUI loaded the plugin, registered `/ta-stats`, and the dialog visibly rendered `SESSION NATIVE USAGE`, bucket values, `Derived total`, `Native cost`, the unchanged `CURRENT` attribution block, `Why:` reason lines and limitations.
- No raw prompt, tool argument/result, credential, bearer token or injected sentinel appeared in the generated dialog text.
- Persisted session state after `/ta-stats`: zero inbox items and zero synthetic messages; no model turn attributable to the command.
- Temporary environment removed; global config hash unchanged.

## 11. Limitations

- The CLI `npm run report` formatter was intentionally left unchanged to preserve the Phase 5 CLI contract; supplementary usage is displayed in `/ta-stats` only.
- Cost is shown only when the runtime reports it; no pricing or cost estimation exists.
- The derived total is a sum of buckets, not a native OpenCode total.
- Snapshots still appear only at cleanup; `/ta-stats` cannot show live in-progress usage.
- Partial snapshots are explicitly labelled partial rather than reconstructing missing buckets.
- TUI visual verification was performed in a fresh isolated TUI, not the user's existing session; Escape dismissal remains unverified from earlier compatibility work.

## 12. Files changed

- Modified: `src/report/types.ts`, `src/report/snapshot.ts`, `src/report/format-snapshot.ts`, `docs/quickstart.md`, `docs/output-guide.md`.
- Added: `test/m7-native-usage.test.ts`, `docs/ta-stats-native-usage-implementation-report.md`.
- Not modified: engine/collector/ledger/allocator/MCP code, CLI, `package.json`, dependencies, global config, SDK pin.
- Git: `master`, **no commits**. Nothing published.

## 13. Completion statement

Supplementary native usage is preserved and displayed truthfully; the output-token accounting invariant remains unchanged. Stop here; no further phase is authorized.
