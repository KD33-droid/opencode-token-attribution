#!/usr/bin/env node
/**
 * M9 safe uninstaller. Removes only registrations pointing at this project's
 * install directory, then removes that directory when it carries our marker.
 * All other configuration entries and files are preserved.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { removeRegistration, registrationEntries, parseConfig } from "./lib/config-editor.mjs";

function args(argv) {
  const out = { config: null, installDir: null, keepFiles: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--config") out.config = resolve(argv[++i] ?? "");
    else if (a === "--install-dir") out.installDir = resolve(argv[++i] ?? "");
    else if (a === "--keep-files") out.keepFiles = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

function configDir() {
  try {
    const text = execFileSync("opencode", ["debug", "paths"], { encoding: "utf8", timeout: 15000 });
    const line = text.split("\n").find((l) => /^config\s/.test(l));
    if (line !== undefined) return resolve(line.trim().split(/\s+/)[1]);
  } catch { /* documented fallback below */ }
  if (process.env.XDG_CONFIG_HOME) return resolve(process.env.XDG_CONFIG_HOME, "opencode");
  return join(homedir(), ".config", "opencode");
}

function configPath(override) {
  if (override) return override;
  const dir = configDir();
  for (const name of ["opencode.jsonc", "opencode.json", "config.jsonc", "config.json"]) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return join(dir, "opencode.jsonc");
}

function defaultInstallDir() {
  const base = process.env.XDG_DATA_HOME
    ? resolve(process.env.XDG_DATA_HOME)
    : join(homedir(), ".local", "share");
  return join(base, "opencode-token-attribution");
}

function atomicWrite(path, text) {
  const temp = join(dirname(path), `.${path.split(/[\\/]/).pop()}.m9-${process.pid}.tmp`);
  writeFileSync(temp, text, "utf8");
  renameSync(temp, path);
}

function main() {
  const opts = args(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write("Usage: node scripts/uninstall.mjs [--install-dir <path>] [--config <path>] [--keep-files]\n");
    return 0;
  }
  const target = opts.installDir ?? defaultInstallDir();
  const pluginPath = resolve(target, "plugins/token-attribution-correlator");
  const path = configPath(opts.config);
  if (!existsSync(path)) {
    process.stderr.write("M9 uninstall: FAILED — configuration file not found\n");
    return 1;
  }

  const original = readFileSync(path, "utf8");
  parseConfig(original);
  const before = registrationEntries(original).map((entry) => entry.path);
  const edited = removeRegistration(original, pluginPath);
  let backupPath = null;
  if (edited.changed) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${path}.m9-backup-${stamp}`;
    copyFileSync(path, backupPath);
    atomicWrite(path, edited.text);
    try {
      parseConfig(readFileSync(path, "utf8"));
      const after = registrationEntries(readFileSync(path, "utf8")).map((entry) => entry.path);
      if (after.length !== before.filter((p) => p !== pluginPath).length) throw new Error("verification failed");
    } catch (error) {
      copyFileSync(backupPath, path);
      throw error;
    }
  }

  let removedFiles = false;
  const marker = join(target, ".m9-installed");
  if (!opts.keepFiles && existsSync(marker) && existsSync(target)) {
    rmSync(target, { recursive: true, force: true });
    removedFiles = true;
  }

  process.stdout.write([
    "M9 uninstall: OK",
    `config: ${path}`,
    `registration: ${edited.changed ? "removed" : "not present (unchanged)"}`,
    backupPath !== null ? `backup: ${backupPath}` : "backup: none (config unchanged)",
    `install_files: ${removedFiles ? "removed" : "preserved"}`,
    "restart_required: yes — restart OpenCode after uninstall",
    "",
  ].join("\n"));
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`M9 uninstall: FAILED — ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
