#!/usr/bin/env bash
# Phase 3C Gate 1: REAL runtime probe of OpenCode 2.4.1 usage semantics.
# Isolated HOME, credential-free local model fixture, fixture-only probe plugin.
# No global config, no network beyond localhost, no ledger implementation.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-usage-probe.XXXXXX)"
MARKER="$PROJ/.smoke/native-tool-marker"
PROBE_LOG="$SMOKE/usage-probe.jsonl"
SENTINEL="SENTINEL_USAGE_PROBE_9f2c"

cleanup() {
  kill "${SRV:-}" 2>/dev/null || true
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.usage-probe.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
: > "$PROBE_LOG"
rm -f "$MARKER"

export HOME="$SMOKE/home"
export OPENCODE_USAGE_PROBE_LOG="$PROBE_LOG"

node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/server.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/server.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/server.log"

cd "$PROJ"
timeout 180 opencode run --standalone --auto \
  --session ses_ta_usage_probe --title ta-usage-probe -m fake/tool \
  "RUN_USAGE_PROBE $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true

echo "===== OPENCODE_USAGE_PROBE_LOG ====="
cat "$PROBE_LOG"
echo "===== END OPENCODE_USAGE_PROBE_LOG ====="

node - "$PROBE_LOG" "$MARKER" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [probePath, markerPath, sentinel] = process.argv.slice(2);

const text = fs.readFileSync(probePath, "utf8");
const rows = text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
assert.ok(rows.length > 0, "probe log is empty");

const kinds = new Set(rows.map((row) => row.kind));
for (const required of ["setup", "event", "assistant", "cleanup"]) {
  assert.ok(kinds.has(required), `probe kind '${required}' missing (saw: ${[...kinds].join(",") || "none"})`);
}

const eventTypes = [...new Set(rows.filter((row) => row.kind === "event").map((row) => row.event))];
console.log("OBSERVED_EVENT_TYPES", JSON.stringify(eventTypes));
console.log("OBSERVED_ROWS", JSON.stringify(rows, null, 2));

// Values below are pinned only AFTER the first observation run (probe-first rule).
const TOOL_TOKENS = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
const ZERO_TOKENS = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
const FAKE_MODEL = { providerID: "fake", id: "tool", variant: "default" };

const events = rows.filter((row) => row.kind === "event");
const started = events.filter((row) => row.event === "session.step.started");
const ended = events.filter((row) => row.event === "session.step.ended");
const usage = events.filter((row) => row.event === "session.usage.updated");
assert.equal(started.length, 2, "expected two scripted steps");
assert.equal(ended.length, 2, "expected two terminal steps");
assert.equal(usage.length, 2, "expected two usage snapshots");
assert.equal(new Set(started.map((row) => row.assistantMessageID)).size, 2, "step message IDs must be distinct");

// step.started: model metadata and durable identity; no usage fields.
for (const row of started) {
  assert.deepEqual(row.model, FAKE_MODEL, "step.started model mismatch");
  assert.equal(row.tokensPresent, false, "step.started must not carry tokens");
  assert.equal(row.costPresent, false, "step.started must not carry cost");
  assert.ok(typeof row.assistantMessageID === "string", "step.started assistantMessageID missing");
  assert.ok(row.durable && Number.isInteger(row.durable.seq) && row.durable.seq >= 0, "durable seq missing");
  assert.equal(row.durable.version, 1, "durable version mismatch");
}

// step.ended: exact observed tokens/cost per scripted step, plus durable finality.
assert.equal(ended[0].assistantMessageID, started[0].assistantMessageID, "step1 identity mismatch");
assert.equal(ended[1].assistantMessageID, started[1].assistantMessageID, "step2 identity mismatch");
assert.equal(ended[0].finish, "tool-calls");
assert.equal(ended[1].finish, "stop");
assert.deepEqual(ended[0].tokens, TOOL_TOKENS, "step1 tokens mismatch");
assert.deepEqual(ended[1].tokens, ZERO_TOKENS, "step2 tokens mismatch");
assert.equal(ended[0].costUSD, 0, "step1 cost mismatch (unpriced fake provider)");
assert.equal(ended[1].costUSD, 0, "step2 cost mismatch (unpriced fake provider)");
for (let i = 0; i < ended.length; i++) {
  assert.ok(ended[i].durable && Number.isInteger(ended[i].durable.seq), "step.ended durable seq missing");
  assert.ok(ended[i].durable.seq > started[i].durable.seq, "step.ended seq must follow its start");
  assert.ok(Number.isFinite(ended[i].created), "step.ended created not finite");
}

// usage.updated: ephemeral cumulative snapshot, never additive, no durable ref.
for (const row of usage) {
  assert.equal(row.durable, undefined, "usage.updated must be ephemeral (no durable)");
  assert.deepEqual(row.tokens, TOOL_TOKENS, "usage.updated snapshot mismatch");
  assert.equal(row.costUSD, 0, "usage.updated cost mismatch");
}

// Assistant-message fallback visibility: finalized at both inspection triggers,
// with per-message numbers equal to the matching step.ended (not the snapshot).
const assistantRows = rows.filter((row) => row.kind === "assistant");
assert.equal(assistantRows.length, 4, "expected two messages x two triggers");
for (const row of assistantRows) {
  assert.ok(
    row.trigger === "session.step.ended" || row.trigger === "session.usage.updated",
    `unexpected assistant trigger ${row.trigger}`,
  );
  assert.equal(row.finalized, true, "assistant message not finalized at inspection");
  assert.equal(row.tokensPresent, true, "assistant tokens absent");
  assert.equal(row.costPresent, true, "assistant cost absent");
  assert.equal(row.completedPresent, true, "assistant time.completed absent");
  assert.ok(Number.isFinite(row.completed), "assistant time.completed not finite");
  assert.deepEqual(row.model, FAKE_MODEL, "assistant model mismatch");
  assert.equal(row.retryPresent, false, "unexpected retry metadata on assistant message");
  const match = ended.find((end) => end.assistantMessageID === row.assistantMessageID);
  assert.ok(match, "assistant message has no matching step.ended");
  assert.deepEqual(row.tokens, match.tokens, "assistant tokens differ from step.ended tokens");
  assert.equal(row.costUSD, match.costUSD, "assistant cost differs from step.ended cost");
  assert.equal(row.finish, match.finish, "assistant finish differs from step.ended finish");
  assert.ok(
    Math.abs(row.completed - match.created) <= 5,
    "assistant time.completed must coincide with step.ended created",
  );
}

console.log("OBSERVED_STEP_TOKENS", JSON.stringify(ended.map((row) => ({ finish: row.finish, tokens: row.tokens, costUSD: row.costUSD }))));
console.log("OBSERVED_DURABLE_SEQ", JSON.stringify({ started: started.map((row) => row.durable?.seq), ended: ended.map((row) => row.durable?.seq) }));
console.log("UNVERIFIED_TYPES", JSON.stringify(["session.step.failed", "session.compaction.ended", "session.compaction.failed", "session.idle", "session.retry.scheduled"]));

// --- Privacy: no sentinel, raw prompt text, secrets, tool command or paths. ---
assert.ok(!text.includes(sentinel), "probe log leaked prompt sentinel");
assert.ok(!text.includes("NEVER_REVEAL"), "probe log leaked prompt text");
assert.ok(!text.includes("command"), "probe log leaked tool command field");
assert.ok(!/(Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY)/.test(text), "probe log leaked secret pattern");
assert.ok(!text.includes("/home/kd/"), "probe log leaked absolute path");
assert.ok(!text.includes("/.smoke/"), "probe log leaked project path");
assert.ok(!text.includes("/tmp/opencode/"), "probe log leaked temp path");

// --- Real tool side effect. ---
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok");

console.log("USAGE_PROBE_VALIDATION_PASS");
NODE
