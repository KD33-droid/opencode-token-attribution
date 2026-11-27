#!/usr/bin/env bash
# Phase 3B: deterministic REAL runtime validation of the pure prompt correlator.
# Loads the passive observer and the correlator together in an isolated fixture
# config; OpenCode itself executes the native shell tool supplied by the local
# model fixture. No credentials and no network beyond localhost.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-correlator-validate.XXXXXX)"
MARKER="$PROJ/.smoke/native-tool-marker"
OBSERVER_LOG="$SMOKE/observer.jsonl"
CORRELATOR_LOG="$SMOKE/correlator.jsonl"
SENTINEL="SENTINEL_CORRELATOR_9f2c"

cleanup() {
  kill "${SRV:-}" 2>/dev/null || true
  rm -rf "$SMOKE"
}
trap cleanup EXIT

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$PROJ/test/fixtures/opencode.correlator-runtime.jsonc" "$SMOKE/home/.config/opencode/opencode.jsonc"
: > "$OBSERVER_LOG"
: > "$CORRELATOR_LOG"
rm -f "$MARKER"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_LOG="$OBSERVER_LOG"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$CORRELATOR_LOG"

node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SMOKE/server.log" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SMOKE/server.log" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SMOKE/server.log"

cd "$PROJ"
timeout 180 opencode run --standalone --auto \
  --session ses_ta_correlator_validate --title ta-correlator-validate -m fake/tool \
  "RUN_CORRELATOR_SMOKE $SENTINEL NEVER_REVEAL" > "$SMOKE/run.out" 2>&1

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true

node - "$OBSERVER_LOG" "$CORRELATOR_LOG" "$MARKER" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [observerPath, correlatorPath, markerPath, sentinel] = process.argv.slice(2);

function readLog(path) {
  const text = fs.readFileSync(path, "utf8");
  const rows = text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { text, rows };
}

function isDerivedRow(row) {
  if (row.kind === "derived") return true;
  for (const field of ["event", "eventType", "signal"]) {
    if (typeof row[field] === "string" && row[field].startsWith("collector.")) return true;
  }
  return false;
}

// --- Baseline observer: loading the second plugin did not regress it. ---
const observer = readLog(observerPath);
const before = observer.rows.find((row) => row.kind === "tool.before");
const after = observer.rows.find((row) => row.kind === "tool.after");
assert.ok(before, "observer execute.before marker missing");
assert.ok(after, "observer execute.after marker missing");
assert.equal(before.tool, "shell");
assert.equal(after.tool, "shell");
assert.equal(before.callID, after.callID);
assert.equal(before.sessionID, after.sessionID);
assert.equal(before.messageID, after.messageID);
assert.equal(after.status, "completed");
assert.ok(before.seq < after.seq, "observer before must precede after");
assert.ok(observer.rows.some((row) => row.event === "session.tool.called" && row.callID === before.callID));
assert.ok(observer.rows.some((row) => row.event === "session.tool.success" && row.callID === before.callID));

// --- Correlator log structure: prompt admission, step binding, cleanup. ---
const correlator = readLog(correlatorPath);
const kinds = new Set(correlator.rows.map((row) => row.kind));
for (const required of ["prompt", "binding", "cleanup"]) {
  assert.ok(
    kinds.has(required),
    `correlator kind '${required}' missing (saw: ${[...kinds].join(",") || "none"})`,
  );
}
// A setup row is expected but not required by this validation.

// --- Derived signals are classified and never re-ingested as source events. ---
for (const row of correlator.rows) {
  if (isDerivedRow(row)) {
    assert.equal(row.kind, "derived", "derived row must have kind 'derived'");
  }
}

const sourceEvents = new Set();
for (const row of correlator.rows) {
  if (isDerivedRow(row)) continue;
  if (typeof row.event === "string") sourceEvents.add(row.event);
}
for (const row of correlator.rows) {
  if (!isDerivedRow(row)) continue;
  if (typeof row.event === "string") {
    assert.ok(row.event.startsWith("collector."), `derived row carries source event type ${row.event}`);
    assert.ok(!sourceEvents.has(row.event), `derived row duplicates source event identity ${row.event}`);
  }
}

// Generic identity guard: if a row model exposes eventID/id, a derived row must
// not reuse a source event's identity.
const sourceIDs = new Set();
for (const row of correlator.rows) {
  if (isDerivedRow(row)) continue;
  if (row.eventID !== undefined && row.eventID !== null) sourceIDs.add(String(row.eventID));
}
for (const row of correlator.rows) {
  if (!isDerivedRow(row)) continue;
  const id = row.eventID ?? row.id ?? row.sourceEventID;
  if (id !== undefined && id !== null) {
    assert.ok(!sourceIDs.has(String(id)), `derived row duplicates source event identity ${String(id)}`);
  }
}

// --- Cleanup row present. ---
assert.ok(kinds.has("cleanup"), "correlator cleanup row missing");

// --- Privacy: no sentinel, raw prompt text, secrets, or tool command text. ---
const ct = correlator.text;
assert.ok(!ct.includes(sentinel), "correlator log leaked prompt sentinel");
assert.ok(!ct.includes("NEVER_REVEAL"), "correlator log leaked prompt text");
assert.ok(!ct.includes("command"), "correlator log leaked tool command field");
assert.ok(!/(Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY)/.test(ct), "correlator log leaked secret pattern");

assert.ok(!observer.text.includes(sentinel), "observer log leaked prompt sentinel");
assert.ok(!observer.text.includes("NEVER_REVEAL"), "observer log leaked prompt text");
assert.ok(!/(Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY)/.test(observer.text), "observer log leaked secret pattern");

// --- Real tool side effect. ---
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok");

console.log("CORRELATOR_RUNTIME_VALIDATION_PASS");
NODE
