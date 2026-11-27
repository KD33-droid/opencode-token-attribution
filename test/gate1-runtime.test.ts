import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const configPath = new URL("./fixtures/opencode.gate1.jsonc", import.meta.url);
const scriptPath = new URL("./validate-phase3d-gate1.sh", import.meta.url);
const pluginPath = new URL("./fixtures/gate1-probe-plugin/index.ts", import.meta.url);

test("Gate 1 config is isolated and credential-free", () => {
  const raw = readFileSync(configPath, "utf8");
  assert.match(raw, /gate1-probe-plugin/);
  assert.match(raw, /"package": "@opencode\/ai\/providers\/openai-compatible"/);
  assert.match(raw, /"apiKey": "fake"/);
  assert.match(raw, /"mcp": \{ "servers": \{\} \}/);
  assert.ok(!raw.includes("/home/kd/.config/opencode/opencode.jsonc"));
  assert.ok(!/sk_live|Bearer [A-Za-z0-9]/.test(raw));
});

test("Gate 1 runtime script uses temp HOME and dedicated log", () => {
  const raw = readFileSync(scriptPath, "utf8");
  assert.match(raw, /mktemp -d \/tmp\/opencode\/ta-phase3d-gate1/);
  assert.match(raw, /export HOME="\$SMOKE\/home"/);
  assert.match(raw, /OPENCODE_GATE1_LOG/);
  assert.match(raw, /--standalone --auto/);
  assert.match(raw, /SENTINEL_GATE1_7b2c/);
  assert.ok(!raw.includes("/home/kd/.config/opencode/opencode.jsonc"));
  assert.match(raw, /PHASE3D_GATE1_PROBE_PASS/);
});

test("Gate 1 probe plugin records only safe metadata", () => {
  const raw = readFileSync(pluginPath, "utf8");
  assert.match(raw, /execute\.before/);
  assert.match(raw, /execute\.after/);
  assert.match(raw, /measureWeight\(event\.tool, event\.input\)/);
  assert.match(raw, /kind: "hook"/);
  assert.match(raw, /kind: "event"/);
  assert.ok(!raw.includes("input: event.input")); // never log the raw input value
  assert.ok(!raw.includes("result: event.result"));
  assert.ok(!raw.includes("message: error.message"));
});
