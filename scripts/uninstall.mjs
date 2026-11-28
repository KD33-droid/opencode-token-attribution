#!/usr/bin/env node
/**
 * M9 safe uninstaller. Removes only registrations pointing at this project's
 * install directory, then removes that directory when it carries our marker.
 * All other configuration entries and files are preserved.
 */
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { removeRegistration, registrationEntries, parseConfig } from "./lib/config-editor.mjs";
import {
  atomicWrite, configDirFromPaths, defaultInstallDir, execCli, fallbackConfigDir,
  validInstallMarker,
} from "./lib/platform.mjs";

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
  let discovered;
  try {
    discovered = configDirFromPaths(execCli("opencode", ["debug", "paths"], { timeout: 15000 }));
  } catch {
    discovered = undefined;
  }
  if (discovered !== undefined) return discovered;
  process.stderr.write("M9: warning: OpenCode config discovery failed; using platform fallback\n");
  return fallbackConfigDir();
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
    if (readFileSync(path, "utf8") !== original) {
      throw new Error("configuration changed during uninstall; no edit applied");
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${path}.m9-backup-${stamp}`;
    copyFileSync(path, backupPath);
    atomicWrite(path, edited.text);
    try {
      const written = readFileSync(path, "utf8");
      parseConfig(written);
      const after = registrationEntries(written).map((entry) => entry.path);
      if (after.length !== before.filter((p) => p !== pluginPath).length) throw new Error("verification failed");
    } catch (error) {
      atomicWrite(path, original);
      throw error;
    }
  }

  let removedFiles = false;
  let preservedReason = null;
  if (opts.keepFiles) {
    preservedReason = "keep-files requested";
  } else if (!edited.changed || !before.includes(pluginPath)) {
    preservedReason = "no matching registration was removed";
  } else {
    const check = validInstallMarker(target);
    if (!check.ok) {
      preservedReason = `unverified installation (${check.reason})`;
    } else {
      // Re-validate immediately before the destructive operation (TOCTOU).
      const recheck = validInstallMarker(target);
      if (!recheck.ok) {
        preservedReason = `marker changed before deletion (${recheck.reason})`;
      } else {
        rmSync(target, { recursive: true, force: true });
        removedFiles = true;
      }
    }
  }

  process.stdout.write([
    "M9 uninstall: OK",
    `config: ${path}`,
    `registration: ${edited.changed ? "removed" : "not present (unchanged)"}`,
    backupPath !== null ? `backup: ${backupPath}` : "backup: none (config unchanged)",
    `install_files: ${removedFiles ? "removed" : "preserved"}${preservedReason === null ? "" : ` (${preservedReason})`}`,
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
