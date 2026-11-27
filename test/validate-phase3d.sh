#!/usr/bin/env bash
# Phase 3D runtime validation. Isolated OpenCode v2.4.1 execution with fake model.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-phase3d.XXXXXX)"
SENTINEL="SENTINEL_PHASE3D_4d8a"
SRV=""

cleanup() {
  if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; fi
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.phase3d.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
for name in correlator ledger attribution; do : > "$SMOKE/$name.jsonl"; done
rm -f "$PROJ/.smoke/native-tool-marker"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$SMOKE/correlator.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$SMOKE/ledger.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/attribution.jsonl"

node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/server.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/server.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/server.log"

(cd "$PROJ" && timeout 180 opencode run --standalone --auto \
  --session ses_phase3d_runtime --title phase3d-runtime -m fake/tool \
  "RUN_PHASE3D $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1)

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true
SRV=""

node - "$SMOKE/attribution.jsonl" "$SMOKE/ledger.jsonl" "$SMOKE/correlator.jsonl" "$SMOKE/ledger.jsonl" "$SMOKE/attribution.jsonl" "$SENTINEL" "$PROJ/.smoke/native-tool-marker" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [attrPath, ledgerPath, corrPath, ledgerAgain, attrAgain, sentinel, markerPath] = process.argv.slice(2);
const rows = (p) => fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const attr = rows(attrPath);
const corr = rows(corrPath);
const ledger = rows(ledgerPath);
const first = (list, fn) => list.find(fn);

const toolRows = attr.filter((r) => r.kind === "tool");
const before = first(toolRows, (r) => r.phase === "before" || r.lifecycle === "BEFORE_ONLY" || r.lifecycle === "RUNNING" || r.lifecycle === "COMPLETED_LIFECYCLE");
const completed = first(toolRows, (r) => r.lifecycle === "COMPLETED_LIFECYCLE");
const allocation = first(attr, (r) => r.kind === "allocation");
const snapshot = first(attr, (r) => r.kind === "attribution_snapshot");
const rollup = first(attr, (r) => r.kind === "mcp_rollup");
const cleanup = first(attr, (r) => r.kind === "cleanup");
assert.ok(before, "attribution: no tool record");
assert.ok(completed, "attribution: no completed tool lifecycle");
assert.ok(allocation, "attribution: no allocation row");
assert.ok(snapshot, "attribution: no snapshot");
assert.ok(cleanup, "attribution: no cleanup");

// Native ID correlation in the persisted attribution record.
for (const row of [before, completed]) {
  assert.equal(row.sessionID, before.sessionID, "sessionID mismatch");
  assert.equal(row.assistantMessageID, before.assistantMessageID, "assistantMessageID mismatch");
  assert.equal(row.callID, before.callID, "callID mismatch");
}
assert.equal(before.codemode, false);

// Lifecycle completion is not semantic success.
assert.equal(completed.lifecycle, "COMPLETED_LIFECYCLE");
assert.equal(completed.semanticOutcome, "lifecycle_completed_unknown");

// Conservation and estimation labels.
assert.equal(allocation.output, 20, "unexpected producing step output");
assert.equal(allocation.allocated + allocation.unallocated, allocation.output, "conservation violated");
assert.equal(allocation.conservation, true);
assert.equal(allocation.status, "final");
assert.equal(snapshot.status, "final");
assert.equal(snapshot.targetVersion, "2.4.1");
assert.equal(snapshot.unattributedOutput, allocation.unallocated);
for (const step of snapshot.measuredSteps) {
  assert.equal(step.measuredOutput, step.allocation.output);
  for (const call of step.toolCalls) {
    assert.ok(call.allocation.classification === "estimated" || call.allocation.classification === "unavailable", "tool token must not be measured");
    assert.ok(["high", "medium", "low", "none"].includes(call.identity.confidence));
  }
}
// Phase 4B F4A-P0-02: MCP rollups are MCP-only. Native/subagent/container
// calls legitimately produce no rollup; any emitted bucket must carry a
// genuine MCP source class, and unresolved/high is forbidden.
const MCP_CLASSES = ["mcp_resolved", "mcp_probable", "mcp_inferred", "mcp_unresolved"];
for (const r of attr.filter((x) => x.kind === "mcp_rollup")) {
  assert.ok(MCP_CLASSES.includes(r.sourceClass), `non-MCP rollup class: ${r.sourceClass}`);
  assert.ok(!(r.unresolved === true && r.minConfidence === "high"), "unresolved/high rollup forbidden");
}
assert.ok(snapshot.limitations.some((s) => String(s).includes("estimated")));

// Separate accounting domains and privacy.
const text = [corrPath, ledgerPath, ledgerAgain, attrPath, attrAgain].map((p) => fs.readFileSync(p, "utf8")).join("\n");
for (const bad of [sentinel, "NEVER_REVEAL", "command", "printf", "Bearer ", "eyJ", "sk-", "BEGIN ", "/home/kd/", "/tmp/opencode/", "metadata"]) {
  assert.ok(!text.includes(bad), `leak: ${bad}`);
}
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok", "real tool side effect missing");

console.log(JSON.stringify({
  attrRows: attr.length,
  toolRows: toolRows.length,
  lifecycle: completed.lifecycle,
  semantic: completed.semanticOutcome,
  allocation: { output: allocation.output, allocated: allocation.allocated, unallocated: allocation.unallocated, status: allocation.status },
  snapshotStatus: snapshot.status,
}));
console.log("PHASE3D_RUNTIME_VALIDATION_PASS");
NODE
