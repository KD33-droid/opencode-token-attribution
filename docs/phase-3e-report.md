# Phase 3E completion report — Complex Runtime Attribution Validation

**Final decision: PHASE 3E CONDITIONALLY ACCEPTED.**
Conditions: documented fallbacks remain mandatory for structurally unobservable or runtime-unverified scenarios; no further Phase 3E validation claims without a passing dedicated probe; no Phase 3E Build beyond the completed Gate 0 corrections and validation harness is authorized by this report.

Authoritative plan: `<plan-dir>/phase-3e-plan.md` (SHA-256 `07a98ef746c1c35bd5ea5b0544355a983cd288571b200e48f07b89fb0eada994`). Phase 3D remains accepted and authoritative.

---

## 1. Executive summary

Phase 3E closed the nine Gate 0 code-grounded defects, built credential-free isolated runtime probes, and validated live MCP, multi-tool, Code Mode and subagent attribution against OpenCode v2.4.1. Typecheck PASS; `npm test` 316/316 PASS; all Phase 3A–3D regressions PASS; all four Phase 3E runtime probes PASS. Measured usage remains immutable; all tool/MCP token figures remain `estimated` or `unavailable`.

## 2. Gate 0 findings and remediation

All nine mandatory corrections implemented with regression coverage:
1. MCP resolver accepts `entry.id` as match alias (`src/mcp/resolver.ts`).
2. Lazy registry snapshot helper with strict privacy projection (`src/mcp/registry.ts`); refreshed at first MCP-like hook and again before finalization.
3. Per-call durable seq authority replaces session-wide suppression (`src/tools/correlator.ts`).
4. Duplicate `callID` canonical by lowest `startedOrdinal`, not arrival order (`src/tools/correlator.ts`, `src/allocation/engine.ts`).
5. Late-correction limitation documented: no runtime injection point after cleanup; MT-07 remains unit-level.
6. Nested allocation rows labeled `unavailable` via `AllocationRow.allocationClass` (`src/allocation/engine.ts`).
7. Scoped rollup excludes ineligible rows from call counts and tokens (`src/mcp/rollup-scoped.ts`).
8. Durable-first nested guard via `ToolCallRecord.codemodeConfirmed` (`src/tools/correlator.ts` + plugin eligibility).
9. Session-scoped MCP rollup dedupe `(sessionID, callID)` (`src/mcp/rollup-scoped.ts`).
10. Derived session-link projection with safe IDs only (`src/report/session-link.ts`).

Nemotron Gate 0 audit: **PASS**; runtime gates permitted.

## 3. Exact versions and isolated environment

- OpenCode CLI `v2.4.1`; `@opencode/plugin@2.4.1`; TypeScript 5.9.3; `@types/node` 24.19.2.
- All probes: `mktemp -d <smoke-dir>*`, temp `HOME`, project-local fixture config copied to `$SMOKE/home/.config/opencode/opencode.jsonc`, `opencode run --standalone --auto`, credential-free fake provider on localhost 8765, separate log env vars, trap cleanup.
- No global config changes (mtime unchanged), no credentials, no dependencies added, no commits.

## 4. MCP results

`./test/validate-phase3e-mcp.sh` → `PHASE3E_MCP_RUNTIME_PROBE_PASS`:
```
{"mcpMethods":["initialize","tools/list","tools/call"],"toolName":"alpha_ping","resolution":"probable","confidence":"medium","allocation":{"output":20,"allocated":20,"unallocated":0}}
```
A real local stdio MCP server executed `tools/call`; the effective tool name `alpha_ping` was observed. Identity resolved to `probable`/`medium`, **not** upgraded to L0/high because runtime tool-list confirmation evidence was insufficient. Correctly conservative. Conservation exact; privacy scan clean.

## 5. Multi-tool/concurrency results

`./test/validate-phase3e-multi.sh` → `PHASE3E_MULTI_RUNTIME_PROBE_PASS`:
```
{"callIDs":["call_multi_0","call_multi_1","call_multi_2"],"weights":[71,72,73],"allocation":{"output":20,"allocated":20,"unallocated":0}}
```
Three distinct native call IDs in one producing step, identical tool names, distinct content-free weights, exact conservation, allocations emitted only after all tool records (flush-at-cleanup). Parallel scheduling itself remains fixture-scoped and is not claimed as a runtime contract.

## 6. Code Mode results

`./test/validate-phase3e-codemode.sh` → `PHASE3E_CODEMODE_RUNTIME_PROBE_PASS`:
```
{"outer":"call_smoke_1","nested":"call_212833a9f001ut17ZjSvfvAfqM","conservation":true}
```
With `OPENCODE_FLAGS=full_codemode`, outer `execute` (`codemode:false`) was the sole allocation target; nested call had a distinct native ID, `codemode:true`, `unavailable` token classification, zero allocation, and was excluded from rollups. No `parentCallID` invented. No raw script/arguments logged.

## 7. Subagent results

`./test/validate-phase3e-subagent.sh` → `PHASE3E_SUBAGENT_RUNTIME_PROBE_PASS`:
```
{"parent":"call_subagent_1","link":"session_created_parentID","child":"call_child_1","conservation":true}
```
Parent `subagent` call classified `native_subagent` and allocated from parent output only; child session created with `session.created.parentID`, distinct child tool call and child marker; parent and child each conserved independently. No parent/child token pooling.

## 8. Cross-location and correction results

Multi-location visibility is structurally unobservable from a single plugin instance: pinned event envelopes have optional `location`, `SubscribeOptions` has no location filter, and the collector drops location. Scenario ML-01 is fixture/unit only and labeled `visibility:"unavailable"` where absent; no cross-location totals are asserted. Complex retry/correction scenarios (RC-01) are covered by unit tests plus the Gate 1 retry runtime anchor; no timestamps are used for completeness or correlation. Late correction injection after cleanup has no runtime hook, so MT-07 remains unit-level by design.

## 9. Measured vs estimated vs unavailable accounting

Measured ledger step usage remains immutable and authoritative. All tool/MCP allocations are `estimated`; nested/ineligible rows are `unavailable`; unresolved MCP identities remain first-class with null server key; cost attribution remains `unavailable`; input/reasoning/cache buckets remain unattributed at tool level. No value was promoted from estimated to measured.

## 10. Conservation verification

All finalized allocations satisfy `allocated + unallocated == producing step output` exactly: MCP 20=20+0; multi-tool 20=20+0; Code Mode conserved with nested zero; parent and child conserved separately. No clamping, redistribution, or forced balance.

## 11. Privacy review

No prompts, arguments, serialized strings, results, error bodies/messages, paths, credentials, server config, native payloads, subagent descriptions/prompts, Code Mode scripts or raw model responses retained. MCP probe log records only method/tool/sessionID/isError. Every runtime script scans for sentinel, `NEVER_REVEAL`, `command`, `printf`, `Bearer`, `eyJ`, `sk-`, PEM headers, `<home>/`, `/tmp/opencode/`, `metadata` — all clean. Observer hash unchanged.

## 12. Unit/fixture/runtime evidence matrix

- **Unit (316 tests):** Gate 0 corrections, MCP ladder/collision/registry, lifecycle seq/duplicate/codemode guards, allocation class/conservation/determinism, scoped rollups, session links, retry/corrections, privacy sentinels.
- **Fixture/integration:** fake model multi mode, local MCP stdio server, Code Mode script, subagent agent, injected location simulation, registry snapshots, unique callIDs/markers.
- **Actual OpenCode runtime:** four Phase 3E scripts plus all Phase 3A–3D runtime regressions; consolidated runner `./test/validate-phase3e.sh` → `PHASE3E_CONSOLIDATED_RUNTIME_PASS`.

## 13. Failed, blocked and unobservable scenarios

No runtime script failed. Unobservable/runtime-unverified by design: multi-location visibility (ML-01), L0/high MCP confirmation in this fixture (resolved as `probable`/medium), late-correction injection after cleanup (MT-07 unit-only), duplicate/reordered live delivery, `execute.after.status:"error"`, real provider parallel scheduling, SIGKILL cleanup. Each has a documented fallback; none was falsely claimed.

## 14. Remaining risks

MCP tool-list shape may force L1/L2 on other setups; registry snapshot refresh mitigates but cannot guarantee initial non-empty state; child sessions may not complete in one-shot runs outside this fixture; Code Mode requires the flag and may be gated in releases; fake model fixtures may not represent real provider scheduling; multi-location remains unobservable.

## 15. Reviewer findings and adjudication

Gate 0: PASS. Final audit: **PHASE 3E CONDITIONALLY ACCEPTED**, with all nine corrections verified active and passing.

Adjudication: ACCEPT the conditional decision and its documented fallbacks. One reviewer limitation was stale — it described the session-wide seq guard as still conservative, but Gate 0 replaced it with per-call seq authority and MT-07 passed both unit and consolidated validation. This is corrected here; it is not an outstanding defect. No other disagreement.

## 16. Final acceptance decision

**PHASE 3E CONDITIONALLY ACCEPTED.** Conditions: retain documented fallbacks for structurally unobservable or runtime-unverified scenarios; make no further Phase 3E runtime claims without a passing dedicated probe; do not expand into UI/dashboard, pricing, tokenizer, durable history or external telemetry. The project is ready for a future phase only after these conditions are respected. No commit was created.
