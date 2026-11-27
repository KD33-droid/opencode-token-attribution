import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const configPath = new URL("./fixtures/opencode.phase3d.jsonc", import.meta.url);
const scriptPath = new URL("./validate-phase3d.sh", import.meta.url);

test("Phase 3D fixture config is isolated and credential-free", () => {
  const raw = readFileSync(configPath, "utf8");
  assert.match(raw, /plugins\/token-attribution-correlator/);
  assert.match(raw, /"package": "@opencode\/ai\/providers\/openai-compatible"/);
  assert.match(raw, /"apiKey": "fake"/);
  assert.match(raw, /"mcp": \{ "servers": \{\} \}/);
  assert.ok(!raw.includes("/home/kd/.config/opencode/opencode.jsonc"));
  assert.ok(!/sk_live|Bearer [A-Za-z0-9]/.test(raw));
});

test("Phase 3D runtime script uses temp HOME and separate logs", () => {
  const raw = readFileSync(scriptPath, "utf8");
  assert.match(raw, /mktemp -d \/tmp\/opencode\/ta-phase3d/);
  assert.match(raw, /export HOME="\$SMOKE\/home"/);
  assert.match(raw, /OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG/);
  assert.match(raw, /--standalone --auto/);
  assert.match(raw, /SENTINEL_PHASE3D_4d8a/);
  assert.ok(!raw.includes("/home/kd/.config/opencode/opencode.jsonc"));
  assert.match(raw, /PHASE3D_RUNTIME_VALIDATION_PASS/);
});
