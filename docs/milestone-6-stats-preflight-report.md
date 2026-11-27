# Milestone 6 `/stats` preflight report (FROZEN planning proposal)

**Status:** planning complete; no implementation. No independent reviewer invoked, per task scope.
**Project:** `<project>`.

## 1. Baseline verification

- Git: `master`, no commits; project files untracked including `opencode.attribution.jsonc`, `plugins/`, `src/`, `scripts/`, `docs/`, `test/`.
- Global config mtime `2026-11-25 12:52:34 +0530`, unchanged during planning.
- OpenCode `v2.4.1`; `@opencode/plugin@2.4.1`; TypeScript `5.9.3`; `@types/node` `24.19.2`.
- `npm run typecheck` PASS; `npm test` **602/602 PASS, 0 fail**.
- Docs read: `README.md`, `AGENTS.md`, `docs/quickstart.md`, `docs/output-guide.md`, `docs/phase-5-report.md`, `docs/phase-5-isolated-validation-report.md`, `docs/phase-5-usability-remediation-report.md`, `docs/api-verification.md`.
- Source read: correlator plugin, passive observer, `src/report/{types,snapshot,format-snapshot}.ts`, `scripts/report.ts`, allocation/MCP types, relevant tests and fixture configs.

## 2. Source and API audit

Two disjoint research agents plus main verification established:

1. **Command registration exists and is pinned.** `ctx.command.transform(editor => editor.add(definition))` is declared in `node_modules/@opencode/plugin/dist/promise/command.d.ts:6-22`; `Context.command` in `plugin.d.ts:26-32`; adapter wiring in `adapter.js:244-252`; registration disposal in `registration.d.ts:1-2,12`.
2. **Arguments and session context.** `CommandInvocation` carries `sessionID`, `prompt.text`, `delivery`; binary evidence maps `session.command` to `sessionID: session.id` and raw argument text to `prompt.text`.
3. **No direct text return.** `CommandDefinition.execute` returns `Promise<void>`; adapter and server discard resolved values. `ctx.session.synthetic({sessionID,text})` is pinned at `node_modules/@opencode/client/dist/promise/generated/types.d.ts:4499-4512` but its visible rendering is runtime-unverified.
4. **Name collision.** Installed binary contains built-in `opencode.stats` with slash name `stats`. A server command named `stats` can coexist, but typed precedence is runtime-unverified. Fallback `/ta-stats` is planned and must be validated.
5. **Snapshot timing.** `attribution_snapshot` is emitted only in cleanup finalization (`plugins/token-attribution-correlator/index.ts:529-531`); `/stats` before cleanup cannot show live current-session totals. Honest fallback: last completed snapshot, explicitly labelled.
6. **Data gaps.** `ToolAttributionSnapshot` has `measuredSteps[].measuredOutput` only; no input/reasoning/cache/cost fields. MCP rollups are run-wide derived estimates with no sessionID. Tool/MCP numbers are estimated; `unattributedOutput` is run-wide and never added to per-session unallocated.
7. **No engine changes required.** All displayed values already exist or are honestly unavailable; formatter/selector can be pure additions.

## 3. Findings and severity

| ID | Class | Finding | Severity |
|---|---|---|---|
| M6-F01 | Confirmed API limitation | Command handler cannot return text directly; synthetic visibility unverified | P1 gate (blocks implementation if false) |
| M6-F02 | Confirmed collision | `/stats` is a built-in TUI command; plugin precedence unverified | P1 gate |
| M6-F03 | Confirmed data limitation | Measured input/reasoning/cache/cost absent from snapshot | P2; must be displayed as unavailable, never 0 |
| M6-F04 | Confirmed timing limitation | Snapshot only at cleanup; no live per-session stats | P2; must be labelled last completed snapshot |
| M6-F05 | Confirmed semantics | MCP rollups run-wide derived estimates, not addends | P2; must be labelled and not summed |
| M6-F06 | Coverage gap | No existing command tests; selector inline in CLI | P1; extracted helper + tests proposed |
| M6-F07 | Runtime-unverified | TUI slash dispatch, synthetic rendering, multi-location visibility, error surfacing | P1 gate; runtime probe required |

No defect was rejected or downgraded. No P0 integrity defect was found; this is a feasibility/user-experience audit.

## 4. Existing coverage

- Phase 5 `test/phase5-format-snapshot.test.ts` and `test/phase5-report-cli.test.ts` cover snapshot parsing, latest-valid selection, classification labels, determinism, privacy, CLI errors and mixed v1/v2 logs.
- `src/report/format-snapshot.ts` has reusable private helpers and a closed reason-code message map.
- `scripts/report.ts` has the latest-valid selection loop to extract.
- No tests exist for command registration, invocation context, synthetic rendering, or `formatStats`.

## 5. Proposed coverage

`docs/milestone-6-stats-test-catalog.md` defines 24 tests (M6-01…24): API registration/disposal, invocation context, name precedence probe, synthetic visibility probe, selector extraction, v1/v2, malformed/no snapshot, CLI preservation, current-session priority, classification labels, no measured input, unavailable/unallocated, conservation warnings, MCP non-double-counting, finality reasons, historical suppression, privacy, determinism, missing snapshot, in-progress session, read-only behavior, malformed data, session isolation, runtime output.

## 6. Independent review outcome

Not performed. The task scope explicitly says "No independent reviewer invocation." No verdict is inferred or fabricated. Main orchestrator reconciled the two research reports against local source and pinned declarations.

## 7. Main-agent reconciliation

- Adopted Agent A's confirmed command API evidence and its negative finding on direct text return.
- Adopted Agent B's strict data map; rejected any display of measured input or cost as unsupported.
- Resolved name discrepancy by planning the requested `stats` command gated on runtime precedence, with `/ta-stats` fallback; no false readiness claim.
- Resolved output discrepancy by gating implementation on synthetic-message visibility; no model-turn substitution authorized.
- No engine, config, dependency or production change made.

## 8. Final planning adjudication

The planning artifacts are internally reconciled and actionable. Milestone 6 is **NOT READY FOR BUILD** until Gate M6-0 confirms command dispatch, safe naming, and visible synthetic output in an isolated credential-free probe. This document does not authorize implementation, packaging, publishing, Phase 4C-4, or any other phase.
