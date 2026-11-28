#!/usr/bin/env node
/**
 * M9 credential-free smoke test.
 *
 * Generates isolated configs with resolved absolute paths, drives OpenCode
 * against local fixtures only, and reports structural PASS/FAIL lines. This is
 * FIXTURE validation, not genuine provider or genuine MCP runtime validation.
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv, NODE_FLOOR, nodeFloorOk, runCli } from "./lib/platform.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FAKE_SERVER = join(REPO, "test/fixtures/fake-model-server.mjs");
const MCP_SERVER = join(REPO, "test/fixtures/local-mcp-server.mjs");

function args(argv) {
  const out = { plugin: REPO, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--plugin") out.plugin = resolve(argv[++i] ?? "");
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

function freePort(start) {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", () => resolvePort(freePort(start + 1)));
    server.listen(start, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
}

function configFor(port, pluginRoot, toolName) {
  const plugin = resolve(pluginRoot, "plugins/token-attribution-correlator");
  return `{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{ "package": ${JSON.stringify(plugin)}, "options": {} }],
  "providers": {
    "fake": {
      "name": "Deterministic fixture model",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "http://127.0.0.1:${port}/v1",
        "apiKey": "fake",
        "provider": "fake"
      },
      "models": {
        "tool": {
          "modelID": "tool",
          "name": "Fixture tool model",
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "limit": { "context": 8192, "output": 1024 }
        }
      }
    }
  },
  "mcp": {
    "servers": {
      "alpha": {
        "type": "local",
        "command": ["node", ${JSON.stringify(MCP_SERVER)}],
        "codemode": false,
        "protocol": "legacy"
      }
    }
  },
  "model": "fake/tool",
  "compaction": { "auto": false },
  "permissions": [{ "action": "*", "resource": "*", "effect": "allow" }],
  "update": "disable"
}
`;
}

function readRecords(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.length > 0).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

async function waitReady(child, timeoutMs = 15000) {
  return new Promise((resolveReady, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error("fixture server readiness timeout")), timeoutMs);
    child.stdout.on("data", (part) => {
      buffer += part.toString();
      if (buffer.includes("FAKE_MODEL_READY")) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`fixture server exited early (${code})`));
    });
  });
}

async function scenario(root, name, toolName, pluginRoot, results) {
  const port = await freePort(19000 + Math.floor(Math.random() * 1000));
  const workspace = join(root, name);
  const home = join(workspace, "home");
  const logs = join(workspace, "logs");
  mkdirSync(home, { recursive: true });
  mkdirSync(logs, { recursive: true });
  const config = join(workspace, "opencode.jsonc");
  writeFileSync(config, configFor(port, pluginRoot, toolName));

  const server = spawn(process.execPath, [FAKE_SERVER], {
    cwd: workspace,
    env: isolatedEnv(home, { FAKE_MODEL_PORT: String(port), FAKE_TOOL_NAME: toolName }),
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    await waitReady(server);
    const attribution = join(logs, "attribution.jsonl");
    const ledger = join(logs, "ledger.jsonl");
    const env = isolatedEnv(home, {
      OPENCODE_CONFIG: config,
      OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG: join(logs, "correlator.jsonl"),
      OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG: ledger,
      OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG: attribution,
    });
    const run = runCli("opencode", ["run", "--standalone", "--auto", "-m", "fake/tool", "probe"], {
      cwd: workspace, env, encoding: "utf8", timeout: 180000,
    });
    results.push({
      name,
      status: run.status === 0 ? "PASS" : "FAIL",
      detail: run.status === 0 ? `opencode_run_exit=${run.status}`
        : `opencode_run_exit=${run.status}${process.env.M9_DEBUG === "1" ? ` stderr=${(run.stderr ?? "").slice(0, 400)}` : ""}`,
    });
    if (run.status !== 0) return;

    const records = readRecords(attribution);
    const kinds = {};
    for (const record of records) kinds[record.kind] = (kinds[record.kind] ?? 0) + 1;
    results.push({ name, status: (kinds.setup ?? 0) > 0 && (kinds.cleanup ?? 0) > 0 ? "PASS" : "FAIL", detail: `setup=${kinds.setup ?? 0} cleanup=${kinds.cleanup ?? 0}` });

    const tools = records.filter((record) => record.kind === "tool");
    const footprinted = tools.filter((record) => record.footprint?.classification === "estimated");
    results.push({ name, status: footprinted.length > 0 ? "PASS" : "FAIL", detail: `tool_records=${tools.length} estimated_footprints=${footprinted.length}` });

    if (name === "mcp") {
      const mcp = tools.filter((record) => typeof record.identity?.sourceClass === "string" && record.identity.sourceClass.startsWith("mcp_"));
      results.push({ name, status: mcp.length > 0 ? "PASS" : "FAIL", detail: `mcp_identity_records=${mcp.length}` });
    }

    const snapshot = records.filter((record) => record.kind === "attribution_snapshot");
    results.push({ name, status: snapshot.length > 0 ? "PASS" : "FAIL", detail: `snapshots=${snapshot.length}` });

    const report = spawnSync(process.execPath, [join(REPO, "scripts/report.ts"), attribution], {
      cwd: REPO, env, encoding: "utf8", timeout: 60000,
    });
    const reportOk = report.status === 0 && report.stdout.includes("ATTRIBUTION REPORT");
    results.push({ name, status: reportOk ? "PASS" : "FAIL", detail: `report_exit=${report.status}` });

    const text = records.map((r) => JSON.stringify(r)).join("\n") + (report.stdout ?? "");
    const leaked = ["Bearer ", "sk-", "eyJ", "BEGIN PRIVATE KEY", "M9_CANARY_9d41"]
      .filter((needle) => text.includes(needle)).length;
    results.push({ name, status: leaked === 0 ? "PASS" : "FAIL", detail: `privacy_hits=${leaked}` });
  } finally {
    server.kill();
  }
}

async function main() {
  const opts = args(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write("Usage: node scripts/smoke.mjs [--plugin <repo-or-install-dir>]\n");
    return 0;
  }
  if (!nodeFloorOk()) {
    process.stderr.write(`M9 smoke: FAILED — Node ${NODE_FLOOR} is required\n`);
    return 1;
  }
  const root = mkdtempSync(join(tmpdir(), "opencode-m9-smoke-"));
  const results = [];
  try {
    await scenario(root, "shell", "shell", opts.plugin, results);
    await scenario(root, "mcp", "alpha_ping", opts.plugin, results);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  for (const result of results) process.stdout.write(`[${result.status}] ${result.name}: ${result.detail}\n`);
  const failures = results.filter((r) => r.status === "FAIL").length;
  process.stdout.write(`\nM9 smoke (FIXTURE-BASED, credential-free): ${results.length - failures}/${results.length} checks passed.\n`);
  return failures === 0 ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`M9 smoke: ERROR — ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
