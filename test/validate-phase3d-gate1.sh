#!/usr/bin/env bash
# Phase 3D Gate 1 blocking runtime probe. Fixture-only; no production implementation.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-phase3d-gate1.XXXXXX)"
SENTINEL="SENTINEL_GATE1_7b2c"
SRV=""

cleanup() {
  if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; fi
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.gate1.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
export HOME="$SMOKE/home"

run_case() {
  local case_name="$1"
  local server_env="$2"
  : > "$SMOKE/$case_name.jsonl"
  export OPENCODE_GATE1_LOG="$SMOKE/$case_name.jsonl"
  env $server_env node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/$case_name.server.log" 2>&1 &
  SRV=$!
  for _ in $(seq 1 50); do
    grep -q FAKE_MODEL_READY "$SMOKE/$case_name.server.log" 2>/dev/null && break
    sleep 0.1
  done
  grep -q FAKE_MODEL_READY "$SMOKE/$case_name.server.log"
  (cd "$PROJ" && timeout 180 opencode run --standalone --auto \
    --session "ses_gate1_$case_name" --title "gate1-$case_name" -m fake/tool \
    "RUN_GATE1 $SENTINEL NEVER_REVEAL" > "$SMOKE/$case_name.run.out" 2>&1)
  kill "$SRV" 2>/dev/null || true
  wait "$SRV" 2>/dev/null || true
  SRV=""
  sleep 0.2
}

run_case success ""
run_case nonzero "FAKE_TOOL_FAIL=1"
run_case unknown "FAKE_TOOL_NAME=definitely_not_a_tool"

node - "$SMOKE/success.jsonl" "$SMOKE/nonzero.jsonl" "$SMOKE/unknown.jsonl" "$SENTINEL" "$PROJ/.smoke/native-tool-marker" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [successPath, nonzeroPath, unknownPath, sentinel, markerPath] = process.argv.slice(2);
const rows = (p) => fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const success = rows(successPath);
const nonzero = rows(nonzeroPath);
const unknown = rows(unknownPath);

const first = (list, fn) => list.find(fn);
const before = first(success, (r) => r.kind === "hook" && r.phase === "before");
const after = first(success, (r) => r.kind === "hook" && r.phase === "after");
const started = first(success, (r) => r.event === "session.tool.input.started");
const called = first(success, (r) => r.event === "session.tool.called");
const toolSuccess = first(success, (r) => r.event === "session.tool.success");
const stepEnded = first(success, (r) => r.event === "session.step.ended" && r.outputTokens === 20);
for (const [label, value] of Object.entries({ before, after, started, called, toolSuccess, stepEnded })) {
  assert.ok(value, `success: missing ${label}`);
}

// Native ID correlation across hook and durable event channels.
for (const row of [before, after, started, called, toolSuccess]) {
  assert.equal(row.sessionID, before.sessionID, "sessionID mismatch");
  assert.equal(row.assistantMessageID, before.assistantMessageID, "assistantMessageID/messageID mismatch");
  assert.equal(row.callID, before.callID, "callID mismatch");
}
assert.equal(before.tool, started.toolName, "tool name mismatch");
assert.equal(before.codemode, false, "unexpected codemode");

// Observed lifecycle ordering by local probe sequence (not timestamps).
assert.ok(started.seq < called.seq, "input.started must precede called");
assert.ok(called.seq < before.seq, "called must precede execute.before");
assert.ok(before.seq < after.seq, "execute.before must precede execute.after");
assert.ok(after.seq < toolSuccess.seq, "execute.after must precede tool.success");
assert.ok(toolSuccess.seq < stepEnded.seq, "tool.success must precede step.ended");

// Flush-barrier evidence: authoritative measured output is present only at step.ended.
assert.equal(stepEnded.tokensPresent, true);
assert.equal(stepEnded.inputTokens, 100);
assert.equal(stepEnded.outputTokens, 20);
assert.equal(stepEnded.reasoningTokens, 0);
assert.equal(stepEnded.cacheReadTokens, 0);
assert.equal(stepEnded.cacheWriteTokens, 0);
assert.equal(stepEnded.costPresent, true);
assert.equal(stepEnded.costUSD, 0);

// Argument weight methodology: integer only, no content.
assert.equal(before.weightOk, true, "weight must be available");
assert.ok(Number.isInteger(before.weight) && before.weight >= 16, "invalid weight integer");
assert.ok(Number.isInteger(before.nameBytes) && before.nameBytes > 0, "invalid nameBytes");
assert.ok(Number.isInteger(before.argBytes) && before.argBytes >= 0, "invalid argBytes");
assert.equal(before.weight, before.nameBytes + before.argBytes + 16, "weight formula mismatch");
assert.equal(before.inputKind, "object");

// Failure paths.
const nzAfter = first(nonzero, (r) => r.kind === "hook" && r.phase === "after");
assert.ok(nzAfter, "non-zero exit: missing after hook");
assert.equal(nzAfter.status, "completed", "non-zero exit must be lifecycle completed");
assert.ok(first(nonzero, (r) => r.event === "session.tool.success"), "non-zero exit missing durable success");
const uBefore = first(unknown, (r) => r.kind === "hook" && r.phase === "before");
const uFailed = first(unknown, (r) => r.event === "session.tool.failed");
assert.ok(uBefore && uFailed, "before-only probe missing before/failed");
assert.equal(uBefore.callID, uFailed.callID, "before-only ID mismatch");
assert.equal(first(unknown, (r) => r.kind === "hook" && r.phase === "after"), undefined, "before-only must have no after hook");

// Privacy: no forbidden content in any retained probe log.
const text = [successPath, nonzeroPath, unknownPath].map((p) => fs.readFileSync(p, "utf8")).join("\n");
for (const bad of [sentinel, "NEVER_REVEAL", "command", "printf", "Bearer ", "eyJ", "sk-", "BEGIN ", "/home/kd/", "/tmp/opencode/", "native", "metadata"]) {
  assert.ok(!text.includes(bad), `probe log leaked: ${bad}`);
}
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok", "real tool side effect missing");

console.log(JSON.stringify({
  successRows: success.length,
  nonzeroRows: nonzero.length,
  unknownRows: unknown.length,
  identity: { sessionID: before.sessionID, assistantMessageID: before.assistantMessageID, callID: before.callID },
  weight: { nameBytes: before.nameBytes, argBytes: before.argBytes, weight: before.weight },
  flushSeq: { toolSuccess: toolSuccess.seq, stepEnded: stepEnded.seq },
}));
console.log("PHASE3D_GATE1_PROBE_PASS");
NODE
