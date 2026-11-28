# M10 — CLI footprint parity implementation and validation report

**Status:** implemented and validated. The CLI report now renders supplementary local-tool and MCP footprint estimates from persisted snapshot fields, with `~` markers and an explicit non-billing statement. No estimator, allocation, native accounting or source-selection redesign; no commits or pushes.

## Phase 0 — audit

- Working tree was clean at `b9ae596` (three local commits ahead of `origin/master`); global config was not touched.
- CLI path: `scripts/report.ts` reads one explicit JSONL file, uses `selectLatestSnapshot()` (`src/report/select-snapshot.ts`) — last valid snapshot wins — and calls `formatSnapshot()` (`src/report/format-snapshot.ts`).
- TUI reference: `estimatedUsage()` in `format-snapshot.ts` reads persisted `footprint.combinedTokens`, prefers it over allocation share, groups MCP by `identity.sourceClass.startsWith("mcp_")`, and aggregates by display name.
- Footprint semantics (`src/estimation/footprint.ts`): `classification: "estimated"|"unavailable"`, `combinedTokens` only when all present parts are valid, closed reason codes, method `fallback_bytes_over_4_v1`. `ToolAttributionRecord.footprint` is additive and optional; finalized snapshots pass it through via `...call`, live snapshots validate and reattach it by callID.
- CLI exit-code contract: 0 success, 1 no snapshot / format error, 2 usage/unreadable input. Existing tests assert these codes and section-ordering invariants.
- Implementation plan: add a footprint section to `formatSnapshot()`, emitted **only when at least one tool row carries a footprint field**, so snapshots without footprints keep byte-identical reports. Reuse `scalar()`/`count()` and the existing source-class boundary; do not add a CLI flag or second source-selection path.

## Phase 1 — implementation

`src/report/format-snapshot.ts`:

- `footprintEntry()` reads only `footprint.classification`, finite `combinedTokens`, closed `reason`, `identity.sourceClass`/`serverKey` and `toolName`. No payload is inspected and no token count is derived in the CLI.
- Per session, one canonical entry per callID is kept, preferring a footprint-bearing row over an allocation-only duplicate (the M8.2 best-row rule). Entries are then aggregated by display name: MCP by `serverKey` (fallback `toolName`), local by `toolName`.
- New section:
  ```
  TOOL FOOTPRINTS (estimated; supplementary, not native usage or billing)
  Session <id>:
    Local tools
      shell ~75 tokens
    MCP
      semgrep ~296 tokens
  ```
- Unavailable footprints are printed as `unavailable (<closed reason>)` — never `0` and never omitted merely because allocation is unavailable/incomplete. Failed-lifecycle and MCP error-result records with a valid footprint are shown.
- The section is placed after MCP rollups and before UNATTRIBUTED ACTIVITY. It is absent for snapshots without footprints, so every existing exact/substring CLI test and the exit-code contract are unchanged.
- Footprint values never enter `measured`, `allocated`, `unallocated` or `unattributed` sums and are labelled estimated with `~` only.

No changes to `scripts/report.ts`, `src/report/select-snapshot.ts`, the estimator, allocator, correlator or global config.

## Phase 2 — session and source correctness

The CLI remains an explicit-file report using the established last-valid-snapshot rule. It renders every session present in that snapshot under `Session <id>:` labels, including the footprint section. No session filter or second selector was introduced, so stale-session display is not made possible by this change: a footprint is always shown under the same session label that already governs that snapshot's native figures. Live session isolation remains the TUI's existing responsibility (`buildStatsText`/`formatStats` filter by invoking session).

## Phase 3 — output design

The report already presents per-callID tool lines and MCP rollups; a distinct, clearly labelled supplementary section was chosen over appending values to those lines because footprint values are not allocation addends. Output is deterministic: sessions, local names and MCP names are sorted; duplicate callIDs collapse to the best row; unknown/unavailable values stay explicit. Existing report fields, section ordering, counter uniqueness and `formatSnapshot({})` behaviour are preserved.

## Phase 4 — tests

Added `test/m10-cli-footprint.test.ts` (11 tests): local footprints, MCP separation/naming, unavailable vs missing, failed lifecycle and MCP error result, allocation unavailable/incomplete, native-total invariance, duplicate callID preference, session separation, deterministic ordering, explicit-file CLI exit 0 with footprint lines, and unchanged exit 2 for usage/unreadable input. Fixtures use deterministic footprint records with distinct values (no invented runtime data).

## Phase 5 — genuine runtime validation

Fresh credential-free OpenCode 2.4.2 session (fake provider fixture + **native** semgrep MCP server, `codemode:false`, no Code Mode/proxy) in one session, driven to cleanup:

| Check | Result |
|---|---|
| Local shell call genuinely executed | true (marker observed, `COMPLETED_LIFECYCLE`) |
| MCP call genuinely native (`semgrep_get_supported_languages`) | true; `codemode:false`, `codemodeConfirmed:true`, 0 wrappers |
| CLI report on final snapshot | exit 0, stderr empty |
| Footprint section | `shell ~75 tokens`; MCP `semgrep ~296 tokens` |
| `~` and non-billing statement | present |
| Native totals | `measured output 56`, `allocated 40`, `unallocated 16` — unchanged; footprints not added |
| MCP allocation independence | code-level + deterministic test confirmed footprint shown with `unavailable` allocation |
| Privacy scan (report + 3 JSONL logs, 11 needles) | 0 hits |

An earlier real log (`/home/kd/.smoke/attribution.jsonl`) also produced local footprint lines with exit 0 but contained no MCP rows in its final snapshot; the fresh session above supplies genuine MCP evidence. Both runs are genuine runtime data; the fresh one is the MCP authority.

## Phase 6 — verification

| Gate | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` | **728/728 PASS** (717 prior + 11 M10) |
| Runtime scripts `test/validate-*.sh` (sequential) | **11/11 exit 0** |
| `npm run verify:fresh` | 8/8 PASS |
| `npm run smoke` | 13/13 PASS |
| Existing CLI report tests | PASS (all 717 prior tests, including exact exit-code tests) |
| Genuine runtime CLI validation | PASS (see Phase 5) |
| Privacy scan of changed files and runtime artifacts | 0 credential/payload hits |

## Limitations

- The fresh genuine run's final snapshot status was `INCOMPLETE` (`allocation_incomplete` from trailing no-tool assistant turns); footprint presentation does not depend on finality status.
- The genuine run did not naturally produce an unavailable MCP allocation; independence was verified at code level and by deterministic tests, not observed in that session.
- No real-provider credentials were used; the model was a credential-free fixture.
- The CLI has no session argument; it reports all sessions in the selected file under explicit session labels.
- No commits or pushes were made for M10.
