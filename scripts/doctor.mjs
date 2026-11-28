#!/usr/bin/env node
/**
 * M9 diagnostic utility. Structural and metadata checks only: never prints
 * prompts, tool arguments, results, credentials, raw session/call IDs or log
 * content. Exit 0 = healthy, 1 = at least one failure, 2 = usage error.
 */
import { existsSync, readFileSync, statSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig, registrationEntries } from "./lib/config-editor.mjs";
import {
  configDirFromPaths, defaultInstallDir, execCli, fallbackConfigDir, runCli,
} from "./lib/platform.mjs";

function args(argv) {
  const out = { config: null, installDir: null, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--config") out.config = resolve(argv[++i] ?? "");
    else if (a === "--install-dir") out.installDir = resolve(argv[++i] ?? "");
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

function opencodePaths() {
  try {
    const text = execCli("opencode", ["debug", "paths"], { timeout: 15000 });
    const out = {};
    for (const line of text.split("\n")) {
      const match = /^(\w+)\s+(.+)$/.exec(line.trim());
      if (match) out[match[1]] = match[2];
    }
    return out;
  } catch {
    return {};
  }
}

function configPath(override, paths) {
  if (override) return override;
  const dir = paths.config ?? fallbackConfigDir();
  for (const name of ["opencode.jsonc", "opencode.json", "config.jsonc", "config.json"]) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return join(dir, "opencode.jsonc");
}

function logKCounts(path) {
  const counts = {};
  try {
    const lines = readFileSync(path, "utf8").split("\n");
    for (const line of lines) {
      if (line.length === 0) continue;
      try {
        const record = JSON.parse(line);
        if (record !== null && typeof record.kind === "string") {
          counts[record.kind] = (counts[record.kind] ?? 0) + 1;
        }
      } catch { /* malformed lines are not content-reported */ }
    }
  } catch { /* unreadable file reported by caller */ }
  return counts;
}

export function runDoctor(opts) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  const fail = (name, detail) => add(name, "FAIL", detail);
  const pass = (name, detail) => add(name, "PASS", detail);
  const warn = (name, detail) => add(name, "WARN", detail);

  const [major, minor] = process.versions.node.split(".").map(Number);
  // Mirror the installer and package engines: .ts entrypoints need 22.18+.
  const nodeOk = Number.isFinite(major)
    && (major > 22 || (major === 22 && Number.isFinite(minor) && minor >= 18));
  if (nodeOk) pass("node", `${process.versions.node}`);
  else fail("node", `${process.versions.node} (need >=22.18)`);

  try {
    runCli("npm", ["--version"], { stdio: "ignore", timeout: 15000 });
    pass("npm", "available");
  } catch {
    fail("npm", "not available");
  }

  let version = "unavailable";
  try {
    version = execCli("opencode", ["--version"], { timeout: 15000 }).trim();
  } catch { /* reported below */ }
  if (/^opencode\s+v?2\./.test(version)) pass("opencode", version);
  else fail("opencode", `version=${version} (need 2.x)`);

  const paths = opencodePaths();
  if (paths.config !== undefined) pass("config_dir", "resolved from opencode debug paths");
  else warn("config_dir", "fallback default used");

  const target = opts.installDir ?? defaultInstallDir();
  const pluginPath = resolve(target, "plugins/token-attribution-correlator");
  const path = configPath(opts.config, paths);
  if (!existsSync(path)) {
    fail("config_file", "not found");
  } else {
    pass("config_file", "present");
    let parsed = null;
    try {
      parsed = parseConfig(readFileSync(path, "utf8"));
      pass("config_parse", "valid JSONC");
    } catch {
      fail("config_parse", "invalid JSONC");
    }
    if (parsed !== null) {
      const entries = registrationEntries(readFileSync(path, "utf8"));
      const matches = entries.filter((entry) => entry.path === pluginPath);
      if (matches.length === 1) pass("plugin_registration", "absolute path registered once");
      else if (matches.length === 0) fail("plugin_registration", "target path not registered");
      else fail("plugin_registration", `duplicate registrations: ${matches.length}`);
      add("other_registrations", "PASS", `count=${entries.length - matches.length}`);
    }
  }

  if (existsSync(join(target, ".m9-installed"))) pass("install_dir", "marker present");
  else fail("install_dir", "marker missing");
  const serverEntry = join(pluginPath, "index.ts");
  const tuiEntry = join(pluginPath, "tui/index.ts");
  if (existsSync(serverEntry)) pass("server_entrypoint", "present");
  else fail("server_entrypoint", "missing");
  if (existsSync(tuiEntry)) pass("tui_entrypoint", "present");
  else fail("tui_entrypoint", "missing");
  if (existsSync(tuiEntry)) {
    const text = readFileSync(tuiEntry, "utf8");
    if (/keymap\.layer\(/.test(text) && /slash:\s*\{\s*name:/.test(text)) {
      pass("tui_command", "slash command registered in keymap layer");
    } else {
      fail("tui_command", "no slash command registration found");
    }
  }

  try {
    // Sdk exports are ESM-only; check the installed package directly.
    const sdkPackage = join(target, "node_modules/@opencode/plugin/package.json");
    const pkg = JSON.parse(readFileSync(sdkPackage, "utf8"));
    if (/^2\.4\./.test(pkg.version)) pass("dependencies", `@opencode/plugin ${pkg.version}`);
    else fail("dependencies", `unexpected @opencode/plugin version ${pkg.version}`);
  } catch {
    fail("dependencies", "@opencode/plugin not resolvable from install dir");
  }

  const logs = [];
  for (const name of ["CORRELATOR", "LEDGER", "ATTRIBUTION"]) {
    const env = `OPENCODE_TOKEN_ATTRIBUTION_${name}_LOG`;
    const override = process.env[env];
    logs.push({ name, path: override !== undefined && override.length > 0 ? resolve(override) : resolve(`.smoke/${name.toLowerCase()}.jsonl`), explicit: override !== undefined });
  }
  add("log_overrides", "PASS", `count=${logs.filter((l) => l.explicit).length}`);
  for (const log of logs) {
    if (!existsSync(log.path)) {
      add(`log_${log.name.toLowerCase()}`, "WARN", "not present yet");
      continue;
    }
    const info = statSync(log.path);
    const counts = logKCounts(log.path);
    pass(`log_${log.name.toLowerCase()}`, `bytes=${info.size} setup=${counts.setup ?? 0} tool=${counts.tool ?? 0} snapshot=${counts.attribution_snapshot ?? 0} cleanup=${counts.cleanup ?? 0}`);
  }

  const hasSession = typeof process.env.OPENCODE_SESSION_ID === "string" && process.env.OPENCODE_SESSION_ID.length > 0;
  add("current_session", hasSession ? "PASS" : "WARN", hasSession ? "identified" : "not running inside an OpenCode session");
  const attrLog = logs.find((l) => l.name === "ATTRIBUTION");
  if (attrLog !== undefined && existsSync(attrLog.path)) {
    const counts = logKCounts(attrLog.path);
    if ((counts.attribution_snapshot ?? 0) > 0) pass("snapshot", `count=${counts.attribution_snapshot}`);
    else warn("snapshot", "no finalized snapshot yet");
  } else {
    warn("snapshot", "attribution log unavailable");
  }

  return checks;
}

function main() {
  const opts = args(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write("Usage: node scripts/doctor.mjs [--install-dir <path>] [--config <path>] [--json]\n");
    return 0;
  }
  const checks = runDoctor(opts);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ checks, failures: checks.filter((c) => c.status === "FAIL").length }, null, 2)}\n`);
  } else {
    for (const check of checks) process.stdout.write(`[${check.status}] ${check.name}: ${check.detail}\n`);
    const failures = checks.filter((c) => c.status === "FAIL").length;
    process.stdout.write(`\nSummary: ${checks.length} checks, ${failures} failure(s). No payload content was read.\n`);
  }
  return checks.some((c) => c.status === "FAIL") ? 1 : 0;
}

// Run the CLI only when invoked directly; importing runDoctor() in tests must
// not execute a diagnostic or print anything.
function sameCommandFile() {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (sameCommandFile()) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`M9 doctor: FAILED — ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
