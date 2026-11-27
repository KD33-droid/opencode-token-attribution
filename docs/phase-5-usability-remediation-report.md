# Phase 5 usability remediation report — isolated first-run friction

**Status:** remediation and verification complete. No implementation phase, packaging, publishing, global config change, or commit.
**Scope:** the six findings from `docs/phase-5-isolated-validation-report.md` only.

## 1. Findings addressed

1. Quickstart's documented relative plugin path failed to load the plugin.
2. The absolute-path fallback worked but was not the primary documented path.
3. `.smoke/` prerequisite for fixture marker generation was undocumented/fragile.
4. Permission `echo *` did not match the fixture's `printf` command.
5. Report-script instruction was stale.
6. Isolated copy/test procedure required `scripts/report.ts` and was unclear.

## 2. Root cause of relative plugin path failure

OpenCode v2.4.1 resolves plugin specifiers beginning with `./` or `../` relative to the **config document's own directory**, not the process working directory. Local binary evidence showed `dirname(config.path)` as the resolution base before `resolve(b, target)`.

The old quickstart saved `opencode.attribution.jsonc` at the project root but then copied it into `$SMOKE/home/.config/opencode/opencode.jsonc`. OpenCode therefore looked for `$SMOKE/home/.config/opencode/plugins/token-attribution-correlator`, which did not exist, while the real plugin remained at the project root. Plugin-load failure is non-fatal: sessions exited 0 with no correlator output. An absolute path worked only because it bypassed that resolution base.

**No plugin source change was needed or made.**

## 3. Changes made

- Added verified template `opencode.attribution.jsonc` at the project root. It keeps the relative plugin path beside `plugins/`, registers only the canonical correlator, has no credentials/MCP servers, and allows both `printf *` (fixture) and `echo *` shell commands.
- Rewrote `docs/quickstart.md` steps 1–3:
  - Keep the config at the project root; do not copy it into the isolated HOME.
  - Select it with `export OPENCODE_CONFIG="$PWD/opencode.attribution.jsonc"`; fresh `HOME` still isolates data/state/cache/DB/log/repo paths.
  - Documented the symlink fallback if the config must live inside the isolated HOME.
  - Explicit `mkdir -p ... .smoke` and explanation of the redirect prerequisite.
  - Debug guidance for `loading plugin` / `failed to load plugin` in the isolated OpenCode log.
- Hardened `test/fixtures/fake-model-server.mjs` with `mkdirSync(new URL("../../.smoke/", import.meta.url), { recursive: true })`, so fixture markers work from a fresh checkout or isolated copy without a manual `.smoke/` prerequisite.
- Corrected permission guidance: `printf *` (plus `echo *`) instead of `echo *` alone, with an explanation that OpenCode matches the full shell command string.
- Corrected stale report-script text: `npm run report` is wired in `package.json`.
- Changed the documented report command to use the actual configured log path:
  `npm run report -- "${OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG:-.smoke/attribution.jsonl}"`.
- Added an "Optional: validating from an isolated project copy" section explaining that the whole checkout (including `scripts/report.ts`, `src/report/format-snapshot.ts`, `src/privacy/scalars.ts`, and `package.json`) must be copied.
- Updated `README.md` current status to Phase 5 ACCEPTED, Phase 4C-3 conditional baseline, and 602/602 tests.
- Created this report.

## 4. Verification performed and actual results

- `npm run typecheck`: **PASS**.
- `npm test`: **602/602 PASS, 0 fail**.
- All 11 credential-free runtime scripts exit 0, including `validate-native-tool-hook.sh` and `validate-usage-ledger.sh`, after the fixture change.
- Fresh isolated verification in `<smoke-dir>*`:
  - Synthetic project copy had **no `.smoke/` directory** before the run.
  - Config stayed at the copy root; `OPENCODE_CONFIG` pointed to it; `HOME` was a fresh temp dir.
  - `opencode debug config --standalone` listed the project-root config document with relative plugin path.
  - Fake model server on `127.0.0.1:8765` used `apiKey:"fake"`; no real credentials.
  - Session exit 0; correlator `setup` lines: **1**; `attribution_snapshot` lines: **1**.
  - `.smoke/` and `.smoke/native-tool-marker` were created automatically by the fixture fix.
  - Tool call executed with permission `printf *`; no permission denial in the run output.
  - `npm run report -- <isolated attribution log>` exit 0; report showed schema v2, status FINAL, measured output 20 with estimated allocation 20, and classification labels intact.
  - Privacy scan of report output: clean of prompt strings, `Bearer`, `sk-`, `eyJ`, key headers, `<home>/` and temp paths.
- Temporary environment removed after verification; global config hash unchanged.
- Documentation command/paths checked against actual repository files; no stale "not an attribution engine" or "available once Main wires" phrases remain.

## 5. Remaining limitations

- Free `opencode/*` models may still be rate-limited; the quickstart explicitly allows substituting an available model or local fixture.
- Fresh-clone Node 22 minimum and non-2.4.1 OpenCode compatibility remain untested.
- No packaging, publication, LICENSE, CHANGELOG, CI or clean-install matrix was added.
- MCP, subagent, Code Mode, multi-tool, live duplicate/reordered delivery, SIGKILL cleanup, and comprehensive network auditing were not retested here; earlier phase limitations remain.
- `OPENCODE_CONFIG` selects the config document but does not itself isolate state; the fresh `HOME` is still required. This is now documented.
- The fixture robustness change is narrow: it creates `.smoke/` relative to the fixture file, not arbitrary paths used by user-supplied tool commands.

## 6. Files changed

- `opencode.attribution.jsonc` (new, verified template).
- `docs/quickstart.md` (corrected setup, permissions, report command, isolated-copy section).
- `docs/output-guide.md` — not changed.
- `README.md` (status/test-count alignment).
- `test/fixtures/fake-model-server.mjs` (fixture directory creation).
- `docs/phase-5-usability-remediation-report.md` (new).

No engine source, production collector/correlator/ledger/tool/MCP/allocation/report code, CLI implementation, tests, runtime scripts, fixtures other than the one safety fix, dependencies, or global config were changed. No commits were made.

## 7. Confirmations

- Global config mtime and hash unchanged: `2026-11-25 12:52:34 +0530`, `7403df735c4a05dba92e5042f3009d0fedebb0f0c1bd1880e63e9c554712e3d9`.
- Git: `master`, no commits; project paths untracked.
- No credentials, network/telemetry additions, publishing, Phase 4C-4, or further phase work.

## 8. Adjudication

All six targeted findings are remediated and verified with a fresh isolated setup. The corrected primary path is copy-pasteable and tested; the fixture no longer requires an undocumented manual directory; permissions match the fixture command; report instructions are current. **Remediation complete.** Stop here and await explicit authorization for the next task.
