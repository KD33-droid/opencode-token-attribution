# M11 — cross-platform portability audit, fixes and validation report

**Verdict:** Linux remains the only **verified** platform. macOS and Windows are **implemented but not verified** for the Node-based tooling, and the bash runtime suite is **unsupported** there. No platform is claimed as fully supported without execution on that platform. No CI exists; adding a new workflow was judged unnecessary and unverifiable here.

## Phase 0 — baseline

- Working tree at start: M10 changes (`src/report/format-snapshot.ts`, `test/m10-cli-footprint.test.ts`, `docs/m10-cli-footprint-parity-report.md`) plus three local commits ahead of `origin/master`. All preserved; no unrelated changes found.
- Host: Linux x86-64, Debian 13, kernel 6.12; Node v24.22.2; npm 11.19.1; OpenCode v2.4.2. No macOS, Windows, PowerShell or pwsh available.
- Audits: three independent read-only agents covered Node tooling, tests/runtime scripts, and CI/docs.

## Phase 1 — portability audit findings

### Fixed defects (Node tooling)

| ID | Defect | Fix |
|---|---|---|
| D1 | Bare `npm`/`opencode` fail on Windows (`.cmd` shims need shell handling) | Shared `scripts/lib/platform.mjs` `runCli`/`execCli` resolves shims from PATH and uses shell only on Windows; error codes surfaced |
| D2 | `opencode debug paths` parsed with `split(/\s+/)[1]`, truncating paths with spaces | `configDirFromPaths()` uses `/^config\s+(.+)$/m` |
| D3 | Silent POSIX config fallback could write to an unused config on Windows | `fallbackConfigDir()` uses `%APPDATA%\opencode` on Windows; visible warning on any fallback |
| D4 | Smoke isolation set only `HOME`; Windows uses `USERPROFILE`/`APPDATA` | `isolatedEnv()` sets XDG + Windows home/temp vars + `OPENCODE_TEST_HOME` for both server and model fixture |
| D5 | Blind trailing-comma regex corrupted strings like `"weird,}"` | String/comment-aware trailing-comma scanner in `config-editor.mjs` |
| D6 | Node floor `>=22` allowed versions that cannot run `.ts` entrypoints | `engines: >=22.18` and installer check raised to 22.18 |
| D7 | `renameSync` over an existing/locked file fails on Windows; symlinked config replaced | `atomicWrite()` writes through symlinks, retries via copy fallback on lock errors, restores backups atomically |
| D8 | Read→edit→write had no concurrent-change protection | Installer/uninstaller re-read and abort if the config changed; verification uses the written text |
| D9 | Doctor direct-invocation guard used exact path equality | Guard compares real paths via `realpathSync` |
| D10 | Docs said global config was "only read" by installer | Corrected in installation guide |

### Not fixed — explicitly classified

- `test/validate-*.sh` (11 scripts) are bash-only (`set -euo pipefail`), use GNU `timeout`, `mktemp -d /tmp/opencode/...`, POSIX `kill`, and emit `printf`-based marker commands. Converting them would be a rewrite of the validation suite, not a scoped portability fix, and cannot be verified here. Classified **unsupported** on macOS/Windows.
- Nine fixture `.jsonc` configs embed `/home/kd/projects/...` absolute paths. De-absolutising them requires changing the bash suite and its content assertions (multiple test files), risking unrelated churn. Classified **unsupported** outside the original checkout.
- Privacy scanners in those bash scripts hardcode `/home/kd/` and `/tmp/opencode/` patterns; on other OSes they would miss real path leaks. Covered by the unsupported classification.
- `fake-model-server.mjs` uses `printf` shell commands; Windows shell tools would not interpret them. Part of the unsupported bash suite.
- Fixed port 8765 in fixtures: shared-port collision risk, not OS-specific; left unchanged.

No attribution, allocation, estimator, CLI-report or native accounting behavior was changed.

## Phase 2 — compatibility matrix

Legend: **Verified** = executed on that OS here; **Implemented, unverified** = portable implementation present but not executed there; **Unsupported** = known blockers; **Blocked** = cannot run without unavailable infrastructure.

| Capability | Linux | macOS | Windows |
|---|---|---|---|
| Node >= 22.18 + npm install (`npm ci`) | Verified | Implemented, unverified | Implemented, unverified |
| Typecheck + full `npm test` | Verified (737/737) | Implemented, unverified | Implemented, unverified |
| CLI report (`scripts/report.ts`) | Verified | Implemented, unverified | Implemented, unverified |
| Installer / uninstaller (isolated config) | Verified | Implemented, unverified | Implemented, unverified |
| Doctor | Verified | Implemented, unverified | Implemented, unverified |
| Credential-free smoke (`scripts/smoke.mjs`) | Verified (13/13) | Implemented, unverified | Implemented, unverified |
| Fresh-tree verification | Verified (8/8) | Implemented, unverified | Implemented, unverified |
| `test/validate-*.sh` runtime scripts | Verified (11/11) | Unsupported (bash/GNU timeout/fixture paths) | Unsupported (no native shell runner) |
| Genuine TUI + native MCP validation | Verified (M8/M8.2) | Blocked (environment unavailable) | Blocked (environment unavailable) |
| CI matrix | Not present | Not present | Not present |

Smallest reasonable supported statement: **Node tooling is portable by construction and verified on Linux only; macOS/Windows are untested. The bash runtime suite is Linux-only.** No arbitrary OS-version minimums are asserted.

## Phase 3 — platform-sensitive tests

`test/m11-platform.test.ts` (9 tests): spaces/unicode temp paths, config path parsing with spaces, platform-appropriate fallback dirs, isolated env variables, atomic writes over existing files, symlink write-through (POSIX), string-safe JSONC trailing commas, config edit roundtrip with spaces/unicode, installer/uninstaller roundtrip with spaces/unicode preserving unrelated entries, doctor exit codes with isolated config. These are platform-independent unit/integration tests, not substitutes for genuine OS execution.

## Phase 4 — genuine validation

Only Linux was available. After the fixes, the full Linux suite was re-run: typecheck PASS, 737/737 tests, 11/11 bash runtime scripts, `verify:fresh` 8/8, smoke 13/13, and installer/doctor/uninstaller roundtrips with config preservation, idempotency and rollback all passed (see Phase 6). macOS and Windows validation is **pending**; no successful execution is claimed for either.

Doctor's dependency check intentionally fails for a `--skip-deps` install (no `node_modules` is copied); all other structural checks pass. A full install was validated in M9.2 and remains the supported doctor path. The rollback evidence referenced above is recorded in `docs/m9-implementation-and-validation-report.md` (isolated invalid-config test); M11 re-ran the spaces/unicode install/uninstall roundtrip and idempotency checks.

## Phase 5 — CI evaluation

No `.github/`, workflow, Makefile or other CI configuration exists. Creating a brand-new multi-OS workflow would be new infrastructure rather than use of an existing structure, and macOS/Windows jobs could not be validated here. **No CI matrix was added**, consistent with the instruction to implement one only if justified and fitting the repository.

## Phase 6 — verification (Linux, after fixes)

| Gate | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` | 737/737 PASS (728 prior + 9 M11) |
| Runtime scripts `test/validate-*.sh` | 11/11 exit 0 (Linux only) |
| `npm run verify:fresh` | 8/8 PASS |
| `npm run smoke` | 13/13 PASS |
| Installer/uninstaller isolated (spaces + unicode paths) | PASS; config preserved, idempotent |
| Doctor isolated config | PASS structural checks; exit codes preserved |
| Privacy scan of changed files | 0 credential/payload hits |

## Limitations

- macOS and Windows have not been executed; all their entries are "implemented, unverified" at best.
- The bash runtime validation suite and its absolute-path fixtures remain Linux-only.
- No CI, no release matrix, no cross-platform performance claims.
- Windows command shim resolution and `%APPDATA%` fallback follow documented Node/OpenCode conventions but are unverified on a real Windows host.
- Symlink write-through is skipped on Windows in tests due to privilege differences.
- No commits or pushes were made for M11.
