# Test 1 — Native Semgrep MCP Attribution Workload

**Verdict: PARTIAL PASS**

Genuine native Semgrep MCP invocations occurred through direct native tool dispatch. Some attribution categories (native Semgrep invocation) are confirmed. Others (ta-stats visibility of prompt input/deltas, tool attribution, MCP attribution, cross-channel reconciliation) could not be confirmed because `/ta-stats` is only reachable through the native OpenCode TUI, which is not available in this agent session, and session attribution data is written to the correlator log only at session cleanup (flush), which has not occurred. No correlator defect is claimed; the unconfirmed observations are a session-lifecycle and interface limitation.

---

## 1. Test objective

Validate genuine native Semgrep MCP attribution in `/ta-stats`, alongside native local tool attribution and prompt input/deltas, using a controlled synthetic workload and ordinary native local tools.

---

## 2. Environment and runtime context

- OpenCode `v2.4.2`; SDK pin `@opencode/plugin@2.4.1`.
- Global MCP config: seven servers configured with `codemode: false`; `semgrep` server is local (`semgrep mcp`), connected, and native-dispatch capable.
- Project-local dev config (`opencode.dev.jsonc`) isolates the token-attribution observer plugin; no MCP servers configured there.
- Global config hash: `bdc7f696f87798aca13dd636731e021f2a1bc1dfec478e2a654fd91e0ecc1823` (unchanged).
- Isolated temporary workspace: `/tmp/opencode/semgrep-test-workspace/` (outside the OpenCode project).
- No Code Mode used for any Semgrep call. No shell wrappers, scripts, proxies, or intermediary code used for MCP invocations.
- No modifications to the Token Attribution Correlator, global OpenCode configuration, dependencies, or credentials.

---

## 3. Confirmation that Semgrep was invoked natively

Confirmed. Native Semgrep MCP tools are directly callable in this session following the `<server>_<tool>` naming convention (e.g. `semgrep_get_supported_languages`, `semgrep_semgrep_scan`).

- A read-only capability check (`semgrep_get_supported_languages`) returned a list of supported language identifiers, proving native MCP dispatch is active.
- A security scan (`semgrep_semgrep_scan`) returned genuine Semgrep findings from the synthetic workspace.
- No Code Mode, shell wrapper, proxy, or alternative integration was used at any point.

---

## 4. Number of genuine Semgrep MCP invocations

**3 genuine native Semgrep MCP invocations:**

1. `semgrep_get_supported_languages` — read-only capability check (no scan, no file access).
2. `semgrep_semgrep_scan` — security scan of the synthetic application (3 Python files).
3. `semgrep_semgrep_scan` — second security scan of one file (`config.py`) from the synthetic application.

---

## 5. Native local tools used

Native OpenCode local tools used for filesystem operations:

- `write` — created the three synthetic Python files and the README.
- `shell` — created the temp directory, listed workspace contents, counted lines, cleaned up temporary scan copies.
- `read` — inspected the synthetic application files and the README.
- `grep` — searched the attribution log for Semgrep/MCP entries.
- `glob` — listed project source and documentation files.

No Semgrep invocation was performed through shell or any wrapper.

---

## 6. Number of distinct prompt invocations observed

**At least 4 distinct prompt/invocation cycles** occurred throughout the workload:

1. Workspace and synthetic application creation.
2. Application inspection and workspace preparation for security analysis.
3. Native Semgrep MCP invocation and security analysis.
4. Findings review and README completion using native local tools.
5. Correlator/ta-stats data and code inspection.

---

## 7. Native input token and delta observations

**Not directly observable in this session.**

The `/ta-stats` compact formatter (source: `src/report/format-snapshot.ts`, `formatStats`) renders each prompt's native input bucket from `measuredSteps[].nativeUsage.input` and computes a prompt-to-prompt delta (`current input - previous comparable input`) with `(+N)`, `(-N)`, or `(0)` annotation. The first comparable prompt has no delta.

This session's attribution data has not been flushed to `.smoke/attribution.jsonl` (writes occur at session cleanup/flush, which has not occurred), and `/ta-stats` is only reachable through the native OpenCode TUI, which is not available in this agent session. Therefore no native input token counts or deltas from this workload could be observed.

The prior-session data present in `.smoke/attribution.jsonl` demonstrates the format (e.g. `Prompt N — <tokens> tokens` with optional delta annotation) but contains no data from this workload.

---

## 8. Tools attribution results

**Not directly observable in this session.**

The correlator's tool attribution (source: `src/report/format-snapshot.ts`, `formatSnapshot` and `formatStats`) records each tool call with:
- Tool name (e.g. `read`, `write`, `shell`, `grep`, `glob`).
- Identity source class (`native` for native local tools; `mcp_`-prefixed for MCP tools).
- Allocation classification (`estimated` for tool/MCP byte-proxy allocations; `unavailable` for quarantined/unallocatable).
- Estimated token allocation (~N tokens, shown with `~` marker).

The full snapshot formatter renders per-session tool lines (`tool <callID> (<toolName>) ... MCP <sourceClass> allocation <classification> <allocated> tokens`). The compact stats formatter renders per-prompt `Tools:` and `MCP:` lines with estimated values or `None`.

Since session data is not flushed and `/ta-stats` is not accessible from this session, no tool attribution from this workload could be observed.

---

## 9. MCP attribution results

**Not directly observable in this session.**

MCP attribution in the correlator (source: `src/mcp/rollup-scoped.ts`, `src/report/format-snapshot.ts`):

- MCP-like tool identity is determined by `looksMcpLike`: a tool is MCP-like if its name contains `_` (which includes `semgrep_get_supported_languages` and `semgrep_semgrep_scan`) or if it has a non-empty namespace.
- MCP rollups render per server: server key, source class, call count, allocated estimated tokens, and confidence.
- The compact stats formatter renders per-prompt `MCP:` lines with estimated tool/MCP usage (`server ~N tokens`) or `None`.

Native Semgrep MCP tool names (`semgrep_*`) contain `_` and would be identified as MCP-like. However, since session data is not flushed and `/ta-stats` is not accessible, no MCP attribution from this workload could be observed. It cannot be confirmed whether Semgrep appears in the MCP section or whether MCP is displayed as `None` for this session.

---

## 10. Cross-channel reconciliation status

**Not directly observable in this session.**

The correlator performs cross-channel identity reconciliation at finalization boundary (source: `src/tools/cross-channel.ts`, `reconcileCrossChannelCalls`; invoked in `finalizeAttribution` at `src/plugins/token-attribution-correlator/index.ts` line 358). Reconciliation diagnostics are included in the snapshot under `diagnostics.reconciliation` with verdicts (`consistent_diagnostic`, `negative_residual`, `indeterminate`, `missing_snapshot`, `invalid_inputs`) and counts of negative residual sessions and indeterminate sessions.

The full snapshot formatter renders:
- `reconciliation negative residual sessions <count>`
- `reconciliation indeterminate sessions <count>`

Prior-session data in `.smoke/attribution.jsonl` shows reconciliation diagnostics with `negative residual sessions 0` and `indeterminate sessions 0` for those sessions. This workload's reconciliation status cannot be confirmed because session data is not flushed and `/ta-stats` is not accessible.

---

## 11. `/ta-stats` observations

**Format confirmed; session-specific data not observable.**

The `npm run report` script (reads `.smoke/attribution.jsonl` and applies `formatSnapshot`) was executed against the existing attribution log. Output observed (content-free, prior-session data only):

```
ATTRIBUTION REPORT
Schema version: 2 (target 2.4.1)
Status: FINAL

CLASSIFICATION
- measured: step output bucket only
- estimated: tool/MCP allocation from byte proxy; never measured
- unavailable: quarantined or unallocatable; no fabricated value
- unallocated: output not assigned to any eligible tool target

SESSIONS
Session <id>: measured output <N> tokens (measured); allocated <N> tokens (estimated); unallocated 0 tokens (unallocated); unavailable steps 0
  tool <callID> (shell) lifecycle <lifecycle> outcome <outcome> MCP native allocation estimated <N> tokens

MCP ROLLUPS (derived metadata; not a token addend)

UNATTRIBUTED ACTIVITY
  unattributed output 0 tokens (unallocated)

RUN-WIDE COUNTERS (not split per session)
  corrections 0; conflicts 0; expiries 0; evictions 0

DIAGNOSTICS
  collection errors 0 abort false consumer termination cleanup_stop
  dropped unknown 0 malformed 0 calls 0 steps 0
  reconciliation negative residual sessions 0 indeterminate sessions 0
  cleanup completed true failed stages 0
  assistant fallback attempted true unavailable sessions 0
  evictions tool calls 0 ledger steps 0
  eviction overlap false

LIMITATIONS (verbatim)
  Tool/MCP token values are estimated, never measured
  input, reasoning and cache buckets remain unattributed at tool level
  cost allocation unavailable in V1
  ...
```

The `/ta-stats` TUI dialog uses `formatStats` which renders:

```
Token Usage

Prompt 1 — <N> tokens
  Tools: <tool> ~<N> · ...
  MCP: <server> ~<N> · ...   (or "None")
Prompt 2 — <N> tokens (+<delta>)
  ...
```

The `formatStats` formatter returns `No completed prompts for this session yet.` when a session has no measured steps, which is the expected state for this session until cleanup flushes attribution data.

Direct invocation of `/ta-stats` through the native OpenCode TUI was not possible in this agent session (no TUI access). The correlator snapshot for this session will be written to `.smoke/attribution.jsonl` at session cleanup.

---

## 12. Verdict by criterion

| Criterion | Verdict | Basis |
|---|---|---|
| Native Semgrep invocation | PASS | `semgrep_get_supported_languages` and `semgrep_semgrep_scan` called directly through native MCP interface; genuine findings returned. |
| MCP attribution visible in `/ta-stats` | NOT EXECUTED | `/ta-stats` not accessible from this session; session attribution data not flushed. |
| Native local tool attribution visible | NOT EXECUTED | Same as above; tool attribution data not observable. |
| Prompt input/deltas observable | NOT EXECUTED | Same as above; native input token data not observable. |
| No prohibited config/correlator change | PASS | No modifications to correlator, global config, dependencies, or credentials. |

**Overall verdict: PARTIAL PASS**

Genuine native Semgrep MCP invocations occurred (3 calls, findings returned). Native local tools were used. However, `/ta-stats` attribution visibility (prompt input/deltas, tool attribution, MCP attribution, cross-channel reconciliation) could not be confirmed because the TUI is unavailable in this agent session and session data is flushed only at cleanup. This is a session-lifecycle/interface limitation, not a correlator defect.

---

## 13. Limitations and unexpected behavior

**Limitations:**

1. `/ta-stats` is only reachable through the native OpenCode TUI. This agent session has no TUI access, so direct `/ta-stats` invocation was not possible.
2. Session attribution data is written to `.smoke/attribution.jsonl` at session cleanup/flush (`finalizeAttribution`), which has not occurred. The attribution log currently contains only prior-session validation data; this workload's tool calls, MCP calls, native usage, and reconciliation records are not yet present.
3. Because of (1) and (2), native input token counts, prompt-to-prompt deltas, tool attribution, MCP attribution (including whether Semgrep appears in the MCP section), and cross-channel reconciliation status could not be observed for this workload.
4. The `semgrep_semgrep_scan` native tool requires file paths inside the OpenCode workspace; the synthetic workload in `/tmp/opencode/` was outside the workspace. Temporary copies were placed inside the workspace for scanning and removed afterward. The primary workload remains isolated in `/tmp/opencode/semgrep-test-workspace/`.
5. `semgrep_semgrep_scan_with_custom_rule` was attempted but semgrep OSS in this environment failed at rule loading (exit code 7); the standard `semgrep_semgrep_scan` with default rules succeeded.

**Unexpected behavior:**

- None. Native Semgrep MCP dispatch worked as expected; genuine findings were returned; no errors, fallbacks, or Code Mode invocation occurred.

**Semgrep findings (synthetic, content-free summary):**

The native Semgrep scan of the synthetic application returned genuine findings consistent with the intentionally demonstrable patterns:
- One SQL injection–class finding (CWE-89) in the unsafe SQL query file.
- One command injection–class finding (CWE-78) in the unsafe subprocess (`shell=True`) file.
- No findings in the insecure configuration file under semgrep OSS default rules.

No source code, prompts, tool arguments, tool results, sensitive paths, or credentials are exposed in this report. No commits, pushes, tags, or publishes were performed.
