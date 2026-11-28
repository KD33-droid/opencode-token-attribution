/** M11 — platform-sensitive behaviour, tested platform-independently. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  addRegistration, parseConfig, registrationEntries, removeRegistration, stripJsonc,
} from "../scripts/lib/config-editor.mjs";
import {
  atomicWrite, configDirFromPaths, defaultInstallDir, fallbackConfigDir,
  isWindows, isolatedEnv,
} from "../scripts/lib/platform.mjs";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));

function tmpWithSpaces(tag: string): string {
  const root = mkdtempSync(join(tmpdir(), `opencode m11 ${tag} ü `));
  return root;
}

test("M11-01: debug paths parsing keeps spaces in config paths", () => {
  const configPath = isWindows()
    ? "C:\\Users\\Example User\\AppData\\Roaming\\opencode"
    : "/home/Example User/.config/opencode";
  const text = `home    /users/Example User\nconfig  ${configPath}\n`;
  const parsed = configDirFromPaths(text) as string;
  assert.equal(parsed.endsWith(join("Example User", isWindows() ? "AppData" : ".config", isWindows() ? "Roaming" : "opencode")), true);
  assert.equal(configDirFromPaths("no config line"), undefined);
});

test("M11-02: fallback config dir is platform appropriate", () => {
  const dir = fallbackConfigDir(false);
  assert.equal(dir.endsWith("opencode"), true);
  assert.equal(isWindows() ? dir.includes("Roaming") || !!process.env.XDG_CONFIG_HOME : dir.includes(".config") || !!process.env.XDG_CONFIG_HOME, true);
  assert.equal(defaultInstallDir().endsWith("opencode-token-attribution"), true);
});

test("M11-03: isolated env overrides POSIX and Windows home variables", () => {
  const home = tmpWithSpaces("env");
  try {
    const env = isolatedEnv(home, { EXTRA_FLAG: "1" });
    assert.equal(env.HOME, home);
    assert.equal(env.XDG_CONFIG_HOME, join(home, ".config"));
    assert.equal(env.OPENCODE_TEST_HOME, home);
    assert.equal(env.EXTRA_FLAG, "1");
    if (isWindows()) {
      assert.equal(env.USERPROFILE, home);
      assert.equal(env.APPDATA, join(home, "AppData", "Roaming"));
      assert.equal(process.env.USERPROFILE === env.USERPROFILE, false);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("M11-04: atomic write overwrites existing files and keeps content", () => {
  const dir = tmpWithSpaces("atomic");
  try {
    const file = join(dir, "配置 with spaces.jsonc");
    writeFileSync(file, "first");
    atomicWrite(file, "second");
    assert.equal(readFileSync(file, "utf8"), "second");
    atomicWrite(file, "third");
    assert.equal(readFileSync(file, "utf8"), "third");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M11-05: atomic write follows symlinks instead of replacing them", { skip: isWindows() ? "symlink privileges on Windows" : false }, () => {
  const dir = tmpWithSpaces("link");
  try {
    const target = join(dir, "target.jsonc");
    const link = join(dir, "link.jsonc");
    writeFileSync(target, "old");
    symlinkSync(target, link);
    atomicWrite(link, "new");
    assert.equal(existsSync(link), true);
    assert.equal(readlinkSync(link), target);
    assert.equal(readFileSync(target, "utf8"), "new");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M11-06: JSONC trailing commas are removed only outside strings", () => {
  const text = '{ "model": "weird,}", "plugins": ["a",], }';
  const parsed = parseConfig(text) as { model: string; plugins: string[] };
  assert.equal(parsed.model, "weird,}");
  assert.deepEqual(parsed.plugins, ["a"]);
  assert.ok(stripJsonc(text).includes('"weird,}"'));
});

test("M11-07: config edit roundtrip with spaces/unicode paths preserves entries", () => {
  const dir = tmpWithSpaces("config ü");
  try {
    const config = join(dir, "opencode.jsonc");
    const plugin = join(dir, "my plugins", "token-attribution");
    writeFileSync(config, '{\n  // keep\n  "plugins": ["unrelated"],\n  "model": "fake/tool"\n}\n');
    const added = addRegistration(readFileSync(config, "utf8"), plugin);
    assert.equal(added.changed, true);
    assert.deepEqual(registrationEntries(added.text).map((e) => e.path), ["unrelated", plugin]);
    assert.equal(addRegistration(added.text, plugin).changed, false);
    const removed = removeRegistration(added.text, plugin);
    assert.deepEqual(registrationEntries(removed.text).map((e) => e.path), ["unrelated"]);
    assert.equal(removed.text.includes("// keep"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runScript(script: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [join(REPO, "scripts", script), ...args], {
    cwd: REPO, encoding: "utf8", timeout: 120000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

test("M11-08: installer/uninstaller work with spaces+unicode paths and preserve config", () => {
  const dir = tmpWithSpaces("install ü");
  try {
    const config = join(dir, "config", "opencode.jsonc");
    const install = join(dir, "install location");
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, '{\n  // keep me\n  "plugins": ["unrelated"],\n  "model": "fake/tool"\n}\n');
    const installed = runScript("install.mjs", ["--config", config, "--install-dir", install, "--skip-deps"]);
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /M9 install: OK/);
    assert.equal(registrationEntries(readFileSync(config, "utf8")).length, 2);
    const second = runScript("install.mjs", ["--config", config, "--install-dir", install, "--skip-deps"]);
    assert.match(second.stdout, /already present \(unchanged\)/);
    const removed = runScript("uninstall.mjs", ["--config", config, "--install-dir", install]);
    assert.equal(removed.status, 0, removed.stderr);
    assert.deepEqual(registrationEntries(readFileSync(config, "utf8")).map((e) => e.path), ["unrelated"]);
    assert.equal(readFileSync(config, "utf8").includes("// keep me"), true);
    assert.equal(existsSync(install), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M11-09: doctor exit codes and discovery survive isolated config", () => {
  const dir = tmpWithSpaces("doctor ü");
  try {
    const config = join(dir, "opencode.jsonc");
    writeFileSync(config, '{\n  "plugins": []\n}\n');
    const result = runScript("doctor.mjs", ["--json", "--config", config, "--install-dir", join(dir, "none")]);
    assert.ok([0, 1].includes(result.status ?? -1));
    const parsed = JSON.parse(result.stdout) as { checks: Array<{ name: string; status: string }> };
    assert.ok(parsed.checks.some((check) => check.name === "config_parse" && check.status === "PASS"));
    assert.equal(parsed.checks.some((check) => check.name === "plugin_registration" && check.status === "PASS"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
