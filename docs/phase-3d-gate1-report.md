# Phase 3D Gate 1 — Runtime Probe Report

**Decision: GATE 1 CONDITIONAL.** Core blocking assumptions are sufficiently supported for Phase 3D implementation to begin **only with the restrictions below**. No attribution engine was implemented.

Target: OpenCode CLI `v2.4.1`, `@opencode/plugin@2.4.1`. Plan: `<plan-dir>/phase-3d-plan.md` (SHA-256 `eb7e757fcf240997f65cb3f6ad0a7771b017f311537b92a818bb758d33fd0c06`).

---

## 1. Runtime setup and reproducibility

- Isolated `HOME` via `mktemp -d <smoke-dir>`; project-local fixture config `test/fixtures/opencode.gate1.jsonc` copied to `$SMOKE/home/.config/opencode/opencode.jsonc`.
- Credential-free fake provider `fake/tool` using built-in `@opencode/ai/providers/openai-compatible`, `apiKey:"fake"` placeholder, `baseURL 127.0.0.1:8765/v1`, `capabilities.tools:true`; `mcp.servers:{}`, `compaction.auto:false`, `update:"disable"`.
- Existing `test/fixtures/fake-model-server.mjs` started per scenario with `FAKE_MODEL_PORT` default 8765; `FAKE_TOOL_FAIL=1` and `FAKE_TOOL_NAME=definitely_not_a_tool` for failure scenarios.
- Command: `timeout 180 opencode run --standalone --auto --session ses_gate1_<case> --title gate1-<case> -m fake/tool "RUN_GATE1 SENTINEL_GATE1_7b2c NEVER_REVEAL"`.
- Script: `./test/validate-phase3d-gate1.sh` (executable, trap cleanup, three scenarios). Reproducible output: `PHASE3D_GATE1_PROBE_PASS` plus a JSON summary.
- Exact versions: `opencode v2.4.1`; dependencies `@opencode/plugin@2.4.1`, `@types/node@24.19.2`, `typescript@5.9.3`.
- No global config, credentials, dependencies or commits were changed.

## 2. Exact hook/event identity evidence

Probe summary from final run: `{"successRows":14,"nonzeroRows":14,"unknownRows":13,"identity":{"sessionID":"ses_gate1_success","assistantMessageID":"msg_212422860001CH0lqzTrLvj6hh","callID":"call_smoke_1"},"weight":{"nameBytes":5,"argBytes":51,"weight":72},"flushSeq":{"toolSuccess":8,"stepEnded":10}}`.

In all three scenarios, `sessionID`, hook `messageID`/durable `assistantMessageID`, and hook `id`/durable `id` matched exactly across `execute.before`, `execute.after`, `session.tool.input.started`, `session.tool.called`, `session.tool.success`/`failed`. Hook `tool` matched durable `toolName`. Status: **RUNTIME-OBSERVED**, not declared as a pinned universal guarantee.

## 3. Argument representation and serialization findings

- Runtime `execute.before.input` is a decoded object (`inputKind:"object"`), not the raw JSON string emitted by the model. The structural byte proxy is therefore implementable but is a proxy of a proxy.
- Probe weight: `nameBytes=5`, `argBytes=51`, `weight=72` (`5+51+16`). Retained retry run produced `nameBytes=5`, `argBytes=66`, `weight=87`.
- Agent B found a HIGH defect in the fixture serializer: canvas budget double-counted cumulative child bytes (a 2000-key object with 22,891 canonical bytes was wrongly rejected). **Fixed in Gate 1** by post-order incremental accounting; regression test now passes.
- Serializer invokes no `toJSON`, getters, prototypes beyond plain objects, or user code; rejects BigInt, Symbol/function, accessors, class instances, Map/Set, cycles, depth >32 and >1 MiB; sorted keys for determinism. Output is integer bytes + closed reason enum only.
- 30 Agent B fixture/unit tests pass; privacy scans show no raw content, console/stdout leakage, or retained input state.

## 4. Flush-barrier evidence and decision

Observed order in success case: `input.started (10) → called (11) → before (12) → after (13) → success (14) → step.ended (16)` (retained retry log: 10/11/12/13/14/16). Measured output appears only at `step.ended` (`tokensPresent:true`, `{100,20,0,{0,0}}`, cost `0`).

Retained log showed four `session.step.started` events sharing one `assistantMessageID` with `session.retry.scheduled` attempts 2/3/4; only the final attempt produced tool events and measured `step.ended`. Pre-final retry steps had no token buckets. `session.idle` was never delivered, and `created` timestamps inverted in the retry log (seq 15 > seq 16). Therefore:

- `step.ended` is a valid **output-availability trigger**.
- No reliable all-calls-collected barrier is pin-able from the runtime.
- Allocation must be **finalized at cleanup/flush**, with late tool records emitted as corrections; never allocate solely at `step.ended`; never use timestamp heuristics.
- `assistantMessageID` is a **finality/usage key with supersede-by-durable-seq**, not an attempt/step-start key. Store `attempt`/`seq` as metadata only.

## 5. Lifecycle and failure findings

- Success: full lifecycle observed with matching IDs.
- Non-zero shell exit: `execute.after.status:"completed"` plus durable `session.tool.success`; semantic success remains `lifecycle_completed_unknown`.
- Before-only unknown tool: `execute.before` + `session.tool.failed`, **no `execute.after`**, matching call IDs; classified `UNKNOWN_TOOL_FAILED`.
- Retry: observed with reused `assistantMessageID`; per-attempt token semantics remain unverified; no token multiplication.
- Unverified and guarded: `execute.after.status:"error"` occurrence, duplicate/reordered delivery, MCP identity/namespace, Code Mode nested hooks, subagent boundaries, multi-tool/parallel call uniqueness.

## 6. Privacy audit

All probe logs were scanned for sentinel, `NEVER_REVEAL`, `command`, `printf`, `Bearer `, `eyJ`, `sk-`, PEM headers, runtime paths, `native`, `metadata` — clean. Probe records contain only IDs, enums, booleans, finite integers and reason codes. No raw arguments, serialized argument strings, results, error bodies, prompts, paths, credentials, native payloads or server config were retained. Error paths log only `error.name`. Existing projector/collector were not weakened.

## 7. Test results by category

- **Typecheck:** `npm run typecheck` PASS.
- **Unit:** `test/gate1-serialization.test.ts` 30/30 pass; `test/gate1-runtime.test.ts` 3/3 static assertions pass.
- **Fixture/integration:** serializer edge fixtures (unicode, null, undefined, BigInt, getters, cycles, caps, determinism) pass within the 30 tests.
- **Actual OpenCode runtime:** `./test/validate-phase3d-gate1.sh` PASS, three scenarios (success, non-zero, before-only); retained log captured for retry evidence.
- **Regressions:** `NATIVE_TOOL_HOOK_VALIDATION_PASS`, `CORRELATOR_RUNTIME_VALIDATION_PASS`, `USAGE_LEDGER_VALIDATION_PASS`.
- **Full suite:** `npm test` 153 tests, 153 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo.

## 8. Subagent findings and adjudication

- **Agent A (`docs/gate1-agent-a-evidence.md`):** identity/ordering are runtime-observed not pinned; retry log invalidates assistantMessageID as attempt key but validates it as finality key with supersede-by-seq; no timestamp-free all-calls barrier; key safe for tested scenarios, assumption-based for multi-tool/MCP/nested/subagent. **Accepted** and encoded as conditional restrictions.
- **Agent B (`docs/gate1-agent-b-evidence.md`, `test/gate1-serialization.test.ts`):** found HIGH serializer budget double-count; verified formula implementable and privacy boundary sound. **Accepted**; defect fixed in Gate 1, regression passes.

## 9. Nemotron findings and adjudication

Nemotron reaffirmed **GATE 1 CONDITIONAL**. Findings:
- HIGH serializer double-count → **resolved** in Gate 1 (not outstanding).
- Identity/ordering runtime-observed not pinned → **accepted**; docs must preserve the distinction (done in `docs/api-verification.md`).
- Flush-barrier assumption → **accepted**; cleanup finalization with late corrections is mandatory.
- Attempt discrimination in key → **accepted**; store `attempt`/`seq` metadata, treat key as finality/usage scope.
- Unverified scenarios with fallbacks → **accepted**, no action.

One disagreement: Nemotron framed the serializer fix as Build work; it was resolved during Gate 1 because Agent B's audit is part of this gate.

## 10. Remaining blockers and fallbacks

| Assumption | Evidence | Impact | Fallback | Blocks Phase 3D? |
|---|---|---|---|---|
| Hook↔event identity universally exact | runtime-observed in fixture only | key correctness on other providers | validate at runtime; quarantine mismatches | No — restriction |
| Cross-channel ordering | runtime-observed only | flush timing | cleanup finalization + corrections | No — restriction |
| All calls collected by step.ended | disproved by retries/no idle | premature allocation | finalize at cleanup, never at step.ended | No — mandatory restriction |
| Attempt uniqueness | retry reuse observed | double counting risk | supersede by durable seq; attempt metadata only | No — mandatory restriction |
| MCP/Code Mode/subagent hooks | unverified | identity/rollup gaps | unresolved buckets; no server inference | No — unverified fallback |
| `status:"error"` occurrence | unverified | lifecycle classification | treat durable failed + before-only as terminal | No |
| Multi-tool/parallel key uniqueness | unverified | duplicate risk | dedupe by callID, first authoritative | No |

## 11. Files changed

Created (main-owned): `test/fixtures/gate1-probe-plugin/index.ts`, `test/fixtures/gate1-probe-plugin/serializer.ts`, `test/fixtures/opencode.gate1.jsonc`, `test/validate-phase3d-gate1.sh`, `test/gate1-runtime.test.ts`, this report.
Created (Agent B-owned): `test/gate1-serialization.test.ts`, `docs/gate1-agent-b-evidence.md`.
Created (Agent A-owned): `docs/gate1-agent-a-evidence.md`.
Modified: `docs/api-verification.md`.
Unchanged: production engine/modules, observer plugin, correlator/ledger plugin, `package.json`, `tsconfig.json`, global config. No commits.

## 12. Authorization-readiness

**GATE 1 CONDITIONAL.** Phase 3D implementation may begin under these mandatory restrictions:
1. No production tool correlator, MCP resolver or allocation engine may be implemented in Gate 1 (still true).
2. Allocation must finalize at cleanup/flush with late-record corrections; never at `step.ended` alone.
3. `(sessionID, assistantMessageID, callID)` is the call key; `assistantMessageID` is a finality/usage key with supersede-by-seq; store `attempt`/`seq` metadata; never treat it as an attempt key.
4. MCP/Code Mode/subagent/multi-tool/`status:"error"` behavior remains unverified and must use unresolved/ambiguous fallbacks.
5. Serializer budget accounting must use the corrected incremental implementation.
6. Privacy boundary and error-class-only logging must remain intact.

Phase 3D Build is authorized **only** under these restrictions. Stop after Gate 1; no Phase 3D implementation performed.
