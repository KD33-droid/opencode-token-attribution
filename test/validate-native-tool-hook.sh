#!/usr/bin/env bash
# Phase 2A: deterministic REAL runtime validation of execute.before/execute.after.
# Uses a local model fixture; OpenCode itself executes the native shell tool.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-hook-validate.XXXXXX)"
MARKER="$PROJ/.smoke/native-tool-marker"
SENTINEL="SENTINEL_PHASE2A_9f2c"

cleanup() {
  kill "$SRV" 2>/dev/null || true
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.tool-hook.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
: > "$SMOKE/markers.jsonl"
rm -f "$MARKER"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_LOG="$SMOKE/markers.jsonl"

node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/server.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/server.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/server.log"

cd "$PROJ"
timeout 180 opencode run --standalone --auto \
  --session ses_ta_hook_validate --title ta-hook-validate -m fake/tool \
  "RUN_NATIVE_TOOL_SMOKE $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1

node - "$SMOKE/markers.jsonl" "$MARKER" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [logPath, markerPath, sentinel] = process.argv.slice(2);
const text = fs.readFileSync(logPath, "utf8");
const rows = text.trim().split("\n").filter(Boolean).map(JSON.parse);
const before = rows.find((row) => row.kind === "tool.before");
const after = rows.find((row) => row.kind === "tool.after");

assert.ok(before, "execute.before marker missing");
assert.ok(after, "execute.after marker missing");
assert.equal(before.tool, "shell");
assert.equal(after.tool, "shell");
assert.equal(before.callID, after.callID);
assert.equal(before.sessionID, after.sessionID);
assert.equal(before.messageID, after.messageID);
assert.equal(after.status, "completed");
assert.ok(before.seq < after.seq, "before must precede after");
assert.ok(rows.some((row) => row.event === "session.tool.called" && row.callID === before.callID));
assert.ok(rows.some((row) => row.event === "session.tool.success" && row.callID === before.callID));
assert.ok(rows.some((row) => row.kind === "setup"));
assert.ok(rows.some((row) => row.kind === "cleanup"));
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok");
assert.ok(!text.includes(sentinel), "prompt sentinel leaked");
assert.ok(!text.includes("NEVER_REVEAL"), "prompt text leaked");
assert.ok(!/(Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY)/.test(text), "secret pattern leaked");
console.log("NATIVE_TOOL_HOOK_VALIDATION_PASS");
NODE
