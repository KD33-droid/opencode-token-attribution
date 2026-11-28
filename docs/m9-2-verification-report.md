# M9.2 — committed-HEAD reproducibility verification report

**Status:** reproducible from committed HEAD. Two separated commits were created locally (no push): the MCP export fix, then the M9 implementation. A fresh clone of the resulting HEAD passes every local, isolated and clean-clone gate.

## Phase 0 — audit

- Working tree at start: four modified tracked files (`README.md`, `package.json`, `plugins/token-attribution-correlator/tui/index.ts`, `src/mcp/index.ts`) plus eleven untracked M9 files.
- Required fix: `src/mcp/index.ts` adds
  `export { normalizeMcpPayload } from "./payload-normalizer.ts";`
  The caller (`plugins/.../index.ts`) and `test/m8-2-real-session-mcp.test.ts` were already committed at `3c75295`, so a pure clone of that HEAD failed typecheck with two `TS2305` errors.
- All pending files belonged to the M8.2/M9 reproducibility and implementation work. No unrelated user changes were found or discarded.
- Report accuracy: `docs/m9-implementation-and-validation-report.md` described the export as pending at M9 validation time. It was updated to state that M9.2 commits the export first, so a clean clone reproduces all gates. README/installation wording was updated from "working-tree" to "clean-checkout" install check.

## Phase 1 — reproducibility

- The export fix was verified present in the repository source before committing.
- A clone at the fix-only commit (`488589c`) with dependencies linked passed `npm run typecheck`, proving the two `TS2305` errors are resolved by that change alone.
- A fresh clone of the final HEAD (`dfa3db7`) ran `npm ci` successfully (272 packages) and passed typecheck and all tests.

## Phase 2 — commit preparation

Proposed lists were shown before staging; no unrelated files were included.

**Commit 1 — `488589c fix: export normalizeMcpPayload from MCP barrel`**

- `src/mcp/index.ts`

**Commit 2 — `dfa3db7 feat: add local installer, diagnostics and onboarding (M9)`**

- `README.md`, `package.json`
- `plugins/token-attribution-correlator/tui/index.ts`
- `docs/installation.md`, `docs/m9-implementation-and-validation-report.md`
- `scripts/install.mjs`, `scripts/uninstall.mjs`, `scripts/doctor.mjs`, `scripts/smoke.mjs`, `scripts/verify-fresh-clone.mjs`
- `scripts/doctor.d.mts`, `scripts/lib/config-editor.mjs`, `scripts/lib/config-editor.d.mts`
- `test/m9-installability.test.ts`

**Commit 3 — this report** (added after clean-clone validation so its results are factual).

No push, tag or publish was performed.

## Phase 3 — validation

### Local validation (source tree before/at commit)

| Gate | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` | 717/717 PASS |
| `npm run verify:fresh` | 8/8 PASS |
| `npm run smoke` | 13/13 PASS |
| Installer / doctor / uninstaller on isolated config | PASS; config and unrelated plugins preserved |
| Privacy scan | 0 payload/credential hits (only detector patterns in smoke script) |

### Clean-clone validation (`/tmp/opencode/m92-clean-clone`, HEAD `dfa3db7`)

| Gate | Result |
|---|---|
| `git clone` + `npm ci` | OK (272 packages) |
| `npm run typecheck` | PASS |
| `npm test` | 717/717 PASS |
| 11 runtime scripts (`test/validate-*.sh`, sequential) | 11/11 exit 0 |
| `npm run verify:fresh` | 8/8 PASS |
| `npm run smoke` | 13/13 PASS |
| Installer against isolated config | OK; absolute registration added, backup written |
| Doctor on installed copy | PASS for registration, marker, entrypoints, `/ta-stats` slash registration, dependency version |
| Idempotent second install | registration unchanged |
| Uninstaller | registration removed, install files removed, unrelated config preserved |
| Privacy scan of install artifacts | 0 hits for `Bearer`, `sk_live`, `eyJ`, `BEGIN PRIVATE KEY` |

### Fix-only commit validation

Clone at `488589c` (export fix only): typecheck PASS — confirms the reproducibility gap is closed by the first commit alone.

## Remaining limitations

- No push was performed; local commits are not reflected on `origin/master`.
- Clean-clone validation used the same Linux environment; no cross-platform matrix.
- No real-provider or real-credential validation was added by M9.2.
- The CLI report still does not render footprint fields (unchanged scope).
