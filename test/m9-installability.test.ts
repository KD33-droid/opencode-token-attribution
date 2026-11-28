/** M9 — installer config editing and diagnostics tests (isolated, no global config). */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addRegistration,
  parseConfig,
  pluginsArrayRange,
  registrationEntries,
  removeRegistration,
  stripJsonc,
} from "../scripts/lib/config-editor.mjs";
import { runDoctor } from "../scripts/doctor.mjs";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SAMPLE = `{
  "$schema": "https://opencode.ai/config.json",
  // preserve this comment
  "plugins": [
    "unrelated-a",
    { "package": "unrelated-b", "options": { "x": 1 } }
  ],
  "model": "fake/tool"
}
`;

test("M9-01: JSONC stripping preserves structure for parsing", () => {
  const parsed = parseConfig(SAMPLE);
  assert.equal(parsed.model, "fake/tool");
  assert.equal((parsed.plugins as unknown[]).length, 2);
  assert.ok(stripJsonc(SAMPLE).includes("unrelated-a"));
});

test("M9-02: plugins array range is located without touching other fields", () => {
  const range = pluginsArrayRange(SAMPLE);
  assert.ok(range !== null);
  assert.ok(SAMPLE.slice(range.bodyStart, range.bodyEnd).includes("unrelated-a"));
  assert.equal(SAMPLE.slice(range.bodyEnd).includes('"model"'), true);
});

test("M9-03: add registration is idempotent and preserves unrelated entries", () => {
  const target = "/tmp/example/plugin";
  const first = addRegistration(SAMPLE, target);
  assert.equal(first.changed, true);
  const parsed = parseConfig(first.text);
  assert.equal((parsed.plugins as unknown[]).length, 3);
  assert.equal(parsed.model, "fake/tool");
  assert.equal(first.text.includes("// preserve this comment"), true);
  assert.equal(addRegistration(first.text, target).changed, false);
});

test("M9-04: remove registration touches only the target entry", () => {
  const target = "/tmp/example/plugin";
  const added = addRegistration(SAMPLE, target).text;
  const removed = removeRegistration(added, target);
  assert.equal(removed.changed, true);
  assert.deepEqual(
    registrationEntries(removed.text).map((entry) => entry.path),
    ["unrelated-a", "unrelated-b"],
  );
  assert.equal(removed.text.includes("// preserve this comment"), true);
  assert.equal(removeRegistration(removed.text, target).changed, false);
});

test("M9-05: object-form registrations are recognised", () => {
  const text = SAMPLE.replace('"unrelated-a"', '{ "package": "/tmp/object/plugin", "options": {} }');
  const paths = registrationEntries(text).map((entry) => entry.path);
  assert.ok(paths.includes("/tmp/object/plugin"));
  assert.equal(addRegistration(text, "/tmp/object/plugin").changed, false);
});

test("M9-06: doctor reports isolated install structurally and leak-free", () => {
  const root = mkdtempSync(join(tmpdir(), "opencode-m9-doctor-"));
  try {
    const configDir = join(root, "config");
    const install = join(root, "install");
    mkdirSync(configDir, { recursive: true });
    const configPath = join(configDir, "opencode.jsonc");
    const plugin = resolve(install, "plugins/token-attribution-correlator");
    writeFileSync(configPath, addRegistration(SAMPLE, plugin).text);
    mkdirSync(join(plugin, "tui"), { recursive: true });
    writeFileSync(join(plugin, "index.ts"), "export default {};\n");
    writeFileSync(join(plugin, "tui/index.ts"), "ctx.keymap.layer(() => ({ slash: { name: \"ta-stats\" } }));\n");
    writeFileSync(join(install, ".m9-installed"), `${JSON.stringify({
      installer: "m9", version: 1, schema: 2, installDir: install, pluginPath: plugin,
    })}\n`);
    const checks = runDoctor({ config: configPath, installDir: install }) as Array<{ name: string; status: string }>;
    const byName = new Map(checks.map((check) => [check.name, check]));
    assert.equal(byName.get("plugin_registration")?.status, "PASS");
    assert.equal(byName.get("install_dir")?.status, "PASS");
    assert.equal(byName.get("server_entrypoint")?.status, "PASS");
    assert.equal(byName.get("tui_command")?.status, "PASS");
    const output = JSON.stringify(checks);
    assert.equal(output.includes("unrelated-a"), false);
    assert.equal(output.includes("fake/tool"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("M9-07: doctor flags missing registration and duplicate entries", () => {
  const root = mkdtempSync(join(tmpdir(), "opencode-m9-doctor-"));
  try {
    const configPath = join(root, "opencode.jsonc");
    writeFileSync(configPath, SAMPLE);
    const checks = runDoctor({ config: configPath, installDir: join(root, "install") }) as Array<{ name: string; status: string }>;
    assert.equal(checks.find((check) => check.name === "plugin_registration")?.status, "FAIL");
    const duplicate = addRegistration(addRegistration(SAMPLE, "/tmp/dup/plugin").text, "/tmp/dup/plugin").text;
    // Force a true duplicate by editing the raw text conservatively.
    const forced = duplicate.replace('"unrelated-a"', '"unrelated-a", "/tmp/dup/plugin"');
    writeFileSync(configPath, forced);
    const dupChecks = runDoctor({ config: configPath, installDir: root }) as Array<{ name: string; status: string }>;
    assert.equal(dupChecks.find((check) => check.name === "plugin_registration")?.status, "FAIL");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
