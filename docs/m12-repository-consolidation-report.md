# M12 — repository consolidation and release readiness report

**Status:** consolidation complete. All M10/M11 deliverables are preserved, active documentation is reconciled with implementation, one implementation inconsistency was fixed, and the Linux validation baseline is green. No commits, pushes, releases or global-config changes were made.

## 1. Objectives

Stabilize and audit the repository after M8–M11: establish ground truth, audit hygiene/documentation/implementation/test consistency, fix only confirmed in-scope defects, and assess release readiness without feature development or publication.

## 2. Initial repository state (Phase 0)

- Branch `master`, HEAD `b9ae596`, **3 commits ahead** of `origin/master` (`3c75295`); no staged changes.
- Unstaged: 10 tracked files (M10 CLI footprint implementation + M11 portability tooling/docs) and 6 untracked files (M10/M11 reports, `platform.mjs` + its declarations, M10/M11 tests).
- Ignored artifacts: `.smoke/`, `node_modules/`, `opencode.dev.jsonc` — correctly ignored, never tracked.
- Environment: Linux x86-64 (Debian 13, kernel 6.12), Node v24.22.2, npm 11.19.1, OpenCode v2.4.2. No macOS/Windows/PowerShell available.
- No unrelated user changes were found; nothing was discarded.

## 3. Changes made by M12

M12 added no features. Fixes were limited to confirmed inconsistencies:

| File | Change |
|---|---|
| `scripts/doctor.mjs` | Node floor aligned with installer/engines: require **>=22.18** (doctor previously passed on 22.0–22.17) |
| `tsconfig.json` | Include `scripts/report.ts` so the shipped CLI entrypoint is typechecked |
| `package-lock.json` | Root name/version synced with `package.json`; root `engines` added |
| `src/privacy/scalars.ts` | Stale "deferred to Phase 3B" comment replaced with the actual self-contained/parity-tested rationale |
| `README.md` | Added explicit footprint row/limitations, MCP identity ladder, live-vs-final snapshot clarification, doctor exit codes, uninstall command, honest matrix wording |
| `docs/installation.md` | Node 22.18 prerequisite, plain `npm ci` / devDependency note, honest `verify:fresh` description |
| `docs/quickstart.md` | Corrected test count to 737/737, Node floor, OpenCode 2.4.2 target, `/ta-stats` wording, commit status |
| `AGENTS.md` | Current-phase/status paragraph updated from stale Phase 5 / 590/590 to M12 baseline |
| `docs/m11-cross-platform-report.md` | Pointer added for rollback evidence recorded in the M9 report |

Historical milestone reports were deliberately preserved.

## 4. Documentation audit

- **README:** now distinguishes native usage, allocation shares and byte-proxy footprints; states that footprints are not billing/tokenizer-exact; documents local vs MCP classification with the closed identity ladder; covers install, diagnostics, uninstall, CLI, TUI, privacy, platforms and limitations.
- **Platform claims:** verified consistent across README, `docs/installation.md` and `docs/m11-cross-platform-report.md`; no active document upgrades macOS/Windows to verified.
- **Active how-to corrections:** `docs/quickstart.md` stale claims fixed (see §3). Historical milestone reports retain their original counts and verdicts; M10/M11 are authoritative for current behavior.
- **Installer/doctor/uninstaller docs:** flags, backup semantics, idempotency, restart requirement, marker-scoped uninstall and doctor exit codes match implementation.
- **Remaining documentation note:** machine-specific absolute paths in historical docs/fixtures are classified in the M11 report and are not a current-platform defect.

## 5. Implementation and reporting consistency audit

Verified with pinned source evidence; no attribution changes were needed:

- **Native usage** is only read from validated buckets; footprints are a separate passthrough field (`plugins/.../index.ts`, `src/allocation/engine.ts`, `src/report/snapshot.ts`, `src/report/live-snapshot.ts`). No footprint enters any total.
- **Footprint classification** is `estimated|unavailable`; `combinedTokens` exists only for complete estimates; CLI prints `~N` under an explicit non-billing header and `unavailable (<reason>)` otherwise; TUI uses the same finite-value gate. Nothing is labelled `measured`.
- **MCP classification** uses the single resolver (`src/mcp/resolver.ts`) and the `mcp_` source-class boundary in both live and finalized snapshots and both formatters. `looksMcpLike` only triggers registry refresh.
- **Canonical callID selection** is shared by live and finalized paths (`src/tools/cross-channel.ts`, `src/allocation/engine.ts`); formatter dedupe is display-only and deterministic.
- **Privacy:** no raw payload logging in estimator, MCP normalization, M11 scripts or reports; `safeScalar` allowlist intact; the duplicate observer redactor is intentional and parity-tested.
- **Installer/doctor/uninstaller:** shared marker and config-editing helpers; doctor exit codes unchanged (0/1/2).

## 6. Validation results (exact commands and outcomes)

Baseline established before edits and re-run after the M12 fixes:

| Command | Result |
|---|---|
| `node --version && npm --version && opencode --version` | v24.22.2 / 11.19.1 / v2.4.2 |
| `npm ls --depth=0` | 3 devDependencies, no missing/invalid entries |
| `npm run typecheck` | PASS (now includes `scripts/report.ts`) |
| `npm test` | **737/737 PASS, 0 fail** |
| `test/validate-*.sh` (11 scripts, sequential) | **11/11 exit 0**, no failure output, no orphan servers |
| `npm run verify:fresh` | 8/8 PASS (source-only clean copy, `npm ci`, typecheck, tests, doctor structure) |
| `npm run smoke` | 13/13 PASS (credential-free, fixture-based) |
| `node scripts/install.mjs --config <isolated> --install-dir <isolated> --skip-deps` | OK; absolute registration added; timestamped backup |
| `node scripts/doctor.mjs --config <isolated> --install-dir <isolated> --json` | Required structural checks PASS; only `dependencies` FAIL because `--skip-deps` leaves no `node_modules` (expected) |
| Second installer run (idempotency) | "already present (unchanged)" |
| `node scripts/uninstall.mjs --config <isolated> --install-dir <isolated>` | Registration removed; marker-scoped files removed; unrelated entry/comment preserved |
| Invalid-config installer run (rollback) | Failed cleanly; no partial install directory |
| `node scripts/report.ts /home/kd/.smoke/attribution.jsonl` | exit 0; `ATTRIBUTION REPORT` emitted |
| Privacy scan of source/docs | No real credentials; matches are negative-test needles and detector patterns |

Environment limitations: no macOS/Windows, no PowerShell, no real-provider credentials. Genuine TUI/native MCP evidence is inherited from M8/M8.2/M10 and is historical (gitignored `.smoke` logs have since been overwritten by later smoke runs); it is not re-asserted as freshly reproduced here.

Tests skipped: none in the executable suite. macOS/Windows validation not attempted (environment unavailable).

## 7. Platform verification matrix

| Platform | Node tooling | Bash validation suite | Genuine runtime/TUI/MCP |
|---|---|---|---|
| Linux | Verified | Supported (11/11) | Evidence in M8/M8.2/M10 reports |
| macOS | Implemented, unverified | Unsupported | Unverified |
| Windows | Implemented, unverified | Unsupported | Unverified |

No CI exists; no matrix was added in M11 or M12.

## 8. Known limitations and remaining issues

- macOS/Windows are unimplemented-verified only; no execution evidence exists.
- Bash runtime scripts and their absolute-path fixtures remain Linux-only.
- No real-provider end-to-end session; all runtime validation used credential-free fixtures.
- No published release, LICENSE, CI or multi-OS install matrix.
- Historical reports contain superseded counts/claims by design; M10/M11/M12 are authoritative.
- `docs/github-push-authentication-diagnosis.md` is an internal ops note with account details; exclude from any future public docs set.
- M11 report's genuine-value example is historical, not reproducible from current `.smoke` contents.

## 9. Final repository status

- `master`, HEAD `b9ae596`, ahead of `origin/master` by 3 commits; no push.
- Working tree: 15 modified files + 6 untracked M10/M11 deliverables (all listed in §3 and Phase 0). No staged changes. M12's own change is this report plus the scoped fixes in §3.
- No user changes lost; no destructive Git operations.

## 10. Recommended next step

Human review of the consolidated tree, then commit the M10/M11/M12 changes if authorized. Before any publication: obtain real-provider and macOS/Windows evidence, add a CI matrix and LICENSE, and decide what historical/internal docs to exclude.

## 11. Release-readiness checklist

| Item | Classification |
|---|---|
| Reproducibility (`verify:fresh`, `npm ci`) | PASS WITH LIMITATIONS (Linux working tree) |
| Installation / uninstallation / config preservation / rollback | PASS (isolated Linux) |
| Diagnostics and exit codes | PASS |
| Typecheck / unit suite / runtime scripts | PASS (Linux) |
| CLI + TUI footprint consistency | PASS (code + tests; genuine evidence historical) |
| Privacy boundaries | PASS (no real secrets; report-attested) |
| Documentation consistency with implementation | PASS after M12 fixes |
| Historical reports preserved | PASS |
| macOS / Windows genuine execution | NOT VERIFIED |
| Real-provider validation | NOT VERIFIED |
| CI matrix | NOT VERIFIED (absent) |
| Public release / license / push authorization | BLOCKED |

**Verdict:** **Ready for final human review.** Not ready for publication.
