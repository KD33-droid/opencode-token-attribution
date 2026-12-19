# M14 — Attribution Integrity Remediation Implementation Report

## 1. Executive summary

All six authorized M14 workstreams were implemented as isolated commits on `feature/tools-mcp-attribution`, followed by two corrective commits that resolved confirmed defects found by independent post-implementation reviews. No branch switch, merge, rebase, push, release, global config change or MCP config change occurred. No dependency was added.

Final state: typecheck PASS, **750/750 tests PASS**, **11/11 runtime scripts PASS**. Controlled genuine runtime (scripted model + real OpenCode tool/MCP execution) confirmed session-scoped CLI selection, labelled footprint/allocation-share output, and live stats. Native accounting, allocation conservation, schema v2, privacy boundaries and fail-closed reconciliation remain intact.

**Final verdict: CONDITIONAL PASS.** All critical workstream criteria are verified; remaining limitations are documented below.

## 2. Workstreams and commits

| Workstream | Commit | Files |
|---|---|---|
| A — Session-scoped finalized selector (also fixes Semgrep/Orbit shadowing, finding #7) | `2c79b77 fix: scope finalized snapshot selection to invoking session` | `src/report/select-snapshot.ts`, `src/report/stats-command.ts`, `scripts/report.ts`, `test/m14-session-selection.test.ts` |
| B — Live cross-channel canonicalization | `8117c85 fix: canonicalize live records before cross-channel reconciliation` | `src/report/live-snapshot.ts`, `test/m14-live-reconciliation.test.ts` |
| C — Prompt ownership display wiring | `6d7410c fix: display prompt ownership in live stats` | `src/report/format-snapshot.ts`, `src/report/prompt-aggregation.ts`, `test/live-prompt-identity-e2e.test.ts`, `test/prompt-ownership-and-presentation.test.ts`, `test/m14-prompt-ownership-display.test.ts` |
| D — Footprint key `(sessionID, callID)` | `e33e352 fix: scope footprint parts to session and call identity` | `plugins/token-attribution-correlator/index.ts`, `src/estimation/footprint.ts`, `src/estimation/index.ts`, `test/m8-footprint-estimation.test.ts`, `test/m14-footprint-identity.test.ts` |
| E — Basis labels + separate CLI footprint field | `f18cbcf feat: label estimate basis and separate CLI footprint field` | `src/report/format-snapshot.ts`, `README.md`, `docs/output-guide.md`, `test/m14-estimation-basis.test.ts`, `test/m7-live-tools-mcp-attribution.test.ts`, `test/m14-prompt-ownership-display.test.ts` |
| F — Lifecycle reclassification (docs/tests only; no semantics change) | `1dfc109 docs: clarify lifecycle failure-signal limits` | `src/tools/correlator.ts` (evidence label rename), `docs/api-verification.md`, `test/tools-lifecycle.test.ts` |
| Corrective 1 — review findings on basis/selection | `fdc6634 fix: address M14 review findings on estimate basis and selection` | formatter, selector, docs, tests |
| Corrective 2 — ambiguity safeguards | `12bd408 fix: preserve ambiguity safeguards in footprint display and selection` | formatter, selector, docs, tests |

### Implementation details

- **A:** Added pure `selectLatestSnapshotForSession()` preferring latest FINAL snapshot with session display data, then any estimated snapshot, then session match, then global last-wins. `buildStatsText` uses it for fallback; CLI gained optional `[sessionID]` with default behavior unchanged.
- **B:** `liveTools()` collapses emitted full-state rows by native triple `(sessionID, assistantMessageID, callID)` before `reconcileCrossChannelCalls`; reconciler guard and fail-closed behavior unchanged.
- **C:** `formatStats` groups steps with `groupStepsByPrompt`, renders one line per owned prompt and a labelled `Unattributed steps` section, reusing `promptInput`/`estimatedUsage` rather than the divergent aggregation helper. Native input is summed per group; deltas remain native-only.
- **D:** Added `footprintKey(sessionID, callID)` (NUL separator) and applied it to both hook writes and finalization; full triple deliberately excluded so cross-channel hook→durable transfer still works.
- **E:** `~N (footprint)` / `~N (allocation share)` in `/ta-stats`; CLI tool lines keep allocation share and add an independent `footprint estimated N tokens (byte-proxy footprint)` field; rollups labelled `estimated allocation share`; CLI legend defines both basis labels.
- **F:** No lifecycle semantics change. Evidence label `durable.called.not_executed` → `durable.called.executed_false`; docs state no content-free exit-code signal exists; test proves `executed:false` does not assert failure.

## 3. Tests performed and results

| Check | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` | **750/750 PASS, 0 fail** (baseline 726 + 24 M14 tests) |
| `test/validate-*.sh` (11 scripts, sequential, final run) | 11/11 exit 0 |
| `npm run verify:fresh` / `npm run smoke` | **Not applicable** — this branch's `package.json` exposes only `typecheck`, `test`, `report`; scripts not added (scope: no feature expansion) |
| `scripts/harness.ts` | Executed against genuine runtime JSONL; reports `potentialDuplicates: 2` and first-match pessimism (known harness limitation) |
| Privacy scan of new output/code | No raw payload content; fixed labels + integers only |

New tests cover: session shadowing, same-session last-wins, footprint-only final selection, two-generation incomplete shadowing, CLI default vs session-scoped output, live 5-record reconciliation, fail-closed ambiguity, prompt grouping/unattributed/legacy numbering, footprint keying, mixed-basis separation, ambiguous MCP withholding, and `executed:false` neutrality.

## 4. Runtime evidence

Fresh controlled sessions were driven with the feature-branch plugin path, isolated config/HOME/logs, a credential-free fake model, and real OpenCode tool execution:

- Local shell: 5 tool records, 2 estimated footprints; final snapshot with tool row; CLI:
  `tool call_smoke_1 (shell) … allocation estimated 20 tokens (allocation share) footprint estimated 69 tokens (byte-proxy footprint)`.
- Native `alpha` MCP fixture: 5 tool records, identities `mcp_unresolved` → `mcp_resolved` live / `mcp_probable` finalized; CLI shows both allocation share (20) and footprint (29) plus MCP rollup; programmatic live stats show `MCP: alpha ~29 (footprint)` with correct session and native input 100.
- Two-generation Semgrep/Orbit evidence from the validation phase was reused read-only; session-scoped selector now prefers the earlier `final` snapshot with tool row and rollup.

These are **controlled runtime** (scripted model, genuine tool/MCP execution), not real-provider validation.

## 5. Independent review findings

Three read-only reviewers audited the six commits (correctness, privacy/accounting, reporting) and one reviewed the corrective commits. Confirmed issues and resolution:

- Mixed-basis sums labelled as one basis → fixed (separate sums by basis, keyed `name\u0000basis`).
- TUI dropped valid footprints when allocation unavailable → fixed (allocation gate removed; allocation tokens still gated).
- Unavailable allocations mislabelled `allocation share` → fixed on tool lines and rollups.
- Selector preferred later incomplete snapshot over earlier final → fixed (FINAL tier).
- Ambiguous MCP with footprint became visible → fixed (`mcp_unresolved`/`unknown_tool_failed` withheld).
- Stale doc examples/live claims and CLI legend gaps → fixed.
- `at` sort added but inert on production data (steps carry no `at`) — acknowledged limitation, not a defect.

All seven privacy/accounting invariants held throughout: native usage untouched, conservation unchanged, footprints never billed, no raw payload output, no new dependencies/config changes, schema v2 preserved, fail-closed reconciliation intact.

## 6. Remaining limitations / unresolved issues

- No real-provider validation; no genuine TUI dialog capture (programmatic live-stats path validated instead).
- Stale same-session snapshots remain possible: no `runID`/instance marker separates generations; disclosed in plan.
- Live footprint reattachment still keyed by bare `callID`; cross-session risk addressed, within-session same-callID reuse remains an optional follow-up.
- Harness `classify()` uses first matching record and can label an ultimately completed call `EXECUTED_BUT_INCOMPLETE`.
- Protected validation report still cites the old evidence label and pre-remediation findings; it was deliberately not modified.
- `npm run verify:fresh` and `npm run smoke` do not exist on this branch.
- macOS/Windows remain unverified.

## 7. Publication readiness

**CONDITIONAL PASS.** Engineering remediation is complete and verified against the plan's acceptance criteria. Publication remains conditional on owner decisions and the documented limitations (real-provider validation, platform evidence, protected-report erratum, and eventually a coordinated remote-history strategy).

## 8. Confirmations

- Branch: `feature/tools-mcp-attribution`, HEAD `12bd408`, ahead of `origin/feature/tools-mcp-attribution` by 8 commits.
- Working tree: clean except three pre-existing untracked docs.
- Protected hashes unchanged: M13.2 report `01697d75…`, validation report `f1ac7fe7…`, M14 plan `58f4159e…`.
- **No push, publish, release, branch switch, merge, rebase, global config change or MCP config change occurred.**
