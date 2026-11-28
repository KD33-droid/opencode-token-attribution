/**
 * M11/M13 — small cross-platform helpers for the local tooling scripts.
 *
 * Scope: command invocation, isolated environments, config-path discovery,
 * version floors and atomic writes. No attribution, allocation or estimator
 * code is touched. Windows support is implemented but NOT verified here.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, lstatSync, readlinkSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";

export const NODE_FLOOR = ">=22.19.0";
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 19;

export function isWindows() {
  return process.platform === "win32";
}

/** Quote one token for cmd.exe when a shell is required. */
export function quoteShellToken(arg) {
  const text = String(arg);
  return /[\s&|^<>()"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Resolve Windows .cmd/.bat shims; POSIX commands pass through unchanged. */
export function cliCommand(name) {
  if (!isWindows()) return { command: name, shell: false };
  // Absolute executables (notably process.execPath) must not be searched on
  // PATH or forced through a shell when they are plain .exe files.
  if (isAbsolute(name)) return { command: name, shell: /\.(cmd|bat)$/i.test(name) };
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
  const forwarded = cli.shell && Array.isArray(args) ? args.map(quoteShellToken) : args;
  // With shell:true Node concatenates the executable into the command line;
  // quote it too so "C:\Program Files\nodejs\npm.cmd" works.
  const command = cli.shell ? quoteShellToken(cli.command) : cli.command;
  const result = spawnSync(command, forwarded, { ...options, shell: cli.shell });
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

/** True only when the CLI started and exited successfully. */
export function cliAvailable(name, options = {}) {
  const result = runCli(name, ["--version"], { stdio: "ignore", timeout: 15000, ...options });
  return result.error === undefined && result.status === 0;
}

/** Node floor check, injectable for tests. */
export function nodeFloorOk(version = process.versions.node) {
  const [major, minor] = String(version).split(".").map(Number);
  return Number.isFinite(major)
    && (major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && Number.isFinite(minor) && minor >= MIN_NODE_MINOR));
}

/** Read a `config <path>` line without truncating paths that contain spaces. */
export function configDirFromPaths(text) {
  const match = /^config\s+(.+)$/m.exec(text);
  return match === null ? undefined : resolve(match[1].trim());
}

/** Platform-appropriate fallback when OpenCode path discovery is unavailable. */
export function fallbackConfigDir() {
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

/** Resolve a symlink chain to a real file; refuse loops and dangling chains. */
function resolveWriteTarget(path) {
  let current = path;
  const seen = new Set();
  for (let depth = 0; depth < 40; depth += 1) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      if (depth === 0) return { target: path, mode: 0o600 };
      throw new Error("dangling configuration symlink");
    }
    if (!stat.isSymbolicLink()) {
      return { target: current, mode: stat.isFile() ? stat.mode & 0o777 : 0o600 };
    }
    const link = readlinkSync(current);
    current = isAbsolute(link) ? link : join(dirname(current), link);
    if (seen.has(current)) throw new Error("configuration symlink loop");
    seen.add(current);
  }
  throw new Error("configuration symlink chain too deep");
}

/**
 * Atomically replace a file, preserving the target's permission bits.
 * A restrictive 0600 config must never be widened to the umask default.
 */
export function atomicWrite(path, text) {
  const { target, mode } = resolveWriteTarget(path);
  const temp = join(dirname(target), `.${basename(target)}.m11-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, text, { encoding: "utf8", mode, flag: "wx" });
    chmodSync(temp, mode);
    try {
      renameSync(temp, target);
    } catch (error) {
      const code = error && typeof error === "object" ? (error.code ?? "") : "";
      if (isWindows() && ["EPERM", "EBUSY", "EEXIST"].includes(code)) {
        // Non-atomic fallback for locked files; verify content afterwards.
        copyFileSync(temp, target);
        chmodSync(target, mode);
        if (readFileSync(target, "utf8") !== text) throw new Error("config write verification failed");
        return;
      }
      throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Validate an installer marker before any destructive uninstall action. */
export function validInstallMarker(target) {
  try {
    const stat = lstatSync(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return { ok: false, reason: "target_not_directory" };
    const resolved = resolve(target);
    if (resolved === resolve(homedir()) || resolved === resolve("/") || resolved === resolve(dirname(resolved))) {
      return { ok: false, reason: "target_too_broad" };
    }
    const marker = join(target, ".m9-installed");
    const markerStat = lstatSync(marker);
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) return { ok: false, reason: "marker_not_regular_file" };
    const parsed = JSON.parse(readFileSync(marker, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "malformed_marker" };
    if (parsed.installer !== "m9" || parsed.version !== 1 || parsed.schema !== 2) {
      return { ok: false, reason: "wrong_marker_identity" };
    }
    if (parsed.installDir !== undefined && resolve(parsed.installDir) !== resolved) {
      return { ok: false, reason: "marker_target_mismatch" };
    }
    // Legacy markers (pre-M13) lack installDir. Accept them only with
    // structural proof below: the plugin entrypoint must exist in the target.
    if (!existsSync(join(target, "plugins/token-attribution-correlator/index.ts"))) {
      return { ok: false, reason: "plugin_entrypoint_missing" };
    }
    return { ok: true, reason: "verified" };
  } catch {
    return { ok: false, reason: "marker_unreadable" };
  }
}
