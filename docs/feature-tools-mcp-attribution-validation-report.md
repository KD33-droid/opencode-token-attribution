# Feature Branch Validation — Tools & MCP Attribution

## 1. Executive summary

Validation was performed on `feature/tools-mcp-attribution` using the branch's actual npm scripts, its 11 credential-free runtime scripts, and controlled genuine OpenCode 2.4.2 workloads (real tool execution, scripted model fixture, isolated config/logs; global config and MCP configs untouched).

- Automated checks all passed: typecheck, **726/726** unit tests, **11/11** runtime validation scripts.
- Genuine local-tool execution produced 5 tool records, 2 estimated footprints, a completed attribution row and a final schema-v2 snapshot.
- Genuine native MCP execution through the branch's local `alpha` fixture produced `mcp_resolved` live identity, `mcp_probable` finalized identity, MCP rollup, estimated footprints and correct live stats (`MCP: alpha_ping ~29`).
- Native Semgrep and Orbit MCP calls executed in a warmed session but ended with `FAILED_LIFECYCLE` and incomplete snapshots; failures are documented, not hidden.
- TUI command palette discovery was observed; dialog capture was unreliable in this harness, so live stats were validated through the same `buildLiveSnapshot → buildStatsText` code path against genuine runtime JSONL.
- Independent auditors found several high/medium static issues at the live/report boundary (cross-channel reconciliation, finalized stale snapshot fallback, prompt-ownership wiring, footprint keying). These were not remediated (per instructions) and are listed with a prioritized plan.

**Verdict: CONDITIONAL PASS** — core local-tool/MCP attribution, footprint estimation, CLI reporting and live stats work in genuine runtime; notable gaps and discrepancies remain.

## 2. Branch and commit details

- Branch: `feature/tools-mcp-attribution`, upstream `origin/feature/tools-mcp-attribution`
- HEAD: `eb5125960a78eab59118d8784fc5600c1f5caf63`
- Upstream equal to HEAD; no divergence at start.
- Working tree at start: only untracked `docs/m13-2-license-and-history-sanitization-report.md`.
- Diff vs `master`: 48 files, 3,713 insertions / 98 deletions (tool/MCP attribution, footprints, live snapshot, prompt aggregation, MCP resolver, TUI, tests and reports).

## 3. Working-tree preservation confirmation

- `docs/m13-2-license-and-history-sanitization-report.md` SHA-256 at baseline and final: `01697d75a31f6940a0763dcf0c3130041a044ffa2c8c95ae491ebc440168aa73`.
- File was never modified, staged, deleted or committed. No project source files were modified by validation; temp artifacts were written only under `/tmp/opencode` and gitignored `.smoke/`.
- No branch switch, merge, rebase, commit, push, global config change or MCP config change occurred.

## 4. Validation commands and results

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | PASS | `tsc --noEmit`, no diagnostics |
| `npm test` | **726/726 PASS, 0 fail** | Unit + integration tests, `node --test test/*.test.ts` |
| 11 × `test/validate-*.sh` (sequential) | **11/11 exit 0** | All `*_PASS` markers; no orphan fake-model servers |
| `node scripts/report.ts <attribution.jsonl>` | PASS | Schema v2 report; local tool and MCP rollup lines |
| `node scripts/harness.ts --attribution … --ledger … --manifest …` | executed | Classifier works but picks first matching record (see §11) |
| Genuine runtime workloads (`opencode run --standalone`, isolated config/HOME/logs) | executed | Local shell, alpha MCP, Semgrep MCP, Orbit MCP; see §§6–10 |

Automated tests and runtime scripts are **automated fixture/runtime-harness checks**; the `opencode run` workloads are **controlled genuine runtime** (real tool/MCP execution, scripted model). No real-provider model session was used.

## 5. Automated test results

Full suite: 726 tests, 726 pass, 0 fail. Notable covered areas from source review: local tool lifecycle (`tools-hook`, `tools-lifecycle`, `tools-multi`), MCP identity/rollups (`mcp-identity`, `mcp-collision`, `mcp-registry`, `rollup-scoped`), cross-channel (`cross-channel-attribution` CC-01…CC-11), live stats (`m7-live-session-stats`, `m7-live-tools-mcp-attribution`, `live-source-selection`, `live-prompt-identity-e2e`), footprints (`m8-footprint-estimation` EST-01…EST-13), correlation (`correlation`, `prompt-aggregation`, `prompt-group`), CLI (`phase5-report-cli`, `milestone6-report-cli-parity`), and harness (`harness.test.ts`).

Runtime scripts validated real shell/MCP/Code Mode/subagent/multi-call/usage-ledger behavior with privacy assertions; all produced their pass markers. `validate-usage-probe.sh` explicitly reports `UNVERIFIED_TYPES` for event types not observed at runtime.

## 6. Local tool attribution results

Controlled runtime `local-shell3` (fake provider, real built-in `shell`, repo cwd so marker wrote successfully):

- Run exit 0; marker file contained `ok` — genuine tool execution confirmed.
- Attribution JSONL: 5 tool records, all `sourceClass: native`; 2 estimated footprints (`combinedTokens` 18 and 69); 2 `COMPLETED_LIFECYCLE` records.
- Final snapshot: `status: final`, 2 measured steps, native outputs `[20, 0]`, 1 tool row.
- CLI: `tool call_smoke_1 (shell) … allocation estimated 20 tokens`.
- Native allocation preserved: 20 allocated / 0 unallocated; footprint values were not added to native totals.

Adversarial `failed-shell` (shell command exits 7): tool still recorded with `COMPLETED_LIFECYCLE`, footer evidence `durable.called.not_executed`, `semanticOutcome: lifecycle_completed_unknown` — see §13.

## 7. MCP-by-MCP test results

Configured servers discovered from global config (read-only): `gitlab-mcp, glab-orbit, firecrawl, logseq, playwright, semgrep, ghidra, crawl4ai, google-search`. No MCP configuration was changed.

| Integration | Result | Evidence |
|---|---|---|
| Branch local fixture `alpha` (controlled MCP server) | **PASS** | `tools/list` + `tools/call ping`; 5 tool records (`mcp_unresolved` early, `mcp_resolved` hook), 2 estimated footprints (7, 29), 2 completed; final snapshot `mcp_probable` rollup `alpha`, 20 allocated; CLI `server alpha … allocated 20` |
| Semgrep (native, copied config unchanged) | **PARTIAL** | First request exposed 0 tools; warmed session exposed 12 tools and executed `semgrep_get_supported_languages`; 4 tool records (`mcp_unresolved`/`mcp_inferred`), 1 estimated footprint (25), all `FAILED_LIFECYCLE`; final snapshot `incomplete`, 0 tool rows, no rollup |
| GLab/Orbit (native, copied config unchanged) | **PARTIAL** | Warmed session exposed 15 tools and executed `glab-orbit_get_graph_schema`; 5 records (`mcp_unresolved`/`mcp_resolved`), 1 estimated footprint (24), `FAILED_LIFECYCLE`; final snapshot `incomplete`, 0 tool rows |
| Context7 | **Not available natively** | Isolated discovery showed only built-ins + `execute`; Context7 is Code Mode-only, not a native MCP tool in this runtime |
| GitLab, Firecrawl, Logseq, Playwright, Ghidra, Crawl4AI, Google Search | **Not runtime-tested** | Configured globally but require credentials/services or are not exposed natively in this harness; no successful native invocation was fabricated |

## 8. Cross-channel reconciliation results

- Runtime records for local and MCP scenarios show the expected duplicate structure: 5 records per callID (`BEFORE_ONLY`, `RUNNING` ×2, `COMPLETED_LIFECYCLE` ×2), with footprints on hook-derived rows.
- `reconcileCrossChannelCalls` is exercised by 11 automated tests (CC-01…CC-11), including differing `assistantMessageID` anchors. No naturally differing-`assistantMessageID` runtime scenario could be forced with the fixture.
- Independent correlation auditor found a high-severity static issue: the live path feeds raw emitted records to `reconcileCrossChannelCalls`, where multiple durable anchors and multiple confirmed hooks cause the guard to skip reconciliation; finalization uses canonical `listCalls()` and works. See §12.

## 9. Live session statistics results

- TUI command palette displayed the `Token Attribution` row in a genuine TUI; dialog capture was unreliable (see §14).
- Programmatic live-stats validation on genuine `tui-read` runtime JSONL (session `ses_feature_tui_live3`, alpha MCP tool):
  ```
  Prompt 1 — 100 tokens
    Tools: None
    MCP: alpha_ping ~29
  Prompt 2 — 0 tokens (-100)
    Tools: None
    MCP: None
  Prompt 3 — 0 tokens (0)
    Tools: None
    MCP: None
  ```
- Session ID matched the intended session; live snapshot built successfully; native deltas computed from measured step inputs; no stale-session data shown.
- Automated session-isolation tests (LIVE-06, `live-source-selection`) passed.

## 10. Footprint estimation results

- Local shell: 2 estimated footprints (18, 69) with `fallback_bytes_over_4_v1`; classification `estimated`.
- Alpha MCP: 2 estimated footprints (7, 29); CLI/live both displayed `~29` from the completed record.
- Semgrep: 1 estimated footprint (25); Orbit: 1 estimated footprint (24).
- Footprints are separate from native buckets: native outputs `[20,0]` and allocations `20/0` unchanged; tests `EST-10`, `M10-06` assert no contamination.
- Dedup/aggregation: live snapshot prefers the footprint-bearing row; harness reported `potentialDuplicates` for repeated callIDs, confirming normal multi-channel duplication.

## 11. Regression and adversarial testing

| Scenario | Result |
|---|---|
| Duplicate tool events | Runtime: 5 records/callID; handled by correlator and formatter; harness flags duplicates |
| Failed tool call (`exit 7`) | Recorded, but semanticOutcome wrong — §13 |
| Missing event fields | Unit tests (`tools-hook`, `collect-allowlist`, adversarial fixture) pass |
| Unknown MCP identities | Semgrep/Orbit early records `mcp_unresolved`; withheld from estimates as designed |
| Late/incomplete lifecycle | Semgrep/Orbit ended `FAILED_LIFECYCLE`; final snapshot incomplete, no fabricated attribution |
| Multiple prompts in a session | Live stats showed 3 prompt lines with correct deltas |
| Cross-channel duplicates | Unit tests pass; live-path limitation from §8 |
| Session cleanup | Final snapshots and cleanup records present for local and alpha scenarios |
| Empty attribution | Unit tests pass; failed exposure scenarios showed empty MCP results honestly |

## 12. Independent audit findings (reconciled)

- **Correlation auditor:** F1 (high, code-reviewed) live cross-channel reconciliation ineffective with realistic record multiplicity; F2 (medium) `reason` dropped by live reader disables finalize-flush guard; F3/F4 (medium) unattributed binding bases and prompt-ownership grouping are not wired into production reporting; F5/F6 (low) first-wins duplicate step and live tie-break risks. No runtime confirmation of these; treat as static findings.
- **MCP auditor:** A2 (medium) `mcp_unresolved` safeguard present live but not final; B1/B2 (medium) confirmed Code-Mode MCP `mcpResolved` exception untested and missing at finalization; C1 (medium, unverified) footprint parts keyed by bare callID; C2/C4 (documented/source-only) stale identity and source-text-only plugin assertions.
- **Testing auditor:** broad unit coverage; systemic gap is no automated bridge from real JSONL/TUI into `buildLiveSnapshot`/`buildStatsText`; harness only 2 of 7 classification branches covered; runtime scripts are outside `npm test`.
- **Reporting auditor:** F1/F4 (medium/high) source selection scores any session record and finalized fallback is globally last-wins (stale snapshot risk); F9/F11 (medium) CLI allocation-share and TUI footprint share the `~` grammar without labeling which quantity; F10 (medium) unused `prompt-aggregation.ts` has divergent semantics; stale docs (F6/F8).

Reconciliation: auditors agree the main risks are at the live/report boundary, not in the estimator or native accounting. No conflicting findings required override.

## 13. Bugs or discrepancies discovered

1. **Failed tool execution reported as completed lifecycle** — `failed-shell`: `exit 7`, evidence `durable.called.not_executed`, yet `lifecycle: COMPLETED_LIFECYCLE`, `semanticOutcome: lifecycle_completed_unknown`, allocated 20. Severity: medium. Components: durable/hook semantic projection, correlator lifecycle.
2. **Native Semgrep/Orbit incomplete final attribution** — tool executed and MCP identity resolved, but `FAILED_LIFECYCLE` and no finalized tool row/rollup. Severity: medium. Components: lifecycle completion under `opencode run` cleanup; possibly same family as #1.
3. **Live cross-channel reconciliation guard** (static, high) — multiple confirmed hooks/anchors skip reconciliation. Severity: high if reproduced; not runtime-confirmed.
4. **Finalized fallback stale-session selection** (static, medium/high) — `selectLatestSnapshot` is not session-aware.
5. **Prompt ownership/grouping not production-wired** (static, medium) — `aggregateAttributionByPrompt`/`groupStepsByPrompt` unused by `formatStats`.
6. **Footprint keying by bare callID** (static, medium, unverified) — cross-session collision risk.
7. **Harness classify() first-match pessimism** — local-shell manifest classified `EXECUTED_BUT_INCOMPLETE` because first matching record was `BEFORE_ONLY` despite a later completed record. Severity: low (test tooling, not attribution).

## 14. Limitations and untested areas

- No real-provider model session; all workloads used a credential-free scripted model fixture.
- TUI dialog capture failed: command palette showed the command, but dialog output was not reliably captured; live stats validated via code path against real JSONL instead.
- Semgrep/Orbit final attribution incomplete; root cause not investigated (no remediation authorized).
- Credentialed/remote MCP servers and Context7 native dispatch untested.
- Auditor findings F1–F6 etc. are code-reviewed only; no adversarial runtime reproduction.
- Unverified runtime event types listed by `validate-usage-probe.sh`.
- `docs/m13-2-license-and-history-sanitization-report.md` is from another branch line and claims MIT metadata absent here; preserved untouched, not treated as branch documentation.

## 15. Evidence references

- Runtime artifacts: `/tmp/opencode/feature-validation/{local-shell3,failed-shell,mcp-alpha,mcp-semgrep2,mcp-orbit2,tui-read}/logs/*.jsonl`
- Command outputs: `/tmp/opencode/branch-validate-*.log`
- Branch sources of record: `plugins/token-attribution-correlator/index.ts`, `src/report/live-snapshot.ts`, `src/report/format-snapshot.ts`, `src/mcp/resolver.ts`, `src/correlation/correlator.ts`, `src/tools/cross-channel.ts`, `scripts/harness.ts`
- Auditor reports are in this session's subagent outputs; no files were written by auditors.

## 16. Prioritized remediation plan (not executed)

1. Fix failed-execution semantics so `exit != 0` is not recorded as `COMPLETED_LIFECYCLE` with `durable.success`; add runtime regression.
2. Make live cross-channel reconciliation work with multiple anchors/hooks, or document the live limitation prominently.
3. Make finalized snapshot fallback session-aware (or bind selection to invoking session) to remove stale-session risk.
4. Carry `reason` into live tool records so the finalize-flush guard works live.
5. Wire prompt ownership/unattributed grouping into displayed stats, or remove/mark production-dead code.
6. Key footprint parts by `(sessionID, callID)`.
7. Label `~` values by source (allocation share vs footprint) in CLI and TUI.
8. Add automated bridge tests from real emitted JSONL into live snapshot/stats and expand harness branch coverage.

## 17. Overall verdict

**CONDITIONAL PASS.** Core local-tool and MCP attribution, footprint estimation, CLI reporting and live statistics work in genuine controlled runtime; automated checks are green. The listed discrepancies and static high/medium findings prevent an unconditional PASS.
