import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const fixtureURL = new URL("./fixtures/opencode.usage-probe.jsonc", import.meta.url);
const scriptURL = new URL("./validate-usage-probe.sh", import.meta.url);
const pluginURL = new URL("./fixtures/usage-probe-plugin/index.ts", import.meta.url);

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

const PROBE_PLUGIN =
  "/home/kd/projects/opencode-token-attribution/test/fixtures/usage-probe-plugin";

test("fixture contains the credential-free fake provider and only the probe plugin", () => {
  const cfg = parseFixture();
  assert.ok(Array.isArray(cfg.plugins), "plugins must be an array");
  assert.deepEqual(
    cfg.plugins.map((entry: any) => entry.package),
    [PROBE_PLUGIN],
    "only the fixture probe plugin may be loaded",
  );
  assert.deepEqual(cfg.plugins[0].options, {}, "probe options must be empty");

  const provider = cfg.providers?.fake;
  assert.ok(provider, "fake provider missing");
  assert.equal(provider.package, "@opencode/ai/providers/openai-compatible");
  assert.equal(provider.settings?.baseURL, "http://127.0.0.1:8765/v1");
  assert.equal(provider.settings?.apiKey, "fake");
  assert.equal(provider.settings?.provider, "fake");
  assert.equal(cfg.model, "fake/tool");
  assert.equal(cfg.compaction?.auto, false);
  assert.equal(cfg.update, "disable");

  const model = provider.models?.tool;
  assert.ok(model, "fake/tool model missing");
  assert.equal(model.modelID, "tool");
  assert.equal(model.capabilities?.tools, true);
  assert.deepEqual(model.capabilities?.input, ["text"]);
  assert.deepEqual(model.capabilities?.output, ["text"]);
});

test("fixture has empty MCP servers and no credential or global-config strings", () => {
  const cfg = parseFixture();
  assert.deepEqual(cfg.mcp, { servers: {} });

  const raw = readFixture();
  assert.ok(!raw.includes("Bearer "), "Bearer credential shape present");
  assert.ok(!raw.includes("eyJ"), "JWT credential shape present");
  assert.ok(!raw.includes("sk-"), "OpenAI-style key shape present");
  assert.ok(!raw.includes("BEGIN "), "PEM header present");
  assert.ok(!raw.includes("PRIVATE KEY"), "PEM key present");
  assert.ok(!raw.includes("OPENCODE_CONFIG"), "unexpected config override");
  assert.ok(!raw.includes("~/.config"), "global config path referenced");

  const apiKeys = raw.match(/"apiKey"\s*:\s*"([^"]*)"/g) ?? [];
  assert.equal(apiKeys.length, 1, "exactly one apiKey field expected");
  assert.match(apiKeys[0]!, /"apiKey"\s*:\s*"fake"/);
});

test("runtime script uses temp HOME, truncates the probe log and never touches global config", () => {
  const script = readFileSync(scriptURL, "utf8");

  assert.match(script, /set -euo pipefail/);
  assert.match(script, /mktemp -d \/tmp\/opencode\//);
  assert.match(script, /export HOME="\$SMOKE\/home"/);
  assert.match(script, /OPENCODE_USAGE_PROBE_LOG=/);
  assert.match(
    script,
    /cp "\$PROJ\/test\/fixtures\/opencode\.usage-probe\.jsonc" "\$SMOKE\/home\/\.config\/opencode\/opencode\.jsonc"/,
  );
  assert.match(script, /: > "\$PROBE_LOG"/);
  assert.match(script, /fake-model-server\.mjs/);
  assert.match(script, /FAKE_MODEL_READY/);
  assert.match(script, /opencode run --standalone --auto/);
  assert.match(script, /-m fake\/tool/);
  assert.match(script, /SENTINEL_USAGE_PROBE_9f2c/);
  assert.match(script, /USAGE_PROBE_VALIDATION_PASS/);
  assert.match(script, /NEVER_REVEAL/);
  assert.match(script, /Bearer \|eyJ\|sk-/);

  assert.ok(!script.includes("~/.config/opencode"), "global config path referenced");
  assert.ok(!script.includes("/home/kd/.config/opencode"), "global config path referenced");
  assert.ok(!script.includes("$HOME/.config/opencode"), "config must be copied into temp HOME");
  assert.ok(!script.includes("OPENCODE_CONFIG"), "config override env referenced");
});

test("probe plugin source has no hooks, transforms, model calls or unsafe log fields", () => {
  const source = readFileSync(pluginURL, "utf8");

  for (const required of [
    "session.step.started",
    "session.step.ended",
    "session.step.failed",
    "session.usage.updated",
    "session.compaction.ended",
    "session.compaction.failed",
    "ctx.session.context({ sessionID })",
    "OPENCODE_USAGE_PROBE_LOG",
  ]) {
    assert.ok(source.includes(required), `probe plugin missing ${required}`);
  }
  for (const forbidden of ["ctx.tool.hook(", "ctx.session.hook(", "ctx.permission", ".transform(", "rawFinish"]) {
    assert.ok(!source.includes(forbidden), `probe plugin must not use ${forbidden}`);
  }
  for (const forbidden of [/\braw\.native\b/, /\braw\.metadata\b/, /\braw\.content\b/, /\braw\.text\b/]) {
    assert.ok(!forbidden.test(source), `probe plugin must not read ${forbidden}`);
  }
});
