# M13 — publication blocker remediation report

**Status:** all in-scope technical blockers from the final publication audit have been remediated and verified on Linux. The legal/license decision is deliberately deferred to the repository owner, and the maintainer ops note is untracked but still present in Git history. No commits or pushes were performed.

> **M13.2 update:** the owner subsequently approved the **MIT License**. A standard `LICENSE`, `package.json`/lockfile metadata and README references have been added in a later commit. Statements below about a deferred license decision are historical and superseded by the M13.2 license finalization.

## 1. Summary

Remediated: internal ops note removed from the tracked tree (preserved locally), npm detection, config file permission preservation, JSONC comment preservation, uninstall marker validation, CLI/TUI footprint parity and correlation keying, shared footprint validation, Node floor alignment to `>=22.19.0`, Windows shim quoting, smoke classification, installer privacy wording, and active documentation consistency.

Not resolved by design: license selection/SPDX metadata (owner decision), history purge of the removed ops note (requires authorized history rewrite), npm publication metadata, and macOS/Windows/real-provider validation (environment unavailable).

## 2. Changes by batch

### Batch A — public repository hygiene and licensing

| Item | Status | Files | Explanation |
|---|---|---|---|
| A1 internal ops note | Done (index) | `.gitignore`, staged deletion of `docs/github-push-authentication-diagnosis.md` | `git rm --cached` + ignore rule; file still present locally. Account details no longer in tracked tree. History still contains the path — purge requires authorization. |
| A2 license decision gate | Deferred | none | No LICENSE/SPDX added. Recommendation below. |
| A3 public docs hygiene | Done | README, installation, quickstart, output-guide, AGENTS | Stale `/ta-stats`, "no commits", Node floor and release claims corrected; genuine secrets scan clean; historical reports preserved. |

**License options (decision required, nothing applied):**
- **MIT:** minimal, widely understood, maximum reuse; no explicit patent grant; little contribution-licensing guidance.
- **Apache-2.0:** explicit patent grant and defined contribution terms; longer text; slightly more overhead for an alpha.
- Recommendation: choose **Apache-2.0** if external contributions or patent concerns are expected; choose **MIT** if maximum simplicity and permissiveness are the priority. The owner must decide before publication.

### Batch B — installer, diagnostics, filesystem safety

| Item | Status | Files | Explanation |
|---|---|---|---|
| B1 npm detection | Done | `scripts/lib/platform.mjs`, `scripts/doctor.mjs`, `scripts/install.mjs` | Added `cliAvailable()` inspecting `result.error`/`status`; doctor and installer now fail closed on missing npm. |
| B2 atomic writes | Done | `scripts/lib/platform.mjs` | Mode preservation, new files `0600`, unique temp names, symlink traversal with dangling-link rejection, Windows locked-file fallback with content verification. |
| B3 JSONC comments | Done | `scripts/lib/config-editor.mjs` | Removal splices only value+separator; insertion anchors on value-bearing spans; comments before/between/after entries preserved. Fixed non-last removal and trailing-comma cases found in final review. |
| B4 uninstall safety | Done | `scripts/lib/platform.mjs`, `scripts/uninstall.mjs`, `scripts/doctor.mjs` | Marker content/identity validated, bound to installDir (legacy markers require structural proof), target must be a real non-symlink directory with plugin entrypoint, TOCTOU recheck, deletion only when matching registration removed. |

### Batch C — reporting parity

| Item | Status | Files | Explanation |
|---|---|---|---|
| C1 local footprint visibility | Done | `src/report/format-snapshot.ts` | Removed allocation gate from TUI local branch; valid footprints show under `Tools:` even when allocation unavailable; CLI unchanged and consistent. |
| C2 footprint correlation key | Done | `src/estimation/footprint.ts`, `src/estimation/index.ts`, correlator plugin | `footprintKey(sessionID, callID)` replaces bare callID; matches cross-channel group key, avoids cross-session estimate bleed without breaking cross-channel finalization. |
| C3 validator parity | Done | `src/estimation/footprint.ts`, `src/report/live-snapshot.ts`, `src/report/format-snapshot.ts` | Shared `isValidFootprint` used by both readers; malformed values never become `~0`. |

### Batch D — Node/Windows/docs

| Item | Status | Files | Explanation |
|---|---|---|---|
| D1 Node minimum | Done | `package.json`, lockfile root, installer, doctor, smoke, verify-fresh, README, installation, quickstart, AGENTS | Floor raised to `>=22.19.0` based on pinned transitive engines; helper `nodeFloorOk` injectable for tests. |
| D2 Windows executable paths | Done (unverified on Windows) | `scripts/lib/platform.mjs` | Absolute `.exe` bypasses shell; command path quoted when `shell:true`; args preserved. |
| D3 smoke limitations | Done | README, installation, m11 historical report unchanged | Fixture smoke classified Linux-only; POSIX fixture left untouched. |
| D4 installer privacy wording | Done | `scripts/install.mjs`, README, installation | Accurate statement: config read+backed up; credentials not parsed, exposed or transmitted. |
| D5 `/ta-stats` docs | Done | README, quickstart, output-guide, installation | Live-view behavior reconciled; install/backup side effect visible. |
| D6 active doc cleanup | Done | AGENTS, README, quickstart, output-guide | Test counts 749, phase M13, target 2.4.2, config-safety scope clarified; historical reports preserved. |

## 3. Test results (actually executed)

| Gate | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` | **751/751 PASS, 0 fail** (717 baseline + 11 M10 + 9 M11 + 14 M13) |
| `test/validate-*.sh` (11 scripts, sequential) | 11/11 exit 0, no orphan servers |
| `npm run verify:fresh` | 8/8 PASS |
| `npm run smoke` | 13/13 PASS (fixture-based) |
| Installer/doctor/uninstaller isolated | PASS: registration added, doctor structural checks PASS, idempotent, uninstall removes registration and marker-scoped files, unrelated entries/comments preserved |
| Rollback (invalid config) | Failed cleanly, no partial install dir |
| Restrictive config permissions | Unit test PASS (0600 preserved; new files 0600) |
| Comment preservation / uninstall safety / footprint parity | `test/m13-publication-remediation.test.ts` 14/14 PASS |
| Privacy scan | No genuine secrets; matches are sentinels/detector needles |
| Internal ops doc | Staged deletion + ignore confirmed; file preserved locally |

## 4. Independent review findings

Four read-only reviewers covered installer safety, privacy/security, reporting parity, and docs/publication hygiene. Confirmed findings and resolution:

- **HIGH — non-last registration removal produced orphan comma** (config editor): fixed by removing the value+separator slice with corrected boundary; regression tests added.
- **HIGH — insertion before comment-only trailing span produced invalid JSONC**: fixed by anchoring on the last value-bearing span; regression tests added.
- **MEDIUM — legacy markers at custom install dirs rejected**: relaxed to accept legacy identity markers with structural proof (plugin entrypoint present).
- **MEDIUM — stale verification counts / AGENTS phase / OpenCode target**: corrected.
- **LOW — installer privacy phrase literally imprecise**: retained after review because it says credentials are not *parsed, exposed or transmitted*; the full config is read/backed up, which is documented.
- Reporting reviewer: no confirmed regressions; noted informational bare-callID keying in live reader is session-scoped by construction.
- Docs reviewer: no remaining active-doc contradictions.
- Privacy reviewer: no genuine secrets or new payload logging; ops note absent from tracked tree.

## 5. Remaining publication blockers

1. **License decision (owner):** no LICENSE/SPDX; cannot be open source without it. Nothing added per instruction.
2. **History purge:** the ops note is untracked and ignored, but the file path remains in commits from `10f9e62`. A public push requires an authorized history rewrite.
3. **Git staging/commit:** all fixes are uncommitted; HEAD `1a00bc1` still contains the old code and the ops note. Publication from HEAD would not include M13.
4. **npm publication metadata:** `private: true`, no `files`/`main`/`exports`/`publishConfig` decision; required only if npm publishing is intended.
5. **Platform evidence:** macOS/Windows execution and real-provider sessions are unverified; docs state this honestly.

## 6. Git status

- Branch `master`, HEAD `1a00bc1`, ahead of `origin/master` by 4; no push.
- Staged: deletion of `docs/github-push-authentication-diagnosis.md`.
- Unstaged: 23 modified files (tooling, docs, reporting, tests, package metadata).
- Untracked: `test/m13-publication-remediation.test.ts` and this report.
- Nothing committed by M13.

## 7. Publication readiness

**Not ready.** Engineering remediation is complete and Linux-verified, but publication is blocked by the owner's license decision, the need to commit the staged/unstaged changes, and the requirement to purge the ops note from history before any public push. With those conditions satisfied, the repository would be **ready with conditions** (alpha status, Linux-only verification disclosed).

## 8. Recommended next action

Owner selects a license; then add LICENSE/SPDX metadata, commit the M13 changes (including the staged deletion), and only with explicit authorization rewrite history to remove the ops note before publishing.
