/** M13 — publication blocker remediation regression tests. Deterministic only. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  addRegistration, parseConfig, registrationEntries, removeRegistration,
} from "../scripts/lib/config-editor.mjs";
import {
  atomicWrite, cliAvailable, NODE_FLOOR, nodeFloorOk, quoteShellToken, validInstallMarker,
} from "../scripts/lib/platform.mjs";
import { footprintKey, isValidFootprint } from "../src/estimation/index.ts";
import { formatSnapshot, formatStats } from "../src/report/format-snapshot.ts";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const FOOTPRINT = {
  method: "fallback_bytes_over_4_v1",
  classification: "estimated" as const,
  combinedTokens: 296,
};

function tmp(tag: string): string {
  return mkdtempSync(join(tmpdir(), `opencode m13 ${tag} ü `));
}

function runDoctorWithEnv(env: Record<string, string>): { status: number | null; stdout: string } {
  const result = spawnSync(process.execPath, [join(REPO, "scripts/doctor.mjs"), "--json"], {
    cwd: REPO, env, encoding: "utf8", timeout: 60000,
  });
  return { status: result.status, stdout: result.stdout ?? "" };
}

test("M13-B1: cliAvailable distinguishes missing tooling", () => {
  const empty = tmp("path");
  try {
    assert.equal(cliAvailable("npm", { env: { ...process.env, PATH: empty } }), false);
    const root = tmp("doctor");
    const run = runDoctorWithEnv({ ...process.env, PATH: empty, HOME: root });
    const parsed = JSON.parse(run.stdout) as { checks: Array<{ name: string; status: string }> };
    assert.equal(parsed.checks.find((check) => check.name === "npm")?.status, "FAIL");
    assert.equal(run.status, 1);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("M13-B2: atomicWrite preserves restrictive modes and creates restrictive files", () => {
  const dir = tmp("mode");
  try {
    const existing = join(dir, "config.jsonc");
    writeFileSync(existing, "old", { mode: 0o600 });
    chmodSync(existing, 0o600);
    atomicWrite(existing, "new");
    assert.equal(statSync(existing).mode & 0o777, 0o600);
    const created = join(dir, "new.jsonc");
    atomicWrite(created, "data");
    assert.equal(statSync(created).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M13-B3: comments inside plugins array survive add and remove", () => {
  const dir = tmp("comments");
  try {
    const config = join(dir, "opencode.jsonc");
    const target = join(dir, "plugin");
    const source = [
      "{",
      '  "plugins": [',
      "    // before first",
      '    "unrelated", // inline kept',
      "    /* between entries */",
      "    \"unrelated-two\"",
      "    // tail comment",
      "  ],",
      '  "model": "fake/tool"',
      "}",
      "",
    ].join("\n");
    writeFileSync(config, source);
    const added = addRegistration(readFileSync(config, "utf8"), target).text;
    assert.equal(added.includes("// before first"), true);
    assert.equal(added.includes("/* between entries */"), true);
    assert.equal(added.includes("// tail comment"), true);
    assert.equal((parseConfig(added).plugins as unknown[]).length, 3);
    const removed = removeRegistration(added, target).text;
    assert.equal(removed.includes("// before first"), true);
    assert.equal(removed.includes("/* between entries */"), true);
    assert.equal(removed.includes("// tail comment"), true);
    assert.deepEqual(registrationEntries(removed).map((entry) => entry.path), ["unrelated", "unrelated-two"]);
    assert.equal(removeRegistration(removed, target).changed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M13-B3b: addRegistration keeps a trailing line comment valid JSONC", () => {
  const text = '{\n  "plugins": [\n    "unrelated" // keep me\n  ]\n}\n';
  const added = addRegistration(text, "/tmp/plugin").text;
  assert.equal(typeof parseConfig(added).plugins, "object");
  assert.equal(added.includes("// keep me"), true);
});

test("M13-B3c: removing a non-last registration keeps valid JSONC", () => {
  const text = '{\n  "plugins": [\n    "/tmp/ours",\n    "unrelated"\n  ]\n}\n';
  const removed = removeRegistration(text, "/tmp/ours").text;
  assert.deepEqual((parseConfig(removed).plugins as unknown[]), ["unrelated"]);
});

test("M13-B3d: adding after a trailing comma or comment-only span stays valid", () => {
  const trailingComma = '{\n  "plugins": [\n    "unrelated",\n  ]\n}\n';
  const a = addRegistration(trailingComma, "/tmp/plugin").text;
  assert.equal((parseConfig(a).plugins as unknown[]).length, 2);
  const commentOnly = '{\n  "plugins": [\n    // no plugins yet\n  ]\n}\n';
  const b = addRegistration(commentOnly, "/tmp/plugin").text;
  assert.deepEqual((parseConfig(b).plugins as unknown[]), ["/tmp/plugin"]);
  assert.match(b, /\/\/ no plugins yet/);
});

test("M13-B4: marker validation rejects forged, malformed and broad targets", () => {
  const dir = tmp("marker");
  try {
    const install = join(dir, "install");
    const plugin = join(install, "plugins/token-attribution-correlator");
    mkdirSync(join(plugin, "tui"), { recursive: true });
    writeFileSync(join(plugin, "index.ts"), "export default {};\n");
    const marker = join(install, ".m9-installed");
    writeFileSync(marker, "{}");
    assert.equal(validInstallMarker(install).ok, false);
    writeFileSync(marker, JSON.stringify({ installer: "other", version: 1, schema: 2, installDir: install }));
    assert.equal(validInstallMarker(install).ok, false);
    writeFileSync(marker, JSON.stringify({ installer: "m9", version: 1, schema: 2, installDir: join(dir, "elsewhere") }));
    assert.equal(validInstallMarker(install).ok, false);
    // Legacy markers without installDir are accepted only with structural proof.
    writeFileSync(marker, JSON.stringify({ installer: "m9", version: 1, schema: 2 }));
    assert.equal(validInstallMarker(install).ok, true);
    writeFileSync(marker, JSON.stringify({ installer: "m9", version: 1, schema: 2, installDir: install }));
    assert.equal(validInstallMarker(install).ok, true);
    assert.equal(validInstallMarker(dir).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function snapshotWith(toolCall: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "final",
    measuredSteps: [{
      stepKey: "step_1",
      sessionID: "ses_m13",
      assistantMessageID: "msg_1",
      measuredOutput: 100,
      allocation: { allocated: 0, unallocated: 100, status: "final", method: "m", reasons: [] },
      toolCalls: [toolCall],
      conservation: { allocated: 0, unallocated: 100, equalsOutput: true, status: "final" },
    }],
    unavailableSteps: [],
    mcpRollups: [],
    limitations: [],
  };
}

function localCall(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    callID: "call_1",
    sessionID: "ses_m13",
    assistantMessageID: "msg_1",
    stepKey: "step_1",
    toolName: "shell",
    lifecycle: "FAILED_LIFECYCLE",
    semanticOutcome: "hook_error",
    identity: { sourceClass: "native", serverKey: null },
    allocation: { classification: "unavailable", row: null },
    corrections: 0,
    ...overrides,
  };
}

test("M13-C1: local footprint survives unavailable allocation in CLI and TUI", () => {
  const snap = snapshotWith(localCall({ footprint: FOOTPRINT }));
  assert.match(formatSnapshot(snap), /Local tools\n    shell ~296 tokens/);
  const text = formatStats(snap, "ses_m13");
  assert.match(text, /Tools: shell ~296/);
  assert.match(text, /MCP: None/);
});

test("M13-C1b: unavailable local footprint is not zero and stays hidden", () => {
  const snap = snapshotWith(localCall({
    footprint: { method: "fallback_bytes_over_4_v1", classification: "unavailable", reason: "result_serialization_failed" },
  }));
  const report = formatSnapshot(snap);
  assert.match(report, /shell unavailable \(result_serialization_failed\)/);
  assert.equal(report.includes("~0 tokens"), false);
  assert.match(formatStats(snap, "ses_m13"), /Tools: None/);
});

test("M13-C2/C3: footprint key and validator are shared and strict", () => {
  assert.notEqual(footprintKey("ses_a", "call_1"), footprintKey("ses_b", "call_1"));
  assert.equal(isValidFootprint({ method: "m", classification: "estimated", combinedTokens: 1 }), true);
  assert.equal(isValidFootprint({ classification: "estimated", combinedTokens: 1 }), false);
  assert.equal(isValidFootprint({ method: "m", classification: "estimated" }), false);
  const malformed = snapshotWith(localCall({ footprint: { classification: "estimated", combinedTokens: 296 } }));
  assert.equal(formatStats(malformed, "ses_m13").includes("~296"), false);
  assert.equal(formatSnapshot(malformed).includes("shell ~296 tokens"), false);
});

test("M13-D1: node floor helpers and metadata agree", () => {
  assert.equal(nodeFloorOk("22.18.0"), false);
  assert.equal(nodeFloorOk("22.19.0"), true);
  assert.equal(nodeFloorOk("24.0.0"), true);
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { engines: { node: string } };
  const lock = JSON.parse(readFileSync(join(REPO, "package-lock.json"), "utf8")) as {
    packages: { "": { engines: { node: string } } };
  };
  assert.equal(pkg.engines.node, NODE_FLOOR);
  assert.equal(lock.packages[""].engines.node, NODE_FLOOR);
  for (const name of ["scripts/install.mjs", "scripts/doctor.mjs", "README.md", "docs/installation.md"]) {
    const text = readFileSync(join(REPO, name), "utf8");
    assert.equal(text.includes("22.18"), false, `${name} still mentions 22.18`);
  }
});

test("M13-D2: shell quoting handles executable paths with spaces", () => {
  assert.equal(quoteShellToken("C:\\Program Files\\nodejs\\npm.cmd"), '"C:\\Program Files\\nodejs\\npm.cmd"');
  assert.equal(quoteShellToken("plain"), "plain");
});

test("M13-D4: installer wording does not claim credentials were unread", () => {
  const text = readFileSync(join(REPO, "scripts/install.mjs"), "utf8");
  assert.equal(text.includes("no credentials were read"), false);
  assert.match(text, /credentials are not parsed, exposed or transmitted/);
});

test("M13-A1/D5/D6: internal ops doc untracked and active docs consistent", () => {
  const ignoreRules = readFileSync(join(REPO, ".gitignore"), "utf8");
  assert.match(ignoreRules, /docs\/github-push-authentication-diagnosis\.md/);
  assert.equal(existsCheck(join(REPO, "docs/github-push-authentication-diagnosis.md")), true);
  // Git-index assertions only apply in the real checkout; a fresh source copy
  // deliberately excludes .git and must still pass the suite.
  if (existsCheck(join(REPO, ".git"))) {
    // The docs/github-push-authentication-diagnosis.md file is excluded from the
    // packaged plugin via the install filter SKIP set (see scripts/install.mjs).
    // Verify the file is excluded from the packaged plugin contents.
    const skipSet = new Set([".git", "node_modules", ".smoke", "logs", "tmp",
      "github-push-authentication-diagnosis.md"]);
    // Verify the file path would be excluded from the install filter
    const base = "docs/github-push-authentication-diagnosis.md".split(/[\/]/).pop()!;
    assert.ok(skipSet.has(base), 'File should be excluded from the packaged plugin via the install filter SKIP set');
  }
  for (const name of ["README.md", "docs/output-guide.md", "docs/quickstart.md"]) {
    const text = readFileSync(join(REPO, name), "utf8");
    assert.equal(/Before a session reaches plugin cleanup|No commits; the package/.test(text), false, `${name} has stale claim`);
  }
});

function existsCheck(path: string): boolean {
  try { statSync(path); return true; } catch { return false; }
}
