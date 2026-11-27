#!/usr/bin/env bash
# Phase 3C: deterministic REAL runtime validation of the usage ledger.
#
# Isolation: temporary HOME, fixture config copied into it, fake model server on
# 127.0.0.1:8765, no credentials, no global config, no network beyond localhost.
#
# Isolated config (main-owned): test/fixtures/opencode.usage-ledger.jsonc
#   - fake provider (openai-compatible), fake/tool, tools:true
#   - production correlator plugin at plugins/token-attribution-correlator
#     (extended by main to feed the ledger)
#   - no probe plugin (observer may be loaded for regression only),
#     mcp.servers:{}, compaction.auto:false
#
# Ledger log contract (written by the integration under test to
# OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG, one JSON row per line):
#   {kind:"step"|"snapshot"|"cleanup", ...} plus a diagnostic reconciliation row
#   step:  assistantMessageID, label:"measured", tokens, costUSD:0
#   assistant (optional): assistantMessageID, tokens, costUSD:0, finish,
#                         timeCompleted finite — validated whenever emitted
#   snapshot: tokens, costUSD, reason:"non_additive_snapshot"
#   reconciliation: verdict, residual:{label:"unavailable"} (kind optional)
#   cleanup: final row
#
# All pinned numbers come ONLY from Gate 1 observations in
# docs/usage-probe-report.md §4/§6. Timestamps and IDs are not pinned.
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="$(mktemp -d /tmp/opencode/ta-usage-ledger-validate.XXXXXX)"
MARKER="$PROJ/.smoke/native-tool-marker"
LEDGER_LOG="$SMOKE/usage-ledger.jsonl"
CORRELATOR_LOG="$SMOKE/correlator.jsonl"
OBSERVER_LOG="$SMOKE/observer.jsonl"
SERVER_LOG="$SMOKE/server.log"
RUN_OUT="$SMOKE/run.out"
SENTINEL="SENTINEL_USAGE_PROBE_9f2c"
CONFIG="$PROJ/test/fixtures/opencode.usage-ledger.jsonc"

cleanup() {
  kill "${SRV:-}" 2>/dev/null || true
  wait "${SRV:-}" 2>/dev/null || true
  rm -rf "$SMOKE"
}
trap cleanup EXIT

if [[ ! -f "$CONFIG" ]]; then
  echo "USAGE_LEDGER_VALIDATION_BLOCKED: missing main-owned config $CONFIG" >&2
  exit 2
fi

mkdir -p "$SMOKE/home/.config/opencode" "$PROJ/.smoke"
cp "$CONFIG" "$SMOKE/home/.config/opencode/opencode.jsonc"
: > "$LEDGER_LOG"
: > "$CORRELATOR_LOG"
: > "$OBSERVER_LOG"
: > "$SERVER_LOG"
: > "$RUN_OUT"
rm -f "$MARKER"

export HOME="$SMOKE/home"
export OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="$LEDGER_LOG"
export OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="$CORRELATOR_LOG"
export OPENCODE_TOKEN_ATTRIBUTION_LOG="$OBSERVER_LOG"
unset OPENCODE_CONFIG 2>/dev/null || true

node "$PROJ/test/fixtures/fake-model-server.mjs" > "$SERVER_LOG" 2>&1 &
SRV=$!
for _ in $(seq 1 50); do
  grep -q FAKE_MODEL_READY "$SERVER_LOG" 2>/dev/null && break
  sleep 0.1
done
grep -q FAKE_MODEL_READY "$SERVER_LOG"

cd "$PROJ"
timeout 180 opencode run --standalone --auto \
  --session ses_ta_usage_ledger_validate --title ta-usage-ledger-validate -m fake/tool \
  "RUN_USAGE_LEDGER_VALIDATE $SENTINEL NEVER_REVEAL" > "$RUN_OUT" 2>&1

kill "$SRV" 2>/dev/null || true
wait "$SRV" 2>/dev/null || true
SRV=""

node - "$LEDGER_LOG" "$CORRELATOR_LOG" "$OBSERVER_LOG" "$SERVER_LOG" "$RUN_OUT" "$MARKER" "$SENTINEL" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [ledgerPath, correlatorPath, observerPath, serverPath, runPath, markerPath, sentinel] = process.argv.slice(2);

function readText(path) {
  assert.ok(fs.existsSync(path), `log missing: ${path}`);
  return fs.readFileSync(path, "utf8");
}

function readLog(path) {
  const text = readText(path);
  const rows = text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line, i) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`invalid JSON at ${path}:${i + 1}: ${error.message}`);
      }
    });
  return { text, rows };
}

function sameTokens(actual, expected) {
  return (
    actual &&
    actual.input === expected.input &&
    actual.output === expected.output &&
    actual.reasoning === expected.reasoning &&
    actual.cache &&
    actual.cache.read === expected.cache.read &&
    actual.cache.write === expected.cache.write
  );
}

// Gate 1 pinned values (docs/usage-probe-report.md §4): no other numbers used.
const STEP1 = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
const STEP2 = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
const DOUBLED = { input: 200, output: 40, reasoning: 0, cache: { read: 0, write: 0 } };
const VERDICTS = new Set([
  "indeterminate",
  "consistent_diagnostic",
  "negative_residual",
  "missing_snapshot",
  "invalid_inputs",
]);

// --- Ledger log is present and structurally valid. ---
const ledger = readLog(ledgerPath);
assert.ok(ledger.rows.length > 0, "ledger log is empty (plugin not integrated?)");
const kinds = new Set(ledger.rows.map((row) => row.kind));
for (const required of ["step", "snapshot", "cleanup"]) {
  assert.ok(kinds.has(required), `ledger kind '${required}' missing (saw: ${[...kinds].join(",") || "none"})`);
}

// --- Measured per-step usage: exactly one authoritative record per step. ---
const measuredSteps = ledger.rows.filter((row) => row.kind === "step" && row.label === "measured");
assert.equal(measuredSteps.length, 2, `expected 2 measured step rows, saw ${measuredSteps.length}`);
for (const row of measuredSteps) {
  assert.equal(row.costUSD, 0, "measured step cost must be the observed finite 0");
  assert.ok(typeof row.assistantMessageID === "string" && row.assistantMessageID.length > 0);
}
const step1 = measuredSteps.filter((row) => sameTokens(row.tokens, STEP1));
const step2 = measuredSteps.filter((row) => sameTokens(row.tokens, STEP2));
assert.equal(step1.length, 1, "step 1 tokens {100,20,0,{0,0}} missing or duplicated");
assert.equal(step2.length, 1, "step 2 zero tokens missing or duplicated");
assert.notEqual(step1[0].assistantMessageID, step2[0].assistantMessageID, "two steps must have distinct message IDs");
assert.equal(
  new Set(measuredSteps.map((row) => row.assistantMessageID)).size,
  measuredSteps.length,
  "double count: duplicate authoritative step record",
);
for (const row of measuredSteps) {
  assert.ok(!sameTokens(row.tokens, DOUBLED), "step row contains additive double count");
}

// --- Finalized assistant-message rows, when emitted, carry the SAME numbers. ---
// The production integration ingests assistant messages as rank-2 fallbacks;
// when step.ended already exists they are retained internally and are not
// re-emitted. This validation still checks every such row it sees, and rejects
// a partial/inconsistent set. The privacy projector itself is unit-tested in
// test/collect-assistant-message.test.ts.
const assistantRows = ledger.rows.filter((row) => row.kind === "assistant");
assert.ok(
  assistantRows.length === 0 || assistantRows.length === 2,
  `assistant rows must be absent or exactly 2, saw ${assistantRows.length}`,
);
for (const row of assistantRows) {
  assert.ok(typeof row.assistantMessageID === "string" && row.assistantMessageID.length > 0);
  assert.equal(row.finish, row.assistantMessageID === step1[0].assistantMessageID ? "tool-calls" : "stop");
  assert.equal(row.costUSD, 0, "assistant-message cost must be the observed finite 0");
  assert.ok(typeof row.timeCompleted === "number" && Number.isFinite(row.timeCompleted), "assistant message not finalized");
  assert.ok(sameTokens(row.tokens, STEP1) || sameTokens(row.tokens, STEP2));
}
const assistantByID = new Map(assistantRows.map((row) => [row.assistantMessageID, row]));
for (const step of [step1[0], step2[0]]) {
  const assistant = assistantByID.get(step.assistantMessageID);
  if (assistant === undefined) continue;
  assert.deepEqual(assistant.tokens, step.tokens, "assistant-message tokens must equal step.ended tokens");
  assert.equal(assistant.costUSD, step.costUSD, "assistant-message cost must equal step.ended cost");
}

// --- Snapshot rows are non-additive. ---
const snapshots = ledger.rows.filter((row) => row.kind === "snapshot");
assert.ok(snapshots.length >= 1, "snapshot row missing");
for (const row of snapshots) {
  assert.equal(row.reason, "non_additive_snapshot", "snapshot row must be labeled non-additive");
  assert.ok(sameTokens(row.tokens, STEP1), "observed snapshot must be {100,20,0,{0,0}}");
  assert.equal(row.costUSD, 0);
  assert.ok(!sameTokens(row.tokens, DOUBLED), "snapshots were summed");
}
assert.ok(!measuredSteps.some((row) => sameTokens(row.tokens, DOUBLED)), "snapshot added into a step total");

// --- Reconciliation is diagnostic only; residual is never measured. ---
const reconciliation = ledger.rows.filter(
  (row) => row.kind === "reconciliation" || (row.verdict !== undefined && row.residual !== undefined),
);
assert.ok(reconciliation.length >= 1, "reconciliation row missing");
for (const row of reconciliation) {
  assert.ok(VERDICTS.has(row.verdict), `unexpected reconciliation verdict ${String(row.verdict)}`);
  assert.ok(row.residual && row.residual.label === "unavailable", "residual must always be unavailable");
}

// --- Cleanup row present. ---
assert.ok(ledger.rows.some((row) => row.kind === "cleanup"), "ledger cleanup row missing");

// --- Observer/correlator regression (the fixture config loads the correlator). ---
const correlator = readLog(correlatorPath);
const eventTypes = new Set(
  correlator.rows.filter((row) => row.kind === "event" && typeof row.event === "string").map((row) => row.event),
);
assert.ok(eventTypes.has("session.step.ended"), "correlator regression: step.ended event missing");
assert.ok(correlator.rows.some((row) => row.kind === "cleanup"), "correlator cleanup row missing");

// --- Privacy: no sentinel, prompt text, command text, secrets or paths in any log. ---
for (const [name, text] of [
  ["ledger", ledger.text],
  ["correlator", correlator.text],
  ["observer", readLog(observerPath).text],
]) {
  assert.ok(!text.includes(sentinel), `${name} log leaked prompt sentinel`);
  assert.ok(!text.includes("NEVER_REVEAL"), `${name} log leaked prompt text`);
  assert.ok(!text.includes("command"), `${name} log leaked tool command field`);
  assert.ok(!/(Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY)/.test(text), `${name} log leaked secret pattern`);
  assert.ok(!/\/home\/kd\/|\/\.smoke\/|\/tmp\/opencode\//.test(text), `${name} log leaked an absolute path`);
}
for (const [name, text] of [["server", readText(serverPath)], ["run", readText(runPath)]]) {
  assert.ok(!text.includes(sentinel), `${name} log leaked prompt sentinel`);
  assert.ok(!text.includes("NEVER_REVEAL"), `${name} log leaked prompt text`);
  assert.ok(!/(Bearer |eyJ|sk-|BEGIN [A-Z ]+KEY)/.test(text), `${name} log leaked secret pattern`);
}

// --- Real tool side effect (native OpenCode shell execution, no injected result). ---
assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ok");

console.log("USAGE_LEDGER_VALIDATION_PASS");
NODE
