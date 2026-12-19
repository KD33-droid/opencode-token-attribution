# M14 — Attribution Integrity Remediation Plan

## 1. Executive summary

This is a planning-only deliverable based on the completed validation of `feature/tools-mcp-attribution` (HEAD `eb51259`, CONDITIONAL PASS). No implementation, test changes, commits, pushes, branch changes, config changes or MCP changes were made.

The seven outstanding findings reconcile into **six code remediation units plus one documentation correction**:

1. **Session-aware finalized selection** (P0 #2) — add a session-scoped sibling selector and use it for `/ta-stats` fallback; keep CLI default last-wins.
2. **Live cross-channel canonicalization** (P0 #1) — dedupe emitted lifecycle snapshots before `reconcileCrossChannelCalls` in the live path; keep the reconciler's fail-closed guard.
3. **Prompt ownership display wiring** (P0 #3) — group steps by prompt in `formatStats` and label explicitly unbound steps; do not reuse divergent aggregation math.
4. **Footprint keying** (P1 #4) — key transient footprint parts by `(sessionID, callID)`, not bare `callID`, preserving hook→durable transfer.
5. **CLI/TUI `~` basis disclosure** (P1 #5) — label whether `~` denotes a byte-proxy footprint or an allocation share; add the footprint as a separate CLI field, never folded into conservation.
6. **Semgrep/Orbit "missing finalized rows"** (P1 #7) — primarily a **selection/reporting artifact**: an earlier `final` snapshot with tool row and rollup exists in the same JSONL, but global last-wins selects a later tool-less `incomplete` snapshot. Fixed by unit 1 plus a separate documentation correction.
7. **Failed shell `COMPLETED_LIFECYCLE`** (P1 #6) — **misdiagnosed**: OpenCode's pinned hook/event contract provides no content-free non-zero-exit signal; `executed:false` occurs on successful calls too. Do **not** change lifecycle semantics. Recommend evidence-label rename and documentation/test clarification only. Strict lifecycle fix is **blocked** until a pinned signal exists.

Recommended sequencing: P0 units 1–3 first (separate commits), then P1 units 4–5, then the documentation correction; unit 6 is covered by unit 1. Each unit is isolatable into a separate commit. No new dependencies are justified.

## 2. Detailed root causes, locations, tests and designs

### P0-1 — Session-aware finalized fallback (finding #2)

**Root cause.** `buildStatsText` falls back to `selectLatestSnapshot(raw)` (`src/report/stats-command.ts:73-84`), which is purely file-order last-wins (`src/report/select-snapshot.ts:30-49`, assignment `:46`) and has no session parameter. The only session filter is downstream in `formatStats` (`src/report/format-snapshot.ts:457-461`). A later snapshot for another session therefore shadows an earlier valid snapshot for the invoking session, producing "No completed prompts for this session yet" despite available data. The TUI amplifies this when `selectLiveSource(...) ?? loaded[0]` (`tui/index.ts:130`) picks a stale candidate and `buildLiveSnapshot` returns `undefined` (`src/report/live-snapshot.ts:211-222`).

**Affected files.** `src/report/select-snapshot.ts`, `src/report/stats-command.ts`; optionally `plugins/token-attribution-correlator/tui/index.ts` for candidacy hardening (separate sub-fix: `live-source.ts:20-45` scores any session-bearing record).

**Existing tests.** `test/milestone6-select-snapshot.test.ts` M6-05 pins default last-wins; M6-06/07 ordering/malformed. `test/milestone6-command-stats.test.ts` M6-19…M6-23; `test/milestone6-tui-stats.test.ts` M6-TUI-03/09/10; `test/m7-live-session-stats.test.ts` LIVE-01/06/08/09; `test/phase5-report-cli.test.ts` CLI default selection.

**Missing tests.** (a) `[snapshot X with step, later snapshot Y]` + invoke X → X figures shown, no Y data; (b) two X snapshots → later X wins; (c) no X snapshot → current honest `delivered` + "No completed prompts" preserved; (d) TUI-level stale/cross-session fallback; (e) CLI default output byte-identical.

**Smallest fix.** Add pure `selectLatestSnapshotForSession(text, sessionID)`: prefer last snapshot with a `measuredSteps[*].sessionID === sessionID` match; if none, fall back to current global last-wins. Change only the fallback call in `buildStatsText` to use it. Leave `selectLatestSnapshot`, `scripts/report.ts`, `formatStats`, allocator and schema untouched. A separate follow-up can make `live-source.ts` require a measured step before scoring.

**Risks/dependencies.** Must preserve M6-05/M6-20/M6-22 and M6-TUI-09. Live path is unaffected when `liveSnapshot` is defined (M6-21 read-once). Stale same-session snapshots remain possible; a `runID`/instance marker is a larger, separate change.

**Acceptance.** X-shadowed-by-Y case renders X; default CLI unchanged; all existing tests green; no schema/config/privacy change.

**Commit isolatability.** Yes — two production files plus focused tests.

### P0-2 — Live cross-channel reconciliation under realistic multiplicity (finding #1)

**Root cause.** `reconcileCrossChannelCalls` is designed for canonical inputs (one record per native triple) but `liveTools()` feeds it raw emitted lifecycle snapshots. One call emits `BEFORE_ONLY`, `RUNNING` ×2, `COMPLETED_LIFECYCLE` ×2 (`plugins/token-attribution-correlator/index.ts:187-212,260-284,380,404`; `src/tools/correlator.ts:463-487`). The reconciler's guard requires exactly one durable anchor and exactly one confirmed hook (`src/tools/cross-channel.ts:57-66`); with ≥2 of each it skips reconciliation. The durable record then lacks `codemodeConfirmed`, becomes ineligible (`src/report/live-snapshot.ts:244-252`), and `/ta-stats` shows `None` despite activity. Finalization works because it passes canonical `listCalls()` (`plugins/...:409`).

**Affected files.** `src/report/live-snapshot.ts` (primary), optionally `src/tools/cross-channel.ts` for a shared helper.

**Existing tests.** `test/cross-channel-attribution.test.ts` CC-01…CC-11; `test/m7-live-tools-mcp-attribution.test.ts` LT-MCP-01 (only 2 records); `test/m7-live-session-stats.test.ts` LIVE-10 (same 2-record case).

**Missing tests.** (a) Red test with 5 emitted rows, two durable anchors and two hook-confirmed rows with a differing `assistantMessageID`, asserting one estimated `toolCall` and non-`None` stats; (b) live/finalization parity for the same logical call; (c) guard preservation for CC-03/CC-09 ambiguity; (d) two genuinely distinct calls sharing callID must not merge.

**Smallest fix.** In `liveTools()` (`src/report/live-snapshot.ts:173-204`), dedupe by native key `(sessionID, assistantMessageID, callID)`, keeping the last-emitted (most complete) full-state record, then pass the canonical set to reconciliation. Do **not** loosen the reconciler guard. Footprint reattachment by callID remains as-is (separate P1-4).

**Risks/dependencies.** Relies on append order = increasing completeness (true for `snapshotCall`). Must not promote facts from conflicting hooks. No allocator, native accounting or privacy change.

**Acceptance.** 5-record fixture yields one estimated row and correct `Tools:`/`MCP:` output; CC-01…CC-11 unchanged; finalization output byte-identical.

**Commit isolatability.** Yes — `live-snapshot.ts` + tests.

### P0-3 — Prompt ownership wired into display (finding #3)

**Root cause.** Ownership is computed (`src/correlation/correlator.ts:181-193,249-303`) and propagated (`src/report/snapshot.ts:408-410,432-437`; `src/report/live-snapshot.ts:91-95,111-113,273-275,294-296`), but `formatStats` (`src/report/format-snapshot.ts:452-480`) numbers steps by index and never reads `promptKey`/`promptBasis`. `groupStepsByPrompt` (`src/report/prompt-group.ts:20-50`) and `aggregateAttributionByPrompt` (`src/report/prompt-aggregation.ts:67-149`) have no production importer. Tests explicitly lock the current behavior (`test/live-prompt-identity-e2e.test.ts:63-66`; `test/prompt-ownership-and-presentation.test.ts:188-208,227-233`).

**Affected files.** `src/report/format-snapshot.ts`; small shared export from `src/report/prompt-aggregation.ts` for `unattributedBasis`; tests `prompt-ownership-and-presentation.test.ts`, `live-prompt-identity-e2e.test.ts`.

**Existing tests.** `prompt-aggregation.test.ts` (10 cases), `prompt-group.test.ts` (3), `prompt-ownership-and-presentation.test.ts`, `live-prompt-identity-e2e.test.ts`, `phase4c-replay-correlation.test.ts`.

**Missing tests.** (a) Two steps sharing promptKey → one `Prompt N` with combined native input and tool/MCP figures; (b) explicitly unbound step → labeled unattributed section, not numbered prompt; (c) legacy bare `promptKey:null` keeps historical numbering; (d) live E2E through `formatStats`; (e) low-confidence/degraded policy explicitly locked.

**Smallest fix.** In `formatStats`, group the session's steps with `groupStepsByPrompt` (map `unattributed` via shared basis helper), render one line per owned prompt and a labeled unattributed section, reusing `promptInput` and `estimatedUsage` so numeric semantics match the existing display. **Do not** reuse `aggregateAttributionByPrompt` for numbers: it sums footprints only and classifies MCP by `serverKey` (`prompt-aggregation.ts:119-129`), diverging from `estimatedUsage` (`format-snapshot.ts:414-431`). Delta remains based on native input only.

**Risks/dependencies.** User-visible text changes; tests encoding old numbering must be updated (not weakened). Divergent helper semantics must not leak. No estimator/allocator change.

**Acceptance.** Owned grouping and unbound labeling correct; tool/MCP values remain estimated/unavailable honest; native input/delta values unchanged; full suite green.

**Commit isolatability.** Yes — formatter + tests; no overlap with P0-2.

### P1-1 — Footprint identity/keying (finding #4)

**Root cause.** Plugin transient map keyed by bare `callID` (`plugins/token-attribution-correlator/index.ts:120-127`), while correlator identity is the triple (`src/tools/correlator.ts:181-184,465`). Cross-session/multi-step callID reuse overwrites parts; finalization at `:409-414` can attach another call's estimate. Cross-channel grouping is `(sessionID, callID)` (`src/tools/cross-channel.ts:22-24`), so hook/durable messageID mismatch requires avoiding the full triple.

**Affected files.** `plugins/token-attribution-correlator/index.ts`; `test/m8-footprint-estimation.test.ts` EST-13 pins the old expression.

**Existing tests.** EST-06/07/09/10/11/12/13; CC-01/CC-09/CC-11; `tools-lifecycle.test.ts:329-339`.

**Missing tests.** Pure key test (same callID, different session → different keys; same session+callID, different messageID → same key); runtime/replay two-session final snapshots with no footprint crossover; updated EST-13.

**Smallest fix.** Add `footprintKey(sessionID, callID)` with NUL separator, use it in the two hook writes and finalize reattachment, hoist duplicate lookup. Keep `(sessionID, callID)` — not the triple — to preserve cross-channel transfer. Optional follow-up: key `live-snapshot.ts:175-181` by its `toolLike` triple for within-session reuse.

**Risks/dependencies.** CC-01/CC-09/CC-11 must stay green; EST-13 source assertion must be revised; no native/privacy change.

**Acceptance.** Two sessions sharing callID yield distinct footprints; hook/durable mismatch still carries the completed footprint; full suite and runtime scripts green.

**Commit isolatability.** Yes.

### P1-2 — Failed-call lifecycle semantics (finding #6)

**Reconciled root cause.** This is **not a correlator defect**. Pinned OpenCode 2.4.2 behavior sends `execute.after.status:"completed"` and `session.tool.success` even for non-zero shell exit (`test/validate-phase3d-gate1.sh:100-103`; `docs/gate1-agent-a-evidence.md:131`). `executed:false` appears on successful calls too, so `durable.called.not_executed` (`src/tools/correlator.ts:850`) is a misleading evidence label, not a failure signal. The projector intentionally allowlists only `status` and `executed` (`src/tools/hook.ts:73-78`; `src/collect/allowlist.ts:51-53`); no exit code or error body can reach the correlator without violating privacy boundaries. `recompute()` mapping completed→`COMPLETED_LIFECYCLE` is deliberate (`src/tools/types.ts:24-28`; `test/tools-lifecycle.test.ts:91-102`).

**Affected files.** `src/tools/correlator.ts:850` (evidence label only), validation report doc, optional test clarification.

**Existing tests.** `tools-lifecycle.test.ts:60-102,104-156`; `tools-hook.test.ts:102-161`; `collect-allowlist.test.ts:52`; `validate-phase3d-gate1.sh:99-108`.

**Missing tests.** (a) successful call with `executed:false` must not be labeled failed; (b) deterministic failed-shell replay pins current honest semantics (`lifecycle_completed_unknown`, allocation 20/0, empty finality reasons); (c) evidence code no longer implies "not executed" if renamed.

**Smallest fix.** Documentation/test-only: reclassify the finding, optionally rename evidence to `durable.called.executed_false`. **Do not** change lifecycle semantics. Strict "exit != 0 → FAILED_LIFECYCLE" is **blocked** without a pinned content-free signal.

**Risks/dependencies.** Changing lifecycle would break gate1 probe, many tests and privacy contract; misclassify successful calls.

**Acceptance.** All tests/scripts green; explicit test proves `executed:false` never flips lifecycle; report wording corrected; no fabricated failure.

**Commit isolatability.** Yes (doc/test/optional string).

### P1-3 — CLI/TUI `~` basis consistency (finding #5)

**Root cause.** CLI tool lines show `allocation.row.allocated` without `~` (`src/report/format-snapshot.ts:118-134`); CLI rollups show `allocated N (estimated)` (`:275-301`); TUI `estimatedUsage` prefers `footprint.combinedTokens` and renders bare `name ~N` (`:404-443`). Same input yields CLI `20` vs TUI `~29` (verified in genuine logs). Docs still define `~` as allocation share (`README.md:25-26,57-58`; `docs/output-guide.md:171-179`). The TUI also drops footprints when allocation is not estimated (`:414`).

**Affected files.** `src/report/format-snapshot.ts`, `README.md`, `docs/output-guide.md`, formatter/TUI tests.

**Existing tests.** `phase5-format-snapshot.test.ts` (no exact numeric source assertion), `milestone6-format-stats.test.ts` M6-10/12/14, `m8-footprint-estimation.test.ts` EST-07…EST-12, many bare-`~N` assertions.

**Missing tests.** Basis-label test for share 20 / footprint 25 on same row; CLI exact-value test; legacy fallback test; unavailable-allocation + estimated-footprint test; determinism extension; doc-contract check.

**Smallest fix.** Shared `displayEstimate(rawCall) → {share, footprint, basis}` helper. CLI: keep conservation share as `allocation estimated N tokens (allocation share)` and add a separate `footprint estimated N tokens` field when present — never fold into conservation. TUI: render `~N (footprint)` or `~N (allocation share)`. Update docs. No math change.

**Risks/dependencies.** Determinism (derive only from existing values), substring-regex test churn, privacy (integers + fixed labels only).

**Acceptance.** Both bases labeled; no bare `~N`; native/conservation unchanged; docs match output; full suite green.

**Commit isolatability.** Yes — formatter/docs/tests.

### P1-4 — Semgrep/Orbit finalized rows (finding #7)

**Reconciled root cause.** Genuine runtime logs contain two plugin lifetimes in one JSONL: run 1 produced `status: final` snapshots with a tool row, estimated allocation 20 and MCP rollup; run 2 (resumed session, no tool calls) produced a tool-less `status: incomplete` snapshot from assistant-message fallback. Global last-wins selects the latter. Evidence: `/tmp/opencode/feature-validation/{mcp-semgrep2,mcp-orbit2}/logs/attribution.jsonl` (2 setup, 2 cleanup, 2 snapshots, 1 rollup). `FAILED_LIFECYCLE` is **not** the cause — run-1 rows still had estimated allocation and rollups. `selectLatestSnapshot` (`src/report/select-snapshot.ts:30-48`) is the reporting cause; `inspectAssistantMessages` + empty `finalCalls` (`plugins/...:298-342,399-593`) legitimately produce the tool-less snapshot.

**Affected files.** Same selector surface as P0-1; `scripts/report.ts` optional session argument; validation report doc (separate commit).

**Existing tests.** M6-05/06/07, phase5 CLI, CC-11, EST-13, LT-MCP-07. No multi-generation/session-scoped test.

**Missing tests.** Two-generation fixture with default last-wins vs session-scoped selection; CLI with optional session ID prints the final tool row/rollup; fallback-only steps produce honest incomplete snapshot with no fabricated rows; `FAILED_LIFECYCLE` with confirmed hook still yields estimated row; deterministic fixture replacing `/tmp` evidence.

**Smallest fix.** Covered by P0-1: session-scoped selector prefers latest snapshot with the session **and** an estimated tool row/rollup; fall back to session match, then global last-wins. Add optional CLI session arg (opt-in; default unchanged). Correct the validation report wording in a separate doc-only change (owner authorization required).

**Risks/dependencies.** Never merge snapshots; prior-run estimates must not attach to current prompts (assert stepKey separation). Stale same-session runs remain a known limitation.

**Acceptance.** `report <file> <session>` prints `Status: FINAL` with the tool row and rollup; default report unchanged; no invented tokens; full suite green.

**Commit isolatability.** Code with P0-1; doc correction separate.

## 3. Implementation sequencing

1. **Commit A (P0-1 + P1-4 code):** session-aware selector, `buildStatsText` fallback, optional CLI session argument, tests for shadowing/two-generation. Highest value, no attribution changes.
2. **Commit B (P0-2):** live emitted-call canonicalization before reconciliation, 5-record red test, CC suite unchanged.
3. **Commit C (P0-3):** ownership grouping in `formatStats`, update tests that encoded old numbering, add unbound labeling.
4. **Commit D (P1-1):** footprint key `(sessionID, callID)`, update EST-13, cross-session regression.
5. **Commit E (P1-3):** CLI/TUI basis labels and docs.
6. **Commit F (P1-2 doc/test only):** reclassify failed-shell finding, optional evidence-label rename, add success-with-`executed:false` test.
7. **Commit G (doc-only, separate):** correct validation report §§7/13/14/16 wording for Semgrep/Orbit and failed shell — only with owner approval because the report is an untracked preserved artifact.

No commit should be created without explicit authorization. Do not include the two untracked docs in code commits.

## 4. Dependency map

| Unit | Depends on | Blocks |
|---|---|---|
| A selector | none | P1-4 (#7) |
| B cross-channel | none | none |
| C ownership | A not required, but final display after A is clearer | none |
| D footprint key | B's dedupe semantics (do not bundle) | none |
| E `~` labels | A/C display choices should be settled first | none |
| F failed-shell | none | none |
| G doc correction | A/F verified | publication review |

No external package, schema migration, config change or MCP change is required for any unit.

## 5. Risk analysis

- **Highest risk:** P0-3 changes user-visible prompt numbering and requires updating tests that currently assert the old behavior; must not weaken privacy or attribution assertions.
- **Medium risk:** A/G selector behavior must remain opt-in for CLI default to preserve M6-05 and phase5 CLI contracts.
- **Medium risk:** B must preserve fail-closed reconciliation (CC-03/CC-09); never guess identity from ambiguous hooks.
- **Medium risk:** D must keep `(sessionID, callID)` keying — full-triple keying breaks cross-channel footprint transfer.
- **Low risk:** E is formatter/docs-only but must preserve byte-for-byte determinism.
- **Blocked:** strict exit-code lifecycle fix — no pinned content-free signal; would violate projection/privacy boundary.

## 6. Acceptance criteria (global)

- `npm run typecheck` PASS; `npm test` PASS at or above baseline 726 (plus new tests); 11 runtime scripts PASS.
- Native input/deltas, allocation conservation, schema v2 compatibility and privacy guarantees unchanged.
- No raw prompts, arguments, results, credentials or sensitive paths introduced into output.
- Session isolation preserved; no stale/cross-session figures presented as current without explicit session selection.
- Footprints remain supplementary estimates, never billed/native tokens.
- No global config, MCP config, branch, commit or push changes during implementation unless explicitly authorized.

## 7. Proposed verification strategy

For each commit: focused tests first, then full `npm test`, `npm run typecheck`, and all 11 `test/validate-*.sh` scripts sequentially. For A/B/D, rerun the controlled genuine-runtime scenarios under `/tmp/opencode/feature-validation/{local-shell3,mcp-alpha,mcp-semgrep2,mcp-orbit2,tui-read}` (read-only) and, where a new runtime behavior is claimed, create fresh isolated sessions with the feature-branch plugin path — never label fixture output as genuine runtime. For C/E, add formatter-level parity tests and inspect CLI/TUI output for the same deterministic fixture. For F, rerun `validate-phase3d-gate1.sh`. Use independent read-only reviewers after implementation to reconcile regressions.

## 8. Scope exclusions

- No estimator redesign, no allocation redesign, no native accounting changes.
- No CLI report redesign beyond basis labeling and opt-in session selection.
- No npm publishing, releases, CI changes, cross-platform work or global/MCP config changes.
- No branch switch, merge, rebase, commit or push during this planning phase.
- No modification of `docs/m13-2-license-and-history-sanitization-report.md` (baseline SHA-256 `01697d75…`) or `docs/feature-tools-mcp-attribution-validation-report.md` (baseline SHA-256 `f1ac7fe7…`) during this phase.

## 9. Recommended execution plan

Proceed in commit order A → B → C → D → E → F, with G only after owner approval. Treat #6 and #7 as documentation/reclassification items backed by tests, not as attribution semantics changes. Do not start implementation until the owner explicitly authorizes it.

## 10. Concise summary

Six defensible code/doc units are ready: session-aware finalized selection (also fixes the Semgrep/Orbit reporting artifact), live cross-channel canonicalization, prompt-ownership display wiring, footprint keying, CLI/TUI `~` basis labeling, and a doc/test-only reclassification of the failed-shell finding. Each is isolatable, needs no new dependencies, and can be verified against the existing 726-test baseline plus 11 runtime scripts. Awaiting authorization before any implementation.
