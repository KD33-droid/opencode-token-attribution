import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const configs = [
  "fixtures/opencode.phase3e-mcp.jsonc",
  "fixtures/opencode.phase3e-codemode.jsonc",
  "fixtures/opencode.phase3e-subagent.jsonc",
];

test("Phase 3E configs are isolated and credential-free", () => {
  for (const config of configs) {
    const raw = read(`./${config}`);
    assert.match(raw, /"package": "@opencode\/ai\/providers\/openai-compatible"/, config);
    assert.match(raw, /"apiKey": "fake"/, config);
    assert.match(raw, /"compaction": \{ "auto": false \}/, config);
    assert.ok(!raw.includes("/home/kd/.config/opencode/opencode.jsonc"), config);
    assert.ok(!/sk_live|Bearer [A-Za-z0-9]/.test(raw), config);
  }
});

test("MCP config declares only the local credential-free probe server", () => {
  const raw = read("./fixtures/opencode.phase3e-mcp.jsonc");
  assert.match(raw, /local-mcp-server\.mjs/);
  assert.match(raw, /"codemode": false/);
  assert.match(raw, /"protocol": "legacy"/);
  assert.match(raw, /MCP_PROBE_LOG/);
  assert.match(raw, /MCP_PROBE_MARKER/);
});

test("Code Mode and subagent configs declare required runtime flags safely", () => {
  assert.match(read("./fixtures/opencode.phase3e-codemode.jsonc"), /"action": "\*"/);
  const sub = read("./fixtures/opencode.phase3e-subagent.jsonc");
  assert.match(sub, /"probe_child"/);
  assert.match(sub, /"mode": "subagent"/);
});

test("runtime scripts use temp HOME, standalone, sentinels and privacy scans", () => {
  for (const script of [
    "validate-phase3e-mcp.sh",
    "validate-phase3e-multi.sh",
    "validate-phase3e-codemode.sh",
    "validate-phase3e-subagent.sh",
  ]) {
    const raw = read(`./${script}`);
    assert.match(raw, /mktemp -d \/tmp\/opencode\/ta-phase3e/, script);
    assert.match(raw, /export HOME="\$SMOKE\/home"/, script);
    assert.match(raw, /--standalone --auto/, script);
    assert.match(raw, /SENTINEL_PHASE3E/, script);
    assert.match(raw, /Bearer /, script);
    assert.match(raw, /sk-/, script);
    assert.ok(!raw.includes("/home/kd/.config/opencode/opencode.jsonc"), script);
  }
});

test("fixture server preserves default single-call mode and adds env-driven modes", () => {
  const raw = read("./fixtures/fake-model-server.mjs");
  assert.match(raw, /FAKE_TOOL_MODE/);
  assert.match(raw, /FAKE_EXECUTE/);
  assert.match(raw, /FAKE_SUBAGENT/);
  assert.match(raw, /call_smoke_1/);
  assert.ok(!raw.includes("console.log(payload"));
});
