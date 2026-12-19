import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("harness runs and emits JSON summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  try {
    const attr = join(dir, "attribution.jsonl");
    const ledger = join(dir, "ledger.jsonl");
    writeFileSync(attr, JSON.stringify({ kind: "tool", identity: { sourceClass: "mcp_resolved" } }) + "\n");
    writeFileSync(ledger, JSON.stringify({ sessionID: "s1", callID: "c1" }) + "\n" + JSON.stringify({ sessionID: "s1", callID: "c2" }) + "\n");
    const res = spawnSync(process.execPath, ["scripts/harness.ts", "--attribution", attr, "--ledger", ledger, "--out-json", join(dir, "out.json")], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
    assert.equal(out.aggregation.observed, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("harness manifest classifies attributed and unresolved", () => {
  const dir = mkdtempSync(join(tmpdir(), "harnessm-"));
  try {
    const attr = join(dir, "attribution.jsonl");
    const ledger = join(dir, "ledger.jsonl");
    const corr = join(dir, "correlator.jsonl");
    const manifest = join(dir, "manifest.json");
    writeFileSync(attr, JSON.stringify({ kind: "tool", sessionID: "s1", callID: "c1", toolName: "shell", identity: { sourceClass: "native" } }) + "\n" +
      JSON.stringify({ kind: "tool", sessionID: "s1", callID: "c2", toolName: "read", identity: { sourceClass: "mcp_unresolved" } }) + "\n");
    writeFileSync(ledger, JSON.stringify({ sessionID: "s1", callID: "c1" }) + "\n" + JSON.stringify({ sessionID: "s1", callID: "c2" }) + "\n");
    writeFileSync(corr, JSON.stringify({ sessionID: "s1", callID: "c1" }) + "\n" + JSON.stringify({ sessionID: "s1", callID: "c2" }) + "\n");
    writeFileSync(manifest, JSON.stringify([{ sessionID: "s1", type: "tool", tool: "shell", callID: "c1", status: "completed" }, { sessionID: "s1", type: "tool", tool: "read", callID: "c2", status: "completed" }]));
    const res = spawnSync(process.execPath, ["scripts/harness.ts", "--attribution", attr, "--ledger", ledger, "--correlator", corr, "--manifest", manifest, "--out-json", join(dir, "out.json")], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
    assert.equal(out.aggregation.attributed, 1);
    assert.equal(out.aggregation.unresolved, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});