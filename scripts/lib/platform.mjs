/**
 * M11 — small cross-platform helpers for the local tooling scripts.
 *
 * Scope: command invocation, isolated environments, config-path discovery
 * parsing and atomic writes. No attribution, allocation or estimator code is
 * touched. Windows support is implemented but NOT verified here; see
 * docs/m11-cross-platform-report.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, renameSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

export function isWindows() {
  return process.platform === "win32";
}

function quoteArg(arg) {
  const text = String(arg);
  return /[\s&|^<>()"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Resolve Windows .cmd/.bat shims; POSIX commands pass through unchanged. */
export function cliCommand(name) {
  if (!isWindows()) return { command: name, shell: false };
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of [".cmd", ".exe", ".bat"]) {
      const candidate = join(dir, `${name}${ext}`);
      if (existsSync(candidate)) return { command: candidate, shell: ext !== ".exe" };
    }
  }
  return { command: name, shell: true };
}

/** Portable synchronous CLI runner. Never uses a shell on POSIX. */
export function runCli(name, args, options = {}) {
  const cli = cliCommand(name);
  const forwarded = cli.shell && Array.isArray(args) ? args.map(quoteArg) : args;
  const result = spawnSync(cli.command, forwarded, { ...options, shell: cli.shell });
  if (result.error !== undefined) {
    result.error = Object.assign(result.error, { message: `${name}: ${result.error.message}` });
  }
  return result;
}

/** Convenience for version/path probes that previously used execFileSync. */
export function execCli(name, args, options = {}) {
  const result = runCli(name, args, { encoding: "utf8", ...options });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`${name} exited with ${result.status}`);
  return result.stdout ?? "";
}

/** Read a `config <path>` line without truncating paths that contain spaces. */
export function configDirFromPaths(text) {
  const match = /^config\s+(.+)$/m.exec(text);
  return match === null ? undefined : resolve(match[1].trim());
}

/** Platform-appropriate fallback when OpenCode path discovery is unavailable. */
export function fallbackConfigDir(warn = true) {
  if (isWindows() && process.env.APPDATA) return resolve(process.env.APPDATA, "opencode");
  if (process.env.XDG_CONFIG_HOME) return resolve(process.env.XDG_CONFIG_HOME, "opencode");
  return join(homedir(), ".config", "opencode");
}

/** Stable local install directory across platforms. */
export function defaultInstallDir() {
  const base = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.length > 0
    ? resolve(process.env.XDG_DATA_HOME)
    : join(homedir(), ".local", "share");
  return join(base, "opencode-token-attribution");
}

/** Isolate an OpenCode child process on POSIX and Windows. */
export function isolatedEnv(homeDir, extra = {}) {
  const env = { ...process.env, ...extra };
  env.HOME = homeDir;
  env.XDG_CONFIG_HOME = join(homeDir, ".config");
  env.XDG_DATA_HOME = join(homeDir, ".local", "share");
  env.XDG_CACHE_HOME = join(homeDir, ".cache");
  env.XDG_STATE_HOME = join(homeDir, ".local", "state");
  env.OPENCODE_TEST_HOME = homeDir;
  if (isWindows()) {
    env.USERPROFILE = homeDir;
    env.APPDATA = join(homeDir, "AppData", "Roaming");
    env.LOCALAPPDATA = join(homeDir, "AppData", "Local");
    env.TEMP = join(env.LOCALAPPDATA, "Temp");
    env.TMP = env.TEMP;
  }
  return env;
}

/** Write through a symlink where present; retry/fallback on Windows locks. */
export function atomicWrite(path, text) {
  let target = path;
  try {
    if (lstatSync(path).isSymbolicLink()) target = realpathSync(path);
  } catch {
    // Target may not exist yet; write to the requested path.
  }
  const temp = join(dirname(target), `.${target.split(/[\\/]/).pop()}.m11-${process.pid}.tmp`);
  writeFileSync(temp, text, "utf8");
  try {
    renameSync(temp, target);
  } catch (error) {
    const code = error && typeof error === "object" ? (error.code ?? "") : "";
    if (isWindows() && ["EPERM", "EBUSY", "EEXIST"].includes(code)) {
      copyFileSync(temp, target);
      rmSync(temp, { force: true });
      return;
    }
    rmSync(temp, { force: true });
    throw error;
  }
}
