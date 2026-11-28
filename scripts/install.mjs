#!/usr/bin/env node
/**
 * M9 safe local installer for the token-attribution correlator.
 *
 * Copies the repository to a stable local directory, installs dependencies
 * with npm ci, and registers an absolute plugin path in the OpenCode global
 * configuration without disturbing any other configuration entry.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync,
  writeFileSync, copyFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addRegistration, parseConfig, registrationEntries } from "./lib/config-editor.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_REL = "plugins/token-attribution-correlator";
const MARKER = ".m9-installed";
const SKIP = new Set([".git", "node_modules", ".smoke", "logs", "tmp"]);

function args(argv) {
  const out = { config: null, installDir: null, skipDeps: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--config") out.config = resolve(argv[++i] ?? "");
    else if (a === "--install-dir") out.installDir = resolve(argv[++i] ?? "");
    else if (a === "--skip-deps") out.skipDeps = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

function xdgData() {
  return process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.length > 0
    ? resolve(process.env.XDG_DATA_HOME)
    : join(homedir(), ".local", "share");
}

function defaultInstallDir() {
  return join(xdgData(), "opencode-token-attribution");
}

function opencodeConfigDir() {
  try {
    const text = execFileSync("opencode", ["debug", "paths"], { encoding: "utf8", timeout: 15000 });
    const line = text.split("\n").find((l) => /^config\s/.test(l));
    if (line !== undefined) return resolve(line.trim().split(/\s+/)[1]);
  } catch {
    // Fall back to the documented default location.
  }
  if (process.env.XDG_CONFIG_HOME) return resolve(process.env.XDG_CONFIG_HOME, "opencode");
  return join(homedir(), ".config", "opencode");
}

function resolveConfigPath(override) {
  if (override) return override;
  const dir = opencodeConfigDir();
  for (const name of ["opencode.jsonc", "opencode.json", "config.jsonc", "config.json"]) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return join(dir, "opencode.jsonc");
}

function requirePrereqs() {
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isFinite(major) || major < 22) throw new Error("Node.js >= 22 is required");
  try {
    execFileSync("npm", ["--version"], { stdio: "ignore", timeout: 15000 });
  } catch {
    throw new Error("npm is required to install dependencies");
  }
  try {
    const version = execFileSync("opencode", ["--version"], { encoding: "utf8", timeout: 15000 }).trim();
    if (!/^opencode\s+v?2\./.test(version)) throw new Error("unsupported OpenCode version");
  } catch (error) {
    if (error instanceof Error && error.message === "unsupported OpenCode version") throw error;
    throw new Error("OpenCode 2.x CLI is required for registration verification");
  }
}

function copyRepository(dest) {
  mkdirSync(dest, { recursive: true });
  cpSync(REPO, dest, {
    recursive: true,
    filter: (source) => {
      const base = source.split(/[\\/]/).pop();
      if (SKIP.has(base)) return false;
      if (base?.endsWith(".jsonl")) return false;
      return true;
    },
  });
  writeFileSync(join(dest, MARKER), `${JSON.stringify({ installer: "m9", version: 1, schema: 2 }, null, 2)}\n`);
}

function atomicWrite(path, text) {
  const temp = join(dirname(path), `.${basenameSafe(path)}.m9-${process.pid}.tmp`);
  writeFileSync(temp, text, "utf8");
  renameSync(temp, path);
}

function basenameSafe(path) {
  return path.split(/[\\/]/).pop() ?? "config";
}

function main() {
  const opts = args(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      "Usage: node scripts/install.mjs [--install-dir <path>] [--config <path>] [--skip-deps]\n",
    );
    return 0;
  }
  requirePrereqs();

  const installDir = opts.installDir ?? defaultInstallDir();
  const pluginPath = resolve(installDir, PLUGIN_REL);
  const configPath = resolveConfigPath(opts.config);
  const createdDir = !existsSync(installDir);
  let backupPath = null;
  let originalConfig = null;

  try {
    copyRepository(installDir);
    if (!existsSync(join(pluginPath, "index.ts")) || !existsSync(join(pluginPath, "tui/index.ts"))) {
      throw new Error("Plugin entrypoints missing after copy");
    }
    if (!opts.skipDeps) {
      execFileSync("npm", ["ci", "--no-audit", "--no-fund"], {
        cwd: installDir, stdio: "inherit", timeout: 300000,
      });
    }

    mkdirSync(dirname(configPath), { recursive: true });
    if (!existsSync(configPath)) writeFileSync(configPath, '{\n  "$schema": "https://opencode.ai/config.json",\n  "plugins": []\n}\n', "utf8");
    originalConfig = readFileSync(configPath, "utf8");
    parseConfig(originalConfig);

    const edited = addRegistration(originalConfig, pluginPath);
    if (edited.changed) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      backupPath = `${configPath}.m9-backup-${stamp}`;
      copyFileSync(configPath, backupPath);
      atomicWrite(configPath, edited.text);
      try {
        const check = parseConfig(readFileSync(configPath, "utf8"));
        const paths = registrationEntries(readFileSync(configPath, "utf8")).map((e) => e.path);
        if (!Array.isArray(check.plugins) || paths.filter((p) => p === pluginPath).length !== 1) {
          throw new Error("registration verification failed");
        }
      } catch (error) {
        if (backupPath !== null) copyFileSync(backupPath, configPath);
        throw error;
      }
    }

    const restarts = edited.changed ? "yes — restart OpenCode after registration" : "no config change; restart the TUI once on first install";
    process.stdout.write([
      "M9 install: OK",
      `install_dir: ${installDir}`,
      `plugin_entry: ${join(pluginPath, "index.ts")}`,
      `tui_entry: ${join(pluginPath, "tui/index.ts")}`,
      `config: ${configPath}`,
      `registration: ${edited.changed ? "added" : "already present (unchanged)"}`,
      backupPath !== null ? `backup: ${backupPath}` : "backup: none (config unchanged)",
      `restart_required: ${restarts}`,
      "privacy: no prompts, arguments, results or credentials were read",
      "",
    ].join("\n"));
    return 0;
  } catch (error) {
    if (backupPath !== null && originalConfig !== null) {
      try { copyFileSync(backupPath, configPath); } catch { /* best effort */ }
    }
    if (createdDir) {
      try { rmSync(installDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    process.stderr.write(`M9 install: FAILED — ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`M9 install: FAILED — ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
