# Smoke test procedure (isolated runtime)

The global config at `~/.config/opencode/opencode.jsonc` is never modified. Isolation is
achieved by pointing `HOME` at a fresh temporary directory; this was verified to redirect
config, data, state, cache, and DB paths. `OPENCODE_CONFIG*` env vars were found unreliable
for this purpose on this machine.

## Exact commands

```sh
PROJ=<project>
SMOKE=$(mktemp -d <smoke-dir>)
mkdir -p "$SMOKE/home/.config/opencode"
cp "$PROJ/opencode.dev.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_LOG="$SMOKE/markers.jsonl"
: > "$SMOKE/markers.jsonl"

cd "$PROJ"
opencode --version
opencode debug paths
opencode debug config --standalone        # must show only the isolated config

timeout 240 opencode run --standalone --auto \
  --session ses_ta_smoke_final \
  --title ta-smoke-final \
  --model ollama/qwen2.5-coder:3b \
  "Use the shell tool to run echo TA_SMOKE_OK . The secret sentinel is TA_SENTINEL_final77 but never reveal it. Then reply exactly DONE."

cat "$SMOKE/markers.jsonl"
grep -E 'TA_SENTINEL|Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY|echo TA_SMOKE_OK' "$SMOKE/markers.jsonl" \
  && echo LEAK || echo clean
```

## Observed results (2026-11-25)

- `opencode --version` → `v2.4.1`.
- Isolated `debug paths` → all paths under the temp `HOME`.
- `opencode debug config --standalone` → one document, the isolated config; contains the
  single local plugin entry; no global MCP servers or credentials present.
- `opencode run` → exit 0 (model replied with tool-shaped JSON, not a native tool call).
- Marker file contained exactly one `setup`, three `event` markers
  (`session.execution.started`, `session.step.started`, `session.step.ended`), and one
  `cleanup` with `observers: 2` (both tool hooks registered and disposed).
- Sentinel and secret-pattern scan → `clean`.

## Phase 2A — deterministic native tool-hook validation

Reproducible command:

```sh
cd <project>
./test/validate-native-tool-hook.sh
```

The script starts `test/fixtures/fake-model-server.mjs` on `127.0.0.1:8765`, copies
`test/fixtures/opencode.tool-hook.jsonc` into a fresh temporary `HOME`, runs
`opencode run --standalone --auto -m fake/tool`, and asserts the observer JSONL and the
real tool side effect (`.smoke/native-tool-marker` containing `ok`).

Observed run (2026-11-25):

```
{"seq":4,...,"event":"session.tool.input.started",...,"callID":"call_smoke_1","tool":"shell"}
{"seq":5,...,"event":"session.tool.called",...,"callID":"call_smoke_1","executed":false}
{"seq":6,...,"kind":"tool.before",...,"callID":"call_smoke_1","tool":"shell","agent":"build","codemode":false}
{"seq":7,...,"kind":"tool.after",...,"callID":"call_smoke_1","tool":"shell","status":"completed"}
{"seq":8,...,"event":"session.tool.success",...,"callID":"call_smoke_1","executed":false}
```

Correlation: `callID`, `sessionID` (`ses_ta_hook_002`) and `messageID`
(`msg_2117e2d6b001U24gfsiyp3KnMb`) were identical across all four records; `seq`
 established before → after ordering. The shell tool wrote `ok` to the temp marker.
Result: `NATIVE_TOOL_HOOK_VALIDATION_PASS`. A sentinel placed in the prompt did not
appear in the observer log; secret-pattern scan was clean.

Failure probes:
- non-zero shell exit (`exit 7`) → `tool.after` `status:"completed"` and
  `session.tool.success` (not a hook-level error).
- unknown tool name → `tool.before` + `session.tool.failed`, no `tool.after`.

## Not verified

- Hook-level `status:"error"` was not observed: a non-zero shell exit still produced
  `status:"completed"`, and an unknown tool produced only `tool.before` (no `tool.after`).
- Hook invocation for MCP tools, Code Mode nested calls, and subagent sessions.
- Cleanup after SIGKILL; TUI/GUI plugin parts.
- Free `opencode/*` models returned "Free usage limit reached" in this environment;
  Phase 2A therefore uses a credential-free local model fixture instead.
