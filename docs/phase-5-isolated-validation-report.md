# Isolated end-to-end validation report — token attribution plugin

**Status:** validation complete. No implementation, documentation edit, dependency change, config change, commit or release action was performed.
**Overall verdict:** **PASS WITH LIMITATIONS** — the plugin produced attribution artifacts and the documented report command worked from a synthetic, isolated first-user setup, but the quickstart's primary relative plugin path failed and required its documented absolute-path fallback.

## 1. Environment used

- OpenCode CLI `v2.4.1`; Node `v24.22.2`; npm present.
- Synthetic project copy under `<smoke-dir>/project` (created for this test, later removed).
- Isolated `HOME=<smoke-dir>/home` with config at `$HOME/.config/opencode/opencode.jsonc`.
- Synthetic local model: fake OpenAI-compatible fixture on `127.0.0.1:8765`, model `fake/tool`, `apiKey:"fake"` (fixture value, no real credential).
- Log paths overridden inside the temp environment:
  - `OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG`
  - `OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG`
  - `OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG`
- No real project data, real prompts, credentials, external services or global config used.

## 2. Isolation verification

- `opencode --version` → `v2.4.1`.
- `opencode debug paths` showed `home`, `data`, `cache`, `config`, `state`, `bin`, `log`, `repos`, and `db` under the temporary HOME; `tmp` was `/tmp/opencode`.
- `opencode debug config --standalone` showed only the isolated config document; the fixture `apiKey` was masked as `***`.
- `OPENCODE_CONFIG` and `OPENCODE_CONFIG_DIR` were unset.
- Global config hash before and after: `7403df735c4a05dba92e5042f3009d0fedebb0f0c1bd1880e63e9c554712e3d9`; mtime unchanged (`2026-11-25 12:52:34 +0530`).
- **Classification: PASS.**

## 3. Quickstart outcome

- Followed `docs/quickstart.md` and `README.md` as written.
- The documented config with `"package": "./plugins/token-attribution-correlator"` loaded no plugin: two sessions exited 0 but produced zero log lines. The quickstart itself anticipates this ("if absent, plugin path resolution differs ... point at your checkout").
- Retried with the documented absolute-path fallback pointing at the synthetic project copy. Plugin loaded: 2 `setup` lines, 2 `attribution_snapshot` lines.
- Additional undocumented steps discovered:
  1. The fake-model fixture's shell command writes `.smoke/native-tool-marker`, so the project copy needed a `.smoke/` directory; quickstart does not mention this.
  2. Quickstart's example permission `"shell", "resource": "echo *"` did not match the fixture's `printf`; permission had to be broadened to `"*"` for the synthetic tool call.
  3. Quickstart still says the report command is "available once Main wires the `report` script"; Phase 5 has wired it, so that sentence is stale.
  4. For an isolated project copy, `scripts/report.ts` had to be copied into the synthetic tree; in the normal checkout it is already present.
- **Classification: FAIL for the primary documented path; PASS WITH LIMITATIONS after the documented fallback.**

## 4. Plugin loading outcome

- Correlator setup marker present twice (two sessions).
- Correlator, ledger, and attribution logs generated: 38, 12, and 14 lines respectively.
- **Classification: PASS WITH LIMITATIONS** (absolute plugin path required in this OpenCode build).

## 5. Synthetic activity outcome

- Session 1 (`ses_e2e_three`): harmless prompt, one real shell tool invocation, tool marker created, measured output 20 tokens, estimated tool allocation 20 tokens.
- Session 2 (`ses_e2e_four`): harmless prompt, completed successfully, but the scripted model produced no tool call; snapshot contains one zero-output step.
- No credentials, private files or external services were accessed.
- **Classification: PASS WITH LIMITATIONS** (multiple prompts and one completed session with a tool call; second session had no tool).

## 6. Attribution artifact verification

- Correlator kinds: `setup:2`, `prompt:4`, `event:20`, `derived:7`, `binding:3`, `cleanup:2`.
- Ledger kinds: `setup:2`, `snapshot:3`, `step:3`, `reconciliation:2`, `cleanup:2`.
- Attribution kinds: `setup:2`, `tool:5`, `allocation:3`, `attribution_snapshot:2`, `cleanup:2`.
- Latest snapshot: `schemaVersion:2`, `status:"final"`, no finality reasons, 7 verbatim limitations, run-wide counters all zero.
- Earlier snapshot: one measured step output `20`, one estimated allocation row `20` with byte-proxy weight `72`, conservation `true`, tool `call_smoke_1` lifecycle `COMPLETED_LIFECYCLE` with estimated classification.
- Session IDs coherent (`ses_e2e_three`, `ses_e2e_four`); no cross-session ID mixing observed.
- No fabricated usage: zero-output steps remained zero; unavailable-steps count zero; no MCP rollups emitted because no MCP was configured.
- **Classification: PASS.**

## 7. CLI report outcome

Command exercised exactly as documented from the synthetic project: `npm run report -- $SMOKE/logs/attribution.jsonl`.

- Exit 0; output readable.
- Selected schema version 2; status `FINAL` appeared before the numeric breakdown.
- `CLASSIFICATION` legend clearly separated measured, estimated, unavailable and unallocated.
- Latest snapshot (`ses_e2e_four`) selected, confirming latest-valid selection.
- MCP rollup section empty and explicitly labelled "not a token addend"; no double counting.
- Run-wide counters printed once, explicitly "not split per session".
- All 7 limitations printed verbatim.
- **Classification: PASS WITH LIMITATIONS** (latest snapshot had zero measured output; MCP/unavailable/historical-v1 paths were verified by unit tests, not by this generated log).

## 8. Privacy and isolation findings

- Report output scanned for `TA_E2E_OK`, `TA_E2E_SECOND`, `printf ok`, `Bearer`, `sk-`, `eyJ`, key headers, `<home>/` and `/tmp/opencode/`: clean.
- Generated JSONL logs scanned for credential patterns and global config paths: clean.
- The fake-model server log showed only local OpenAI-compatible endpoint requests from OpenCode; no unexpected external request was observed. This is **not** a comprehensive network audit.
- Global config unchanged; no real user data touched; all test data stayed under the temp directory.
- **Classification: PASS WITH LIMITATIONS** (no comprehensive network verification performed).

## 9. New-user friction

1. Relative plugin path in config did not load the plugin; fallback absolute path was required.
2. `.smoke/` directory prerequisite for the tool fixture was undocumented.
3. Permission resource `echo *` did not match fixture `printf`; broad `*` needed.
4. Quickstart's report-script sentence is stale after Phase 5.
5. Quickstart does not explain credential-free local model setup; free-model rate limits are mentioned but no paste-ready local fixture config is given.
6. A new user must understand that the observer alone never produces a reportable snapshot; quickstart explains this well.
7. Snapshot emitted only at cleanup; quickstart explains this well.
8. "No file" can mean misconfigured path because writes are swallowed; quickstart explains this well.

## 10. Untested functionality

- Real/free OpenCode models (rate-limit avoidance).
- MCP servers, Code Mode nested calls, subagents, multi-tool calls, retries, conflicts, malformed authoritative usage, saturation/eviction under live load.
- Live duplicate/reordered delivery, SIGKILL cleanup, host cleanup invocation timing.
- Fresh clone at another path, Node 22 minimum, non-2.4.1 OpenCode compatibility.
- Mixed v1/v2 handling against actual historical logs (covered by CLI unit tests only).

## 11. Cleanup verification

- Removed only `<smoke-dir>` and the temp path pointer.
- Temporary environment confirmed absent.
- Global config hash and mtime unchanged after cleanup.
- Project working tree unchanged (`master`, no commits, no source/config changes).
- `npm test` remained PASS after cleanup.
- **Classification: PASS.**

## 12. Overall verdict

**PASS WITH LIMITATIONS.** The plugin works end-to-end in an isolated synthetic environment: it loads, generates correlator/ledger/attribution JSONL, emits snapshots, and the documented CLI produces a readable, classification-preserving report. The primary documented relative plugin path failed and required the quickstart's own absolute-path fallback; several fixture-level prerequisites were undocumented. These are usability blockers for a polished first-run experience but not integrity failures. No implementation or release progression is authorized by this validation.
