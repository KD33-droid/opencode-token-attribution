#!/usr/bin/env bash
# Phase 3E Gate 1: isolated local MCP runtime validation.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-phase3e-mcp.XXXXXX)"
SENTINEL="SENTINEL_PHASE3E_9c41"
SRV=""

cleanup() {
  if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; fi
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.phase3e-mcp.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
for name in correlator ledger attribution; do : > "$SMOKE/$name.jsonl"; done
: > "$SMOKE/probe.jsonl"
rm -f "$SMOKE/mcp-called-marker"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$SMOKE/correlator.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$SMOKE/ledger.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/attribution.jsonl"
export MCP_PROBE_LOG="$SMOKE/probe.jsonl"
export MCP_PROBE_MARKER="$SMOKE/mcp-called-marker"

FAKE_TOOL_NAME=alpha_ping FAKE_MODEL_PORT=8765 \
  node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/model.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/model.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/model.log"

(cd "$PROJ" && timeout 180 opencode run --standalone --auto \
  --session ses_phase3e_mcp --title phase3e-mcp -m fake/tool \
  "RUN_PHASE3E_MCP $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1)

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true
SRV=""

node - "$SMOKE/probe.jsonl" "$SMOKE/mcp-called-marker" "$SMOKE/attribution.jsonl" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [probePath, markerPath, attrPath, sentinel] = process.argv.slice(2);
const rows = (p) => fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const probe = rows(probePath);
const attr = rows(attrPath);
const first = (list, fn) => list.find(fn);

assert.ok(first(probe, (r) => r.method === "tools/list"), "MCP tools/list not observed");
const call = first(probe, (r) => r.method === "tools/call");
assert.ok(call, "MCP tools/call not observed");
assert.equal(call.tool, "ping", "unexpected MCP tool name");
assert.equal(call.isError, false);
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok", "MCP tool side effect missing");

const toolRows = attr.filter((r) => r.kind === "tool");
const completed = first(toolRows, (r) => r.lifecycle === "COMPLETED_LIFECYCLE");
assert.ok(completed, "no completed tool lifecycle");
assert.equal(completed.toolName, "alpha_ping", "MCP effective tool name not observed");
assert.equal(completed.codemode, false, "MCP tool unexpectedly codemode");
assert.equal(completed.semanticOutcome, "lifecycle_completed_unknown");

const snapshot = first(attr, (r) => r.kind === "attribution_snapshot");
assert.ok(snapshot, "no attribution snapshot");
assert.equal(snapshot.targetVersion, "2.4.1");
const identities = snapshot.measuredSteps.flatMap((s) => s.toolCalls.map((c) => c.identity));
const mcpIdentity = identities.find((i) => i.sourceClass.startsWith("mcp_"));
assert.ok(mcpIdentity, "no MCP identity class observed");
assert.ok(["resolved", "probable", "inferred", "unresolved"].includes(mcpIdentity.resolution));
if (mcpIdentity.resolution === "resolved") {
  assert.equal(mcpIdentity.serverKey, "alpha", "resolved server must be raw name alpha");
  assert.equal(mcpIdentity.confidence, "high");
} else {
  assert.ok(["probable", "inferred", "unresolved"].includes(mcpIdentity.resolution));
  assert.ok(["high", "medium", "low", "none"].includes(mcpIdentity.confidence));
}
const allocation = first(attr, (r) => r.kind === "allocation");
assert.ok(allocation, "no allocation row");
assert.equal(allocation.output, allocation.allocated + allocation.unallocated, "conservation failed");
assert.equal(allocation.status, "final");

const text = [probePath, attrPath].map((p) => fs.readFileSync(p, "utf8")).join("\n");
for (const bad of [sentinel, "NEVER_REVEAL", "Bearer ", "eyJ", "sk-", "BEGIN ", "/home/kd/", "/tmp/opencode/", "metadata"]) {
  assert.ok(!text.includes(bad), `leak: ${bad}`);
}

console.log(JSON.stringify({
  mcpMethods: probe.map((r) => r.method).filter((v, i, a) => a.indexOf(v) === i),
  toolName: completed.toolName,
  resolution: mcpIdentity.resolution,
  confidence: mcpIdentity.confidence,
  allocation: { output: allocation.output, allocated: allocation.allocated, unallocated: allocation.unallocated },
}));
console.log("PHASE3E_MCP_RUNTIME_PROBE_PASS");
NODE
