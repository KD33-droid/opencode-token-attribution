import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_URL = new URL("./validate-usage-ledger.sh", import.meta.url);
const script = readFileSync(fileURLToPath(SCRIPT_URL), "utf8");

test("runtime script isolates HOME and copies the main-owned fixture config into it", () => {
  assert.match(script, /SMOKE="\$\(mktemp -d \/tmp\/opencode\/ta-usage-ledger-validate\.XXXXXX\)"/);
  assert.match(script, /mkdir -p "\$SMOKE\/home\/\.config\/opencode"/);
  assert.match(script, /export HOME="\$SMOKE\/home"/);
  assert.match(script, /cp "\$CONFIG" "\$SMOKE\/home\/\.config\/opencode\/opencode\.jsonc"/);
  assert.match(script, /CONFIG="\$PROJ\/test\/fixtures\/opencode\.usage-ledger\.jsonc"/);
  assert.ok(!script.includes("opencode.usage-probe.jsonc"), "must not load the Gate 1 probe config");
});

test("runtime script never touches global config or OPENCODE_CONFIG", () => {
  assert.ok(!script.includes("~/.config/opencode"), "global config path present");
  assert.ok(!script.includes("/home/kd/.config/opencode"), "global config path present");
  assert.ok(!/OPENCODE_CONFIG=/.test(script), "OPENCODE_CONFIG override present");
  assert.match(script, /unset OPENCODE_CONFIG/);
});

test("runtime script uses a separate ledger log env var", () => {
  assert.match(script, /OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG="\$LEDGER_LOG"/);
  assert.match(script, /LEDGER_LOG="\$SMOKE\/usage-ledger\.jsonl"/);
  assert.match(script, /OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG="\$CORRELATOR_LOG"/);
  assert.ok(!script.includes("OPENCODE_USAGE_PROBE_LOG"), "probe log env must not be used");
  assert.match(script, /OPENCODE_TOKEN_ATTRIBUTION_LOG="\$OBSERVER_LOG"/);
  assert.ok(!script.includes("OPENCODE_TOKEN_ATTRIBUTION_LOG=.smoke"), "observer must stay in temp HOME");
});

test("runtime script carries the sentinel and full privacy scan patterns", () => {
  assert.match(script, /SENTINEL="SENTINEL_USAGE_PROBE_9f2c"/);
  assert.match(script, /NEVER_REVEAL/);
  assert.match(script, /Bearer /);
  assert.match(script, /eyJ/);
  assert.match(script, /sk-/);
  assert.match(script, /"command"/);
  assert.ok(script.includes("home\\/kd\\/"), "absolute home path pattern missing");
  assert.ok(script.includes("tmp\\/opencode\\/"), "temp path pattern missing");
});

test("runtime script pins only Gate 1 observed usage values", () => {
  assert.match(script, /const STEP1 = \{ input: 100, output: 20, reasoning: 0, cache: \{ read: 0, write: 0 \} \}/);
  assert.match(script, /const STEP2 = \{ input: 0, output: 0, reasoning: 0, cache: \{ read: 0, write: 0 \} \}/);
  assert.match(script, /row\.costUSD, 0/);
  assert.match(script, /label === "measured"/);
  assert.match(script, /"non_additive_snapshot"/);
  assert.match(script, /residual\.label === "unavailable"/);
  assert.ok(!/costUSD: (?!0)/.test(script), "unpinned cost value present");
});

test("runtime script asserts the ledger row contract and real tool side effect", () => {
  for (const kind of ["step", "assistant", "snapshot", "reconciliation", "cleanup"]) {
    assert.ok(script.includes(`"${kind}"`), `missing ledger kind assertion: ${kind}`);
  }
  assert.match(script, /fake-model-server\.mjs/);
  assert.match(script, /8765/);
  assert.match(script, /native-tool-marker/);
  assert.match(script, /readFileSync\(markerPath, "utf8"\)\.trim\(\), "ok"/);
  assert.match(script, /USAGE_LEDGER_VALIDATION_PASS/);
});
