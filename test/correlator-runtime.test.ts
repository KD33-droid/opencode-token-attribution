import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const fixtureURL = new URL("./fixtures/opencode.correlator-runtime.jsonc", import.meta.url);
const scriptURL = new URL("./validate-correlator-runtime.sh", import.meta.url);

function readFixture(): string {
  return readFileSync(fixtureURL, "utf8");
}

// Minimal JSONC comment stripper: removes line and block comments outside strings.
function stripJsoncComments(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

function parseFixture(): any {
  return JSON.parse(stripJsoncComments(readFixture()));
}

const EXPECTED_PLUGINS = [
  "/home/kd/projects/opencode-token-attribution/plugins/token-attribution",
  "/home/kd/projects/opencode-token-attribution/plugins/token-attribution-correlator",
];

test("fixture parses and contains exactly the two expected plugin paths", () => {
  const cfg = parseFixture();
  assert.ok(Array.isArray(cfg.plugins), "plugins must be an array");
  assert.equal(cfg.plugins.length, 2, "exactly two plugin entries expected");
  const paths = cfg.plugins.map((entry: any) => entry.package);
  assert.deepEqual(paths, EXPECTED_PLUGINS);
  assert.equal(new Set(paths).size, 2, "plugin paths must be distinct");
  assert.equal(cfg.plugins[0].options?.logPath, ".smoke/observer.jsonl");
  assert.deepEqual(cfg.plugins[1].options, {}, "correlator options must be empty");
});

test("fixture has empty mcp.servers and no credential-shaped strings", () => {
  const cfg = parseFixture();
  assert.deepEqual(cfg.mcp, { servers: {} });

  const raw = readFixture();
  assert.ok(!raw.includes("Bearer "), "Bearer credential shape present");
  assert.ok(!raw.includes("eyJ"), "JWT credential shape present");
  assert.ok(!raw.includes("sk-"), "OpenAI-style key shape present");
  assert.ok(!raw.includes("BEGIN "), "PEM header present");
  assert.ok(!raw.includes("PRIVATE KEY"), "PEM key present");
  assert.ok(!raw.includes("OPENCODE_CONFIG"), "unexpected config override");

  // The only credential-like field is the apiKey placeholder, which must stay "fake".
  const apiKeys = raw.match(/"apiKey"\s*:\s*"([^"]*)"/g) ?? [];
  assert.equal(apiKeys.length, 1, "exactly one apiKey field expected");
  assert.match(apiKeys[0]!, /"apiKey"\s*:\s*"fake"/);
});

test("fake provider fields are present as in the native tool-hook fixture", () => {
  const cfg = parseFixture();
  const provider = cfg.providers?.fake;
  assert.ok(provider, "fake provider missing");
  assert.equal(provider.package, "@opencode/ai/providers/openai-compatible");
  assert.equal(provider.settings?.baseURL, "http://127.0.0.1:8765/v1");
  assert.equal(provider.settings?.apiKey, "fake");
  assert.equal(provider.settings?.provider, "fake");
  assert.equal(cfg.model, "fake/tool");
  assert.equal(cfg.update, "disable");
  assert.equal(cfg.compaction?.auto, false);

  const model = provider.models?.tool;
  assert.ok(model, "fake/tool model missing");
  assert.equal(model.modelID, "tool");
  assert.equal(model.capabilities?.tools, true);
  assert.deepEqual(model.capabilities?.input, ["text"]);
  assert.deepEqual(model.capabilities?.output, ["text"]);
  assert.equal(model.limit?.context, 8192);
  assert.equal(model.limit?.output, 1024);
});

test("runtime script uses a temp HOME and never references the global config path", () => {
  const script = readFileSync(scriptURL, "utf8");

  assert.match(script, /set -euo pipefail/);
  assert.match(script, /mktemp -d \/tmp\/opencode\//);
  assert.match(script, /export HOME="\$SMOKE\/home"/);
  assert.match(script, /OPENCODE_TOKEN_ATTRIBUTION_LOG=/);
  assert.match(script, /OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG=/);
  assert.match(
    script,
    /cp "\$PROJ\/test\/fixtures\/opencode\.correlator-runtime\.jsonc" "\$SMOKE\/home\/\.config\/opencode\/opencode\.jsonc"/,
  );
  assert.match(script, /fake-model-server\.mjs/);
  assert.match(script, /FAKE_MODEL_READY/);
  assert.match(script, /opencode run --standalone --auto/);
  assert.match(script, /-m fake\/tool/);
  assert.match(script, /SENTINEL_CORRELATOR_9f2c/);
  assert.match(script, /CORRELATOR_RUNTIME_VALIDATION_PASS/);

  // Global config must be untouched and unreferenced.
  assert.ok(!script.includes("~/.config/opencode"), "global config path referenced");
  assert.ok(!script.includes("/home/kd/.config/opencode"), "global config path referenced");
  assert.ok(!script.includes("$HOME/.config/opencode"), "config must be copied into temp HOME");
  assert.ok(!script.includes("OPENCODE_CONFIG"), "config override env referenced");
});
