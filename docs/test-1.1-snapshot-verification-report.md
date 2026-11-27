# Test 1.1 — Post-Session Snapshot Recovery & Attribution Verification

**Verdict: NOT EXECUTED (finalized-snapshot verification could not be performed)**

The original Test 1 session never finalized its attribution snapshot: it went idle with outcome `interrupted` at 15:55:23 IST on 27 Nov 2026, before the correlator's cleanup/finalization flush could run. No finalized attribution snapshot for Test 1 exists in any attribution log. Substantial **raw collector evidence** for the Test 1 workload was located and is documented below, but none of it constitutes a finalized attribution snapshot, and no missing records were invented or reconstructed. This is a session-lifecycle limitation, **not** an attribution defect.

---

## Test objective

Recover the finalized attribution data from Test 1 — Native Semgrep MCP Attribution Workload, and verify whether genuine native MCP and local tool usage is reflected in the token attribution snapshot and report, using `npm run report -- <snapshot-path>`. Verification-only; no workload rerun.

## Method (read-only, no modifications)

- Inspected the project-level attribution log and the environment-level attribution log (same correlator plugin build, `token-attribution-engine`, different working directories; log path resolved from cwd or `OPENCODE_TOKEN_ATTRIBUTION_*_LOG` env overrides — see `plugins/token-attribution-correlator/index.ts`).
- Parsed JSONL records structurally (kinds, session IDs, sequence numbers, lifecycle/outcome metadata, token buckets). No prompts, tool arguments, tool results, credentials, or absolute paths are reproduced in this report.
- Read session metadata from the local OpenCode session store (read-only; no content).
- Ran the existing reporting CLI unmodified on both attribution logs.

## Snapshot finalization status

**Not finalized — session interrupted.**

The Test 1 session was positively identified in the session store:

| Attribute | Value |
|---|---|
| Session ID | `ses_de3898e40ffeB6BamaQ8Bab5iR` |
| Title | "Native Semgrep MCP attribution test" |
| Agent / version | build / OpenCode 2.4.2 |
| Created | 27 Nov 2026, 15:34:14 IST |
| Last activity | 27 Nov 2026, 15:55:22–15:55:23 IST |
| Lifecycle state | idle, `idle_outcome: interrupted` |
| Recorded totals | input 372,307; output 11,897; reasoning 24,328; cache read 2,835,744 |

The session did not terminate normally and was not force-terminated by this task. Because finalization flushes run only at session cleanup, none of the following finalization artifacts exist for Test 1:

- No session `cleanup` record follows its records in the attribution log (last cleanup record in that log predates Test 1's first record).
- No `allocation` record references any Test 1 step key (0 found).
- No `reconciliation` record exists for Test 1 in the ledger (every finalized session in that log has 1–3; Test 1 has 0).
- Test 1's session appears in **none** of the whole-log `attribution_snapshot` records (all of which are status `incomplete`, kept incomplete by a separate long-running session).

## Snapshot availability

**No finalized Test 1 attribution snapshot exists.** Checked locations (paths abbreviated; no absolute paths exposed):

- Project-level `.smoke/attribution.jsonl`: last modified 14:02 IST, before Test 1 began (~15:34). Contains only prior validation sessions (status FINAL).
- Environment-level (home-directory) `.smoke/attribution.jsonl`, `.smoke/ledger.jsonl`, `.smoke/correlator.jsonl`: contain Test 1's raw tool, usage, and event records (see evidence below), but no finalized attribution snapshot for Test 1.
- Reporting CLI (`npm run report`) against the environment-level attribution log renders the latest whole-log snapshot: status `INCOMPLETE`, listing only other sessions (a long-running session, a browser-test session, a new session, and the current verification session). Test 1's session is absent from the rendered SESSIONS section, and no snapshot path selects Test 1 data.

## Verification results

| Verification area | Result | Basis (classification) |
|---|---|---|
| Native input usage | Evidenced in raw ledger only — **not** in a finalized snapshot | 160 non-additive usage snapshots (`label: measured`, `basis: session.usage.updated`); 40 distinct measured input values from 1,893 to 372,307 tokens; final value matches the session store's recorded input total exactly (measured) |
| Prompt-to-prompt input delta | Computable from raw ledger only — **not** in a finalized snapshot | Consecutive distinct measured input values yield positive deltas (first prompt +45,598; typical subsequent steps on the order of 10²–10⁴ tokens). Deltas are arithmetic on measured values, not new measurements |
| Local tool attribution | Call records verified; token attribution **unavailable** | Raw tool-call records: read 28, shell 24, write 6, glob 3, grep 1 distinct calls, recorded as native local tools (non-MCP identity). Zero allocation records exist for Test 1, so per-tool token values are `unavailable` — never estimated by this verification |
| Native Semgrep MCP attribution | 6 distinct native calls verified at raw-record level; rollup **unavailable** | `semgrep_get_supported_languages` ×1 (completed), `semgrep_semgrep_scan` ×3 (2 completed, 1 failed: tool execution), `semgrep_semgrep_scan_with_custom_rule` ×2 (both failed: tool execution). All calls carry `codemode: false` — genuine native dispatch, not Code Mode |
| Cross-channel reconciliation indicators | **Unavailable** — finalization never ran | No ledger `reconciliation` records for Test 1 (0 vs 1–3 for every finalized session in the same log); no snapshot diagnostics for Test 1 |
| Semgrep under MCP section (not misclassified as local tools) | Not verifiable at rollup level; raw identity consistent with MCP classification | No finalized `mcpRollups` exist for Test 1. Raw tool records use `semgrep_*` names (underscore/MCP-like identity) distinct from local tool names, and were never observed as local tools in any record |
| `/ta-stats` verification status | Not verifiable | `/ta-stats` requires the session's own TUI and a finalized snapshot for that session. The Test 1 session is idle/interrupted, no such snapshot exists, and TUI access is unavailable from this headless verification session |

## Evidence-based comparison against the Test 1 workload

Raw, unfinalized collector records for the Test 1 session (all classifications as recorded by the correlator):

- **Correlator events**: 1,196 records — 160 usage updates, 276 tool-call starts, 276 tool calls, 256 tool successes, 20 tool failures, 156 step ends, 4 failed steps, 12 execution starts (8 succeeded, 4 interrupted), plus 596 derived collector-gap signals.
- **Prompt cycles**: 6 prompt records recorded (completion-confirmed at 15:40:20 and 15:44:35; one failed at 15:55:22; three admission records) — meets the "5+ distinct prompt/invocation cycles" expectation.
- **Semgrep MCP invocations**: 6 distinct calls — exactly 3 successful (1 capability check + 2 scans) and 3 failed attempts (1 scan, 2 custom-rule attempts). This matches the Test 1 workload report's "3 genuine native Semgrep MCP invocations" plus its documented failed custom-rule attempts.
- **Native local tools**: write, read, shell, grep, glob all present as native local tool calls (plus one crawl4ai tool call).
- **Measured usage**: 156 ledger steps, all `status: finalized`, `label: measured`; 39 distinct assistant messages; measured input growth 1,893 → 372,307 tokens; final input/output/reasoning/cache values agree with the session store totals.

These records corroborate that the Test 1 workload genuinely occurred through native dispatch. They do **not** constitute the finalized attribution snapshot this task was scoped to verify: tool-level and MCP-level token allocations, MCP rollups, reconciliation diagnostics, and the snapshot-level measured-step view were never produced for this session.

## Verdict

**NOT EXECUTED**

The finalized-snapshot verification required by this task could not be performed: the Test 1 session was interrupted before its attribution finalization flush, so no finalized attribution snapshot exists for it in any log, and the reporting CLI has no Test 1 snapshot to render. Per the task's own stop conditions ("Stop and report if: The original session has not finalized"; "Snapshot data is insufficient for reliable verification"), verification stopped at snapshot recovery.

This outcome is explicitly distinguished from an attribution defect: no correlator, CLI, configuration, fixture, or test change is implicated, and none was performed. The raw collector evidence shows the workload's native calls were captured; the missing finalized snapshot is attributable to the interrupted session lifecycle.

## Limitations and next step

**Limitations:**

1. The Test 1 session ended via interruption (`idle_outcome: interrupted`) at 15:55:23 IST, not normal termination; finalization flushes run only at session cleanup, so none occurred.
2. No finalized attribution snapshot exists for Test 1; the attribution-level fields (snapshot measured steps, tool allocation estimates, MCP rollups, reconciliation diagnostics) are `unavailable`, not fabricated.
3. Raw ledger usage values are `measured` but live outside any finalized attribution snapshot; they corroborate the workload but cannot substitute for the missing snapshot.
4. The environment-level whole-log snapshots are permanently `incomplete` while an unrelated long-running session remains allocation-incomplete; this is independent of Test 1.
5. `/ta-stats` could not be invoked: no TUI access from this verification session, and no finalized snapshot exists for the Test 1 session.
6. One crawl4ai tool call appears in Test 1's raw records that the original workload report does not mention; per verification discipline, observed records were not assumed to map one-to-one to the workload narrative.

**Next step:**

If the Test 1 session is resumed and terminated normally by its owner (not by this agent), the correlator's cleanup will write its finalized attribution snapshot to the environment-level attribution log. At that point Test 1.1 can be re-executed as a verification-only task: locate the Test 1-scoped snapshot records, run `npm run report -- <snapshot-path>`, and verify native input, deltas, tool attribution, Semgrep MCP attribution (including MCP-section classification), and cross-channel reconciliation against the raw evidence documented above. Until then, the correct status of the Test 1 attribution snapshot is "not finalized — pending session cleanup."

No workload rerun, correlator/CLI/runtime/configuration change, fixture manipulation, credential access, commit, push, tag, or publication was performed. No prompts, tool arguments, tool results, credentials, or sensitive filesystem paths are reproduced in this report.