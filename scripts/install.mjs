#!/usr/bin/env node
/**
 * M9 safe local installer for the token-attribution correlator.
 *
 * Copies the repository to a stable local directory, installs dependencies
 * with npm ci, and registers an absolute plugin path in the OpenCode global
 * configuration without disturbing any other configuration entry.
 */
import {
  cpSync, existsSync, mkdirSync, readFileSync, rmSync,
  writeFileSync, copyFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addRegistration, parseConfig, registrationEntries } from "./lib/config-editor.mjs";
import {
  atomicWrite, cliAvailable, configDirFromPaths, defaultInstallDir,
  execCli, fallbackConfigDir, NODE_FLOOR, nodeFloorOk, runCli,
} from "./lib/platform.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_REL = "plugins/token-attribution-correlator";
const MARKER = ".m9-installed";
const SKIP = new Set([".git", "node_modules", ".smoke", "logs", "tmp", "docs\/github-push-authentication-diagnosis.md"]);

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

function opencodeConfigDir() {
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
  if (!nodeFloorOk()) {
    throw new Error(`Node.js ${NODE_FLOOR} is required for the pinned dependencies`);
  }
  if (!cliAvailable("npm")) {
    throw new Error("npm is required to install dependencies (not found or not executable)");
  }
  try {
    const version = execCli("opencode", ["--version"], { timeout: 15000 }).trim();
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
  writeFileSync(join(dest, MARKER), `${JSON.stringify({
    installer: "m9",
    version: 1,
    schema: 2,
    installDir: resolve(dest),
    pluginPath: resolve(dest, PLUGIN_REL),
  }, null, 2)}\n`, { mode: 0o600 });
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
      const result = runCli("npm", ["ci", "--no-audit", "--no-fund"], {
        cwd: installDir, stdio: "inherit", timeout: 300000,
      });
      if (result.error !== undefined) throw result.error;
      if (result.status !== 0) throw new Error(`npm ci exited with ${result.status}`);
    }

    mkdirSync(dirname(configPath), { recursive: true });
    if (!existsSync(configPath)) writeFileSync(configPath, '{\n  "$schema": "https://opencode.ai/config.json",\n  "plugins": []\n}\n', { encoding: "utf8", mode: 0o600 });
    originalConfig = readFileSync(configPath, "utf8");
    parseConfig(originalConfig);

    const edited = addRegistration(originalConfig, pluginPath);
    if (edited.changed) {
      // Compare-and-swap: abort if another writer changed the config between
      // read and write rather than silently overwriting their edit (D8).
      if (readFileSync(configPath, "utf8") !== originalConfig) {
        throw new Error("configuration changed during installation; no edit applied");
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      backupPath = `${configPath}.m9-backup-${stamp}`;
      copyFileSync(configPath, backupPath);
      atomicWrite(configPath, edited.text);
      try {
        const written = readFileSync(configPath, "utf8");
        const check = parseConfig(written);
        const paths = registrationEntries(written).map((e) => e.path);
        if (!Array.isArray(check.plugins) || paths.filter((p) => p === pluginPath).length !== 1) {
          throw new Error("registration verification failed");
        }
      } catch (error) {
        if (backupPath !== null) atomicWrite(configPath, originalConfig);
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
      "privacy: the configuration file is read and backed up; credentials are not parsed, exposed or transmitted",
      "",
    ].join("\n"));
    return 0;
  } catch (error) {
    if (backupPath !== null && originalConfig !== null) {
      try { atomicWrite(configPath, originalConfig); } catch { /* best effort */ }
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
