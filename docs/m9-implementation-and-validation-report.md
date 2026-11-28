# M9 — installation, activation and first-run usability report

**Status:** installer, uninstaller, doctor, credential-free smoke test and fresh-tree verification implemented. Genuine OpenCode 2.4.2 TUI confirmed `/ta-stats` discovery by palette and slash autocomplete, correct session isolation and clean privacy. No global config was modified during development or testing.

## 0. Baseline audit

- Working tree at start: `M src/mcp/index.ts` only. This is the required M8.2 `normalizeMcpPayload` export fix and was **preserved**, not treated as unrelated work.
- OpenCode `v2.4.2`; `@opencode/plugin@2.4.1`; Node 24 in this environment, declared minimum Node >= 22.
- Global config loads the plugin by absolute repository path; config SHA-256 unchanged (`bdc7f696…1823`).
- Fresh `git clone` of the committed HEAD reproduced the reported typecheck failure:
  ```
  plugins/token-attribution-correlator/index.ts(30,10): error TS2305: Module '"../../src/mcp/index.ts"' has no exported member 'normalizeMcpPayload'.
  test/m8-2-real-session-mcp.test.ts(7,10): error TS2305: same
  ```
  Root cause: the export was committed in the plugin caller/test but the `src/mcp/index.ts` export remained only in the working tree. Correct fix: keep and commit that export (now verified by `npm run verify:fresh`).
- Baseline in the working tree: typecheck PASS, 710/710 tests PASS, 11/11 runtime scripts PASS.
- `/ta-stats` convention verified against pinned declarations: plugin `tui/index.ts` resolves as the TUI part; commands are registered through `ctx.keymap.layer` with `slash: { name }` and `palette: true`; one config entry loads both server and TUI parts. Built-in `/stats` uses the same slot-rendered layer pattern. Palette/search discovery depends on metadata (`title`, `description`, `group`, `suggested`) and on starting a fresh TUI after installation.

## 1. Repository installation integrity

- No missing exports or unresolved imports remain in the working tree (typecheck PASS).
- `package-lock.json` is present; the installer uses `npm ci` for reproducible dependencies.
- `npm run verify:fresh` copies source only (no `node_modules`, `.smoke`, logs), runs `npm ci`, typecheck, full tests and structural doctor checks: **8/8 PASS** (717/717 tests in the clean copy).
- Installation documentation now describes the tested process rather than the previous manual template-only flow.

## 2. Safe local installer / uninstaller

`scripts/install.mjs` (`npm run install:plugin`):

- Verifies Node >= 22, npm and OpenCode 2.x.
- Copies the repository to `$XDG_DATA_HOME/opencode-token-attribution` by default; `--install-dir` overrides.
- Runs `npm ci` (or `--skip-deps` for a source-only copy).
- Resolves the global config directory from `opencode debug paths`, with XDG/home fallbacks; `--config` overrides for isolated tests.
- Adds an absolute plugin registration with a JSONC-safe surgical editor that preserves comments, ordering and every unrelated entry.
- Writes a timestamped backup before changing the config, verifies the result, and restores the backup on failure.
- Idempotent: a second run reports "already present (unchanged)" and creates no second backup.
- Clearly reports restart requirements and never prints payload content.

`scripts/uninstall.mjs` (`npm run uninstall:plugin`): removes only registrations matching the install path, backs up the config, verifies, and removes the install directory only when it carries the `.m9-installed` marker (`--keep-files` to preserve it).

**Isolated validation** (never touched the global config):

| Check | Result |
|---|---|
| Install into isolated config/dir | OK, registration added, backup written |
| Existing comment + two unrelated plugins preserved | confirmed byte-for-byte |
| Second install (idempotency) | registration unchanged, no new backup |
| Full install with `npm ci` | OK; doctor `dependencies` PASS (`@opencode/plugin 2.4.1`) |
| Uninstall | registration removed, unrelated entries preserved, install dir removed |
| Failure/rollback on invalid config | installer failed cleanly, no install dir left |
| Smoke against installed copy | 13/13 PASS |

## 3. TUI command discoverability

No architecture change was needed: pinned APIs and genuine runtime confirm the existing `tui/index.ts` keymap registration is valid. The reported failure is explained by installation/activation conditions, not a missing API: TUI parts load at TUI startup; headless/API sessions have no TUI slash parser; an already-running TUI does not see a newly added plugin. The installer and documentation now make the restart and TUI-only constraints explicit.

A discoverability-only metadata change was applied: command description now includes `(/ta-stats)`, and `group: "Token Attribution"` plus `suggested: true` make it findable in search. The command id, title, slash name, palette flag and slot/disposal contract are unchanged, so all existing TUI regression tests still pass.

**Genuine TUI evidence** (full install, isolated config/HOME, real pty TUI, OpenCode 2.4.2):

| Discovery check | Result |
|---|---|
| Palette lists Suggested "Token Attribution" | true |
| Palette search `ta-stats` shows the row | true |
| Palette search `Token Attribution` shows the row | true |
| Enter opens the dialog | true |
| `/ta-stats` slash autocomplete shows description | true |
| Slash check sent no model turn | true |

Dialog lines (content-free):

```text
Token Usage
Prompt 1 — 100 tokens
  Tools: shell ~69
  MCP: None
Prompt 2 — 0 tokens (-100)
  Tools: None
  MCP: None
```

`MCP: None` is honest: the MCP server was connected but no MCP tool was called. A second fresh TUI with a different session showed the honest no-session message instead of prior data, confirming session isolation. No stale snapshot was presented as current.

## 4. Diagnostics

`scripts/doctor.mjs` (`npm run doctor`) reports PASS/WARN/FAIL and exit codes 0/1/2. Checks: Node, npm, OpenCode version, config directory/file, JSONC validity, plugin registration count (including duplicates), install marker, server/TUI entrypoints, keymap slash registration, `@opencode/plugin` version, log presence/sizes and record-kind counts, session presence and snapshot availability. It uses metadata and structural counts only; it never prints prompts, arguments, results, credentials or raw session/call IDs.

## 5. Credential-free smoke test

`scripts/smoke.mjs` (`npm run smoke`) generates isolated configs with resolved absolute paths (so a fresh clone works), drives two fixture scenarios with a fake provider and a local stdio MCP server, and validates plugin setup/cleanup, native tool lifecycle, MCP identity, estimated footprints, finalized snapshots, CLI report and privacy. Output explicitly labels the results **FIXTURE-BASED**. Against the repository and against a fully installed copy: **13/13 PASS**. This does not claim genuine provider or genuine MCP runtime validation.

## 6. Documentation

- `README.md`: concise quick install, verification commands, updated compatibility and verification status, pointer to the full guide.
- `docs/installation.md`: prerequisites, supported versions/OS, install steps, exact config changes, restart requirement, first run, `/ta-stats`, live statistics, snapshots, native vs estimated, diagnostics, troubleshooting, uninstall, limitations.
- `package.json`: added `install:plugin`, `uninstall:plugin`, `doctor`, `smoke`, `verify:fresh`.

## 7. Validation summary

| Validation | Kind | Result |
|---|---|---|
| `npm run typecheck` | automated | PASS |
| `npm test` | automated | 717/717 PASS |
| `npm run verify:fresh` | isolated clean copy | 8/8 PASS |
| `npm run smoke` (repo and installed copy) | fixture-based | 13/13 PASS |
| 11 runtime scripts | isolated runtime | 11/11 PASS (re-run after M9 changes) |
| Installer idempotency / preservation / rollback / uninstall | isolated runtime | PASS |
| Doctor structural checks | automated | PASS (required checks) |
| Genuine plugin loading + `/ta-stats` discovery + dialog | genuine TUI | PASS |
| Privacy scan (installer, doctor, smoke, TUI dialog/logs) | automated + genuine | 0 payload/credential hits |

## 8. Remaining limitations

- At M9 validation time the `src/mcp/index.ts` export was still pending, so a pure clone of the then-current HEAD failed typecheck; `npm run verify:fresh` validated the working tree. M9.2 committed that export separately first, so a clean clone of the resulting HEAD now reproduces every gate below.
- Installation is validated on Linux only; no Windows/macOS matrix.
- No npm publication or public release.
- Plugin `options` are not propagated to the TUI in 2.4.2; use log-path env overrides.
- The CLI report still does not render footprint fields.
- No commit, push, tag or publish was performed.
