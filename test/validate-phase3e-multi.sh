#!/usr/bin/env bash
# Phase 3E Gate 2: multiple tool calls in one producing step.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-phase3e-multi.XXXXXX)"
SENTINEL="SENTINEL_PHASE3E_4d8a"
SRV=""

cleanup() {
  if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; fi
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.phase3d.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
for name in correlator ledger attribution; do : > "$SMOKE/$name.jsonl"; done
for i in 0 1 2 3 4 5 6 7; do rm -f "$PROJ/.smoke/multi-marker-$i"; done

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$SMOKE/correlator.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$SMOKE/ledger.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/attribution.jsonl"

FAKE_TOOL_MODE=multi FAKE_MULTI_TOOL_COUNT=3 FAKE_MULTI_TOOL_SAME_NAME=1 FAKE_MODEL_PORT=8765 \
  node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/model.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/model.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/model.log"

(cd "$PROJ" && timeout 180 opencode run --standalone --auto \
  --session ses_phase3e_multi --title phase3e-multi -m fake/tool \
  "RUN_PHASE3E_MULTI $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1)

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true
SRV=""

node - "$SMOKE/attribution.jsonl" "$PROJ/.smoke" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [attrPath, smokeDir, sentinel] = process.argv.slice(2);
const rows = fs.readFileSync(attrPath, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const first = (list, fn) => list.find(fn);
const snapshot = first(rows, (r) => r.kind === "attribution_snapshot");
assert.ok(snapshot, "no attribution snapshot");

const step = snapshot.measuredSteps.find((s) => s.toolCalls.length > 0);
assert.ok(step, "no step with tool calls");
const calls = step.toolCalls;
const ids = calls.map((c) => c.callID);
assert.equal(new Set(ids).size, 3, "expected 3 distinct callIDs");
assert.equal(new Set(calls.map((c) => c.sessionID)).size, 1, "expected one sessionID");
assert.equal(new Set(calls.map((c) => c.assistantMessageID)).size, 1, "expected one assistantMessageID");
assert.ok(calls.every((c) => c.toolName === "shell"), "identical tool names expected");
assert.equal(snapshot.measuredSteps.length > 0, true);

// Lifecycle completion is not semantic success for all calls.
assert.ok(calls.every((c) => c.lifecycle === "COMPLETED_LIFECYCLE"));
assert.ok(calls.every((c) => c.semanticOutcome === "lifecycle_completed_unknown"));

// Distinct deterministic weights and exact conservation.
const weights = calls.map((c) => c.allocation.row?.weight).filter((w) => Number.isInteger(w));
assert.equal(weights.length, 3, "all calls should have integer weights");
assert.equal(new Set(weights).size, 3, "weights should differ for padded arguments");
assert.equal(step.allocation.output, 20);
assert.equal(step.allocation.allocated + step.allocation.unallocated, step.allocation.output, "conservation failed");
assert.equal(step.allocation.status, "final");
assert.equal(step.conservation.equalsOutput, true);
assert.ok(calls.every((c) => c.allocation.classification === "estimated"));

// Finalization happens at cleanup, not at step.ended.
const lastToolSeq = rows.reduce((max, r, i) => (r.kind === "tool" ? i : max), -1);
const firstAllocation = rows.findIndex((r) => r.kind === "allocation");
assert.ok(firstAllocation > lastToolSeq, "allocation emitted before all tool records");

for (let i = 0; i < 3; i += 1) {
  assert.equal(fs.readFileSync(`${smokeDir}/multi-marker-${i}`, "utf8").trim(), "ok", `marker ${i} missing`);
}
const text = fs.readFileSync(attrPath, "utf8");
for (const bad of [sentinel, "NEVER_REVEAL", "printf", "Bearer ", "eyJ", "sk-", "BEGIN ", "/home/kd/", "/tmp/opencode/", "metadata"]) {
  assert.ok(!text.includes(bad), `leak: ${bad}`);
}
console.log(JSON.stringify({ callIDs: ids, weights, allocation: { output: step.allocation.output, allocated: step.allocation.allocated, unallocated: step.allocation.unallocated } }));
console.log("PHASE3E_MULTI_RUNTIME_PROBE_PASS");
NODE
