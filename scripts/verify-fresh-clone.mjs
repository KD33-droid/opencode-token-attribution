#!/usr/bin/env node
/**
 * M9 fresh-clone verification.
 *
 * Copies the working tree (source only, no node_modules/logs), installs
 * dependencies with npm ci, then runs typecheck, tests and structural checks.
 * This verifies a clean installation of the CURRENT working tree, including
 * pending source fixes. Exit 0 = all checks passed.
 */
import { cpSync, mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NODE_FLOOR, nodeFloorOk, runCli } from "./lib/platform.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set([".git", "node_modules", ".smoke", "logs", "tmp"]);

function run(cmd, args, cwd) {
  return runCli(cmd, args, { cwd, encoding: "utf8", timeout: 600000 });
}

function main() {
  if (!nodeFloorOk()) {
    process.stderr.write(`M9 fresh verification: FAILED — Node ${NODE_FLOOR} is required\n`);
    return [{ name: "node_floor", status: "FAIL", detail: NODE_FLOOR }];
  }
  const root = mkdtempSync(join(tmpdir(), "opencode-m9-fresh-"));
  const results = [];
  try {
    const copy = join(root, "repo");
    cpSync(REPO, copy, {
      recursive: true,
      filter: (source) => {
        const base = source.split(/[\\/]/).pop();
        if (SKIP.has(base)) return false;
        if (base?.endsWith(".jsonl") || base === "opencode.dev.jsonc") return false;
        return true;
      },
    });
    results.push({ name: "clean_copy", status: existsSync(join(copy, "package.json")) ? "PASS" : "FAIL", detail: "source files copied" });

    const ci = run("npm", ["ci", "--no-audit", "--no-fund"], copy);
    results.push({ name: "npm_ci", status: ci.status === 0 ? "PASS" : "FAIL", detail: `exit=${ci.status}` });
    if (ci.status !== 0) return results;

    const typecheck = run("npm", ["run", "typecheck"], copy);
    results.push({ name: "typecheck", status: typecheck.status === 0 ? "PASS" : "FAIL", detail: `exit=${typecheck.status}` });

    const tests = run("npm", ["test"], copy);
    const summary = /ℹ tests (\d+)[\s\S]*?ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)/.exec(tests.stdout ?? "");
    results.push({
      name: "tests",
      status: tests.status === 0 ? "PASS" : "FAIL",
      detail: summary ? `tests=${summary[1]} pass=${summary[2]} fail=${summary[3]}` : `exit=${tests.status}`,
    });

    for (const [name, path] of [
      ["server_entry", "plugins/token-attribution-correlator/index.ts"],
      ["tui_entry", "plugins/token-attribution-correlator/tui/index.ts"],
      ["config_template", "opencode.attribution.jsonc"],
    ]) {
      results.push({ name, status: existsSync(join(copy, path)) ? "PASS" : "FAIL", detail: path });
    }

    const configDir = join(root, "config");
    mkdirSync(configDir, { recursive: true });
    const configPath = join(configDir, "opencode.jsonc");
    writeFileSync(configPath, `{\n  "plugins": ["${join(copy, "plugins/token-attribution-correlator").replace(/\\/g, "\\\\")}"]\n}\n`);
    const doctor = run(process.execPath, [join(copy, "scripts/doctor.mjs"), "--json", "--config", configPath, "--install-dir", copy], copy);
    let checks = [];
    try { checks = JSON.parse(doctor.stdout ?? "").checks ?? []; } catch { /* reported as failure */ }
    const required = ["config_parse", "plugin_registration", "server_entrypoint", "tui_entrypoint", "tui_command", "dependencies"];
    const failed = required.filter((name) => checks.find((check) => check.name === name)?.status !== "PASS");
    results.push({
      name: "doctor_structure",
      status: failed.length === 0 ? "PASS" : "FAIL",
      detail: failed.length === 0 ? "required structural checks passed" : `failed=${failed.join(",")}`,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return results;
}

const results = main();
for (const result of results) process.stdout.write(`[${result.status}] ${result.name}: ${result.detail}\n`);
const failures = results.filter((result) => result.status === "FAIL").length;
process.stdout.write(`\nM9 fresh-clone verification: ${results.length - failures}/${results.length} checks passed.\n`);
if (failures > 0) process.stderr.write("Note: a pure git clone of HEAD may still lack pending working-tree fixes; verify the intended commit state.\n");
process.exitCode = failures === 0 ? 0 : 1;
