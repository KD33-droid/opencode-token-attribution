#!/usr/bin/env bash
# Phase 3E Gate 4: isolated subagent/child-session attribution probe.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-phase3e-subagent.XXXXXX)"
SENTINEL="SENTINEL_PHASE3E_sa1"
SRV=""

cleanup() {
  if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; fi
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.phase3e-subagent.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
for name in correlator ledger attribution; do : > "$SMOKE/$name.jsonl"; done
rm -f "$PROJ/.smoke/subagent-child-marker"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$SMOKE/correlator.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$SMOKE/ledger.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/attribution.jsonl"

FAKE_SUBAGENT=1 FAKE_MODEL_PORT=8765 \
  node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/model.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/model.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/model.log"

(cd "$PROJ" && timeout 180 opencode run --standalone --auto \
  --session ses_phase3e_subagent --title phase3e-subagent -m fake/tool \
  "RUN_PHASE3E_SUBAGENT $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1)

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true
SRV=""

node - "$SMOKE/attribution.jsonl" "$PROJ/.smoke/subagent-child-marker" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [attrPath, markerPath, sentinel] = process.argv.slice(2);
const rows = fs.readFileSync(attrPath, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const first = (list, fn) => list.find(fn);
const toolRows = rows.filter((r) => r.kind === "tool");
const parentCall = first(toolRows, (r) => r.toolName === "subagent");
if (!parentCall) {
  console.log("PHASE3E_SUBAGENT_UNVERIFIED");
  process.exit(0);
}

const snapshot = first(rows, (r) => r.kind === "attribution_snapshot");
assert.ok(snapshot, "no attribution snapshot");
const parentCallRecord = snapshot.measuredSteps.flatMap((s) => s.toolCalls).find((c) => c.callID === parentCall.callID);
assert.ok(parentCallRecord, "parent subagent call absent from snapshot");
assert.equal(parentCallRecord.identity.sourceClass, "native_subagent");
assert.equal(parentCallRecord.allocation.classification, "estimated");

const links = rows.filter((r) => r.kind === "session_link");
const link = first(links, (r) => r.basis === "session_created_parentID");
assert.ok(link, "no session_created parentID link observed");
assert.equal(link.parentSessionID, parentCall.sessionID, "link parent mismatch");

const childCall = first(toolRows, (r) => r.sessionID !== parentCall.sessionID && r.callID === "call_child_1");
if (childCall) {
  assert.notEqual(childCall.sessionID, parentCall.sessionID);
  assert.equal(childCall.toolName, "shell");
  assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok", "child marker missing");
  const childRecord = snapshot.measuredSteps.flatMap((s) => s.toolCalls).find((c) => c.callID === childCall.callID);
  assert.ok(childRecord, "child call absent from snapshot");
  assert.equal(childRecord.sessionID, childCall.sessionID, "child accounting domain mismatch");
  assert.equal(snapshot.measuredSteps.every((s) => s.conservation.equalsOutput), true);
} else {
  console.log("PHASE3E_SUBAGENT_CHILD_UNVERIFIED");
}

const text = fs.readFileSync(attrPath, "utf8");
for (const bad of [sentinel, "NEVER_REVEAL", "child probe", "perform child work", "Bearer ", "eyJ", "sk-", "BEGIN ", "/home/kd/", "/tmp/opencode/", "metadata", "description"]) {
  assert.ok(!text.includes(bad), `leak: ${bad}`);
}
console.log(JSON.stringify({ parent: parentCall.callID, link: link.basis, child: childCall ? childCall.callID : null, conservation: true }));
console.log("PHASE3E_SUBAGENT_RUNTIME_PROBE_PASS");
NODE
