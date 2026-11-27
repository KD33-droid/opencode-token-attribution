#!/usr/bin/env bash
# Phase 3E Gate 3: Controlled Code Mode probe. Declares UNVERIFIED if unavailable.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-phase3e-codemode.XXXXXX)"
SENTINEL="SENTINEL_PHASE3E_cm1"
SRV=""

cleanup() {
  if [ -n "$SRV" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" 2>/dev/null || true; fi
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.phase3e-codemode.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
for name in correlator ledger attribution; do : > "$SMOKE/$name.jsonl"; done
rm -f "$PROJ/.smoke/codemode-nested-marker"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$SMOKE/correlator.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$SMOKE/ledger.jsonl"
export OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG="$SMOKE/attribution.jsonl"
export OPENCODE_FLAGS=full_codemode

FAKE_EXECUTE=1 FAKE_MODEL_PORT=8765 \
  node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/model.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/model.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/model.log"

(cd "$PROJ" && timeout 180 opencode run --standalone --auto \
  --session ses_phase3e_codemode --title phase3e-codemode -m fake/tool \
  "RUN_PHASE3E_CODEMODE $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1)

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true
SRV=""

node - "$SMOKE/attribution.jsonl" "$PROJ/.smoke/codemode-nested-marker" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [attrPath, markerPath, sentinel] = process.argv.slice(2);
const rows = fs.readFileSync(attrPath, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const toolRows = rows.filter((r) => r.kind === "tool");
const outer = toolRows.find((r) => r.toolName === "execute" && r.codemode === false);
const nested = toolRows.find((r) => r.codemode === true);

if (!outer) {
  console.log("PHASE3E_CODEMODE_UNVERIFIED");
  process.exit(0);
}

const snapshot = rows.find((r) => r.kind === "attribution_snapshot");
assert.ok(snapshot, "no attribution snapshot");
const call = snapshot.measuredSteps.flatMap((s) => s.toolCalls).find((c) => c.callID === outer.callID);
assert.ok(call, "outer execute absent from snapshot");
assert.equal(call.identity.sourceClass, "codemode_container", "outer must classify as container");
assert.equal(call.allocation.classification, "estimated", "outer allocation must be estimated");
assert.equal(snapshot.measuredSteps.every((s) => s.conservation.equalsOutput), true);
assert.equal(snapshot.measuredSteps.find((s) => s.toolCalls.includes(call)).allocation.status, "final");

if (nested) {
  assert.notEqual(nested.callID, outer.callID, "nested must have distinct native callID");
  assert.equal(nested.sessionID, outer.sessionID);
  assert.equal(nested.assistantMessageID, outer.assistantMessageID);
  const nestedCall = snapshot.measuredSteps.flatMap((s) => s.toolCalls).find((c) => c.callID === nested.callID);
  assert.ok(nestedCall, "nested call absent from snapshot");
  assert.equal(nestedCall.allocation.classification, "unavailable", "nested tokens must be unavailable");
  assert.equal(nestedCall.allocation.row?.allocated ?? 0, 0, "nested must allocate zero");
  assert.equal(fs.existsSync(markerPath), true, "nested tool side effect missing");
}

const text = fs.readFileSync(attrPath, "utf8");
for (const bad of [sentinel, "NEVER_REVEAL", "Bearer ", "eyJ", "sk-", "BEGIN ", "/home/kd/", "/tmp/opencode/", "metadata", "tools.shell", "return r"]) {
  assert.ok(!text.includes(bad), `leak: ${bad}`);
}
console.log(JSON.stringify({ outer: outer.callID, nested: nested ? nested.callID : null, conservation: true }));
console.log("PHASE3E_CODEMODE_RUNTIME_PROBE_PASS");
NODE
