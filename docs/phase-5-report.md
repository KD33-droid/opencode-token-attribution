# Phase 5 report — Reporting & User Experience

**Status:** implementation complete and accepted against the frozen Phase 5 plan. No independent reviewer was invoked, per task configuration. No commit.
**Plan authority:** `<plan-dir>/phase-5-plan.md` (E1–E5 only).

## 1. What was implemented

- **E1 — Documentation truth:** rewrote `README.md`, updated `AGENTS.md` current-phase line, and made `package.json` metadata truthful (`opencode-token-attribution`, `0.1.0`, correlator-era description). Removed all "bootstrap spike / not an attribution engine" claims.
- **E2 — Quickstart/config/guide:** added `docs/quickstart.md` (prerequisites, observer vs correlator, paste-ready relative-path config, all four env vars with defaults/precedence, isolated `HOME`, free-model caveat, verification commands, limitations, privacy) and `docs/output-guide.md` (marker dictionary, snapshot field guide, classification legend, 20 reason codes, schema v1/v2 warning, verbatim limitations, valid content-free JSONL example).
- **E3 — Pure formatter:** added `src/report/format-snapshot.ts` with `formatSnapshot(input: unknown): string`. Deterministic, pure, no clock/network/engine mutation; status and reasons before numbers; measured/estimated/unavailable/unallocated labels; session grouping; derived MCP rollups; run-wide counters; verbatim limitations; defensive v1 handling.
- **E4 — CLI:** added `scripts/report.ts` and `npm run report -- <attribution.jsonl>`; reads JSONL, selects the last valid snapshot, tolerates malformed lines, supports mixed v1/v2, prints selected schema version, uses clear errors and sensible exit codes.
- **E5 — Tests:** added `test/phase5-format-snapshot.test.ts` (6 tests) and `test/phase5-report-cli.test.ts` (6 tests).

Ownership adjustment: the frozen plan assigned the CLI to Agent C, but this Build task explicitly assigned Agent C to tests only and Main to CLI/package integration. Exact ownership used: Agent A docs only (`README.md`, `AGENTS.md`, `docs/quickstart.md`, `docs/output-guide.md`); Agent B formatter source only (`src/report/format-snapshot.ts`); Agent C tests only (the two new test files); Main CLI, `package.json`, integration, verification and this report. No overlapping edits.

## 2. Workstream completion

| ID | Status | Evidence |
|---|---|---|
| E1 | Complete | README/AGENTS/package metadata truthful; no stale identity phrases in those files or new guides |
| E2 | Complete | Quickstart and output guide created; four env vars documented with defaults/precedence |
| E3 | Complete | Pure formatter implemented; 6/6 formatter tests pass |
| E4 | Complete | CLI implemented and exercised on real `.smoke/attribution.jsonl`; 6/6 CLI tests pass |
| E5 | Complete | 12 new tests; full suite 602/602 |

## 3. User-facing experience now available

A user can run:

```sh
npm run report -- .smoke/attribution.jsonl
```

and receive a plain-language report containing: schema version, status and reasons first; a classification legend; per-session measured output, estimated allocated, unallocated and unavailable-step counts; per-tool lifecycle/outcome/MCP class/allocation labels; derived MCP rollups with an explicit "not a token addend" note; unattributed activity; run-wide counters; diagnostics; and verbatim limitations. Historical v1 snapshots are labelled as historical rather than trusted as current evidence.

## 4. CLI usage and behavior

- Valid invocation: `npm run report -- <path>`; output goes to stdout.
- No argument: usage error, exit 2.
- Missing/unreadable file: clear error, exit 2.
- No valid snapshot in JSONL: clear error, exit 1.
- Latest valid snapshot wins by file order; non-snapshot and malformed lines are ignored.
- Mixed v1/v2 logs are supported; the selected snapshot's schema version is displayed and v1-only deprecated fields are disclosed as historical.

## 5. Documentation created/updated

- Updated: `README.md`, `AGENTS.md`, `package.json`.
- Created: `docs/quickstart.md`, `docs/output-guide.md`, `docs/phase-5-report.md`.
- Frozen phase plans/reports and historical review evidence were not rewritten.

## 6. Test additions and results

- `test/phase5-format-snapshot.test.ts`: section headers, status-before-numbers, classification labels, v1 historical disclosure, malformed/missing input handling, determinism, privacy sentinel exclusion, session grouping and global counters.
- `test/phase5-report-cli.test.ts`: latest snapshot selection, mixed v1→v2, no-snapshot/malformed, missing file, sentinel isolation, MCP derived label and global counters. All use temp files and `spawnSync`; no live runtime or credentials.
- `npm run typecheck`: **PASS**.
- `npm test`: **602/602 PASS, 0 fail** (590 baseline + 12 new).

## 7. Runtime/CLI evidence

Exercised the CLI on the repository's actual `.smoke/attribution.jsonl`: exit 0, selected schema version 2, status FINAL, one content-free session/tool line, MCP rollup section labelled derived. A privacy scan of the output for sentinels, bearer/sk/eyJ patterns, key headers, `<home>/` and `/tmp/opencode/` was clean. No new runtime claim was made beyond this command.

## 8. Privacy verification

Formatter and CLI are read-only and emit only IDs, enums, integers, frozen limitations text and closed reason messages. No prompt text, tool arguments, tool results, error bodies, paths, credentials or global config are read or printed. SAFE_SCALAR gating in the formatter and sentinel tests confirm this.

## 9. Schema compatibility

Schema v2 and the 20-code reason union are unchanged. The formatter accepts unknown input, prints the selected schema version, withholds v1 rollup fields from current sections, and prints them only under `HISTORICAL`. Mixed v1/v2 selection is tested; deprecated `unresolved/high` values are never presented as current evidence.

## 10. Files modified

Source: `src/report/format-snapshot.ts` (new), `scripts/report.ts` (new).
Tests: `test/phase5-format-snapshot.test.ts`, `test/phase5-report-cli.test.ts` (new).
Docs/metadata: `README.md`, `AGENTS.md`, `package.json`, `docs/quickstart.md`, `docs/output-guide.md`, `docs/phase-5-report.md`.
No engine file (`src/report/snapshot.ts`, correlator, ledger, tools, allocation, MCP resolver) was changed. No dependency added.

## 11. Deferred work

Per frozen plan: per-run output directories/run IDs, timestamps on all record kinds, portable fixture configs, `smoke`/`validate`/`pack:check` scripts, packaging/LICENSE/CHANGELOG/CI, verbose diagnostics opt-in, cross-session comparisons, optimization hints, UI/dashboard, pricing, tokenizer, telemetry, durable DB. No Phase 4C-4 work was started.

## 12. Release readiness implications

The project now has truthful top-level docs, a usable quickstart, and a readable report command — material steps toward distributability. Still open for public release: no commits/tags/version history, `private:true`, no installable artifact, LICENSE/CHANGELOG/CI, hardcoded paths in dev fixtures, per-run output identity, Node 22 minimum/fresh-clone validation, conditional Phase 4C-3 status, and deferred P1/P2 engine findings.

## 13. Working-tree and commit status

Git `master`, no commits; project paths untracked. Global OpenCode config mtime unchanged (`2026-11-25 12:52:34 +0530`). No credentials, network, telemetry, publishing, or destructive cleanup.

## 14. Final adjudication against frozen acceptance criteria

All 15 acceptance criteria are satisfied: documentation is accurate; quickstart/config are usable; the formatter is readable and label-preserving; MCP rollups are derived and not double-counted; mixed v1/v2 logs and latest-valid selection are tested; session grouping and run-wide counters behave correctly; privacy holds; CLI is tested; typecheck passes; all 590 pre-existing tests remain green; 12 new tests pass; and no excluded work was introduced.

**PHASE 5 ACCEPTED.** Stop after this adjudication. No release packaging, publishing, further phase, or Phase 4C-4 progression is authorized.
