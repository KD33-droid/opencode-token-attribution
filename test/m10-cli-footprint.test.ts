/** M10 — CLI report footprint parity tests. Deterministic fixtures only. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { formatSnapshot } from "../src/report/format-snapshot.ts";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SESSION = "ses_m10";
const OTHER = "ses_m10_other";

const FOOTPRINT = {
  method: "fallback_bytes_over_4_v1",
  classification: "estimated",
  combinedTokens: 296,
  arg: { ok: true, estimatedTokens: 13, structuralBytes: 49 },
  result: { ok: true, estimatedTokens: 283, structuralBytes: 1129 },
};

function call(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    callID: "call_1",
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    stepKey: "step_1",
    promptKey: null,
    toolName: "shell",
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: { sourceClass: "native", serverKey: null },
    allocation: {
      classification: "estimated",
      row: { callID: "call_1", allocated: 20, eligible: true, weight: 40, allocationClass: "estimated" },
    },
    corrections: 0,
    ...overrides,
  };
}

function snapshot(tools: unknown[], session = SESSION): Record<string, unknown> {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "final",
    measuredSteps: [{
      stepKey: "step_1",
      sessionID: session,
      assistantMessageID: "msg_1",
      measuredOutput: 100,
      allocation: { allocated: 20, unallocated: 80, status: "final", method: "m", reasons: [] },
      toolCalls: tools,
      conservation: { allocated: 20, unallocated: 80, equalsOutput: true, status: "final" },
      nativeUsage: { input: 500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
    }],
    unavailableSteps: [],
    mcpRollups: [],
    limitations: [],
  };
}

function report(tools: unknown[], session = SESSION): string {
  return formatSnapshot(snapshot(tools, session));
}

test("M10-01: local-tool footprint shown with ~ and no estimate section when absent", () => {
  const withFootprint = report([call({ footprint: FOOTPRINT })]);
  assert.match(withFootprint, /TOOL FOOTPRINTS \(estimated; supplementary, not native usage or billing\)/);
  assert.match(withFootprint, /  Local tools\n    shell ~296 tokens/);
  assert.equal(formatSnapshot(snapshot([call()])).includes("TOOL FOOTPRINTS"), false);
});

test("M10-02: MCP footprint separated from local and named by server key", () => {
  const text = report([
    call({ footprint: { ...FOOTPRINT, combinedTokens: 69 } }),
    call({
      callID: "call_mcp",
      toolName: "semgrep_get_supported_languages",
      identity: { sourceClass: "mcp_resolved", serverKey: "semgrep" },
      footprint: FOOTPRINT,
    }),
  ]);
  assert.match(text, /  Local tools\n    shell ~69 tokens/);
  assert.match(text, /  MCP\n    semgrep ~296 tokens/);
  assert.equal(text.indexOf("Local tools") < text.indexOf("  MCP"), true);
});

test("M10-03: unavailable footprint is explicit, never zero", () => {
  const text = report([call({
    footprint: {
      method: "fallback_bytes_over_4_v1",
      classification: "unavailable",
      reason: "result_serialization_failed",
    },
  })]);
  assert.match(text, /    shell unavailable \(result_serialization_failed\)/);
  assert.equal(text.includes("~0 tokens"), false);
});

test("M10-04: failed lifecycle and MCP error result keep valid footprints", () => {
  const text = report([
    call({
      callID: "call_failed",
      lifecycle: "FAILED_LIFECYCLE",
      semanticOutcome: "hook_error",
      footprint: FOOTPRINT,
    }),
    call({
      callID: "call_mcp_err",
      toolName: "semgrep_scan",
      identity: { sourceClass: "mcp_probable", serverKey: "semgrep" },
      lifecycle: "FAILED_LIFECYCLE",
      footprint: { ...FOOTPRINT, combinedTokens: 49 },
    }),
  ]);
  assert.match(text, /    shell ~296 tokens/);
  assert.match(text, /    semgrep ~49 tokens/);
});

test("M10-05: allocation unavailable/incomplete does not suppress footprints", () => {
  for (const allocation of [
    { classification: "unavailable", row: null },
    { classification: "estimated", row: { allocated: 0, allocationClass: "incomplete" } },
  ]) {
    const text = report([call({ allocation, footprint: FOOTPRINT })]);
    assert.match(text, /    shell ~296 tokens/);
  }
});

test("M10-06: footprints never alter native or allocation totals", () => {
  const without = report([call()]);
  const withFootprint = report([call({ footprint: FOOTPRINT })]);
  const sessionLine = (text: string): string | undefined =>
    text.split("\n").find((line) => line.startsWith("Session "));
  assert.equal(sessionLine(withFootprint), sessionLine(without));
  assert.match(withFootprint, /measured output 100 tokens \(measured\); allocated 20 tokens \(estimated\)/);
});

test("M10-07: duplicate callID prefers the footprint-bearing row", () => {
  const text = report([
    call({ footprint: undefined, identity: { sourceClass: "mcp_unresolved", serverKey: null } }),
    call({
      footprint: FOOTPRINT,
      identity: { sourceClass: "mcp_resolved", serverKey: "semgrep" },
      toolName: "semgrep_scan",
    }),
  ]);
  assert.match(text, /  MCP\n    semgrep ~296 tokens/);
  assert.equal(/Local tools/.test(text), false);
});

test("M10-08: sessions are separated; other-session data is not mixed", () => {
  const snap = snapshot([call({ footprint: FOOTPRINT })]);
  const otherStep = (snap.measuredSteps as Record<string, unknown>[])[0];
  snap.measuredSteps = [
    ...(snap.measuredSteps as unknown[]),
    { ...(otherStep as Record<string, unknown>), sessionID: OTHER, stepKey: "step_2" },
  ];
  const text = formatSnapshot(snap);
  const measuredLines = text.split("\n").filter((line) => line.startsWith("Session ") && line.includes("measured output"));
  assert.equal(measuredLines.filter((line) => line.startsWith("Session ses_m10:")).length, 1);
  assert.equal(measuredLines.filter((line) => line.startsWith("Session ses_m10_other:")).length, 1);
});

test("M10-09: output ordering is deterministic under input shuffling", () => {
  const a = call({ callID: "call_b", toolName: "write", footprint: { ...FOOTPRINT, combinedTokens: 11 } });
  const b = call({ callID: "call_a", toolName: "edit", footprint: { ...FOOTPRINT, combinedTokens: 22 } });
  assert.equal(report([a, b]), report([b, a]));
});

test("M10-10: explicit-file CLI report keeps exit 0 and emits footprints", () => {
  const root = mkdtempSync(join(tmpdir(), "opencode-m10-cli-"));
  try {
    const file = join(root, "attribution.jsonl");
    const snap = snapshot([
      call({ footprint: { ...FOOTPRINT, combinedTokens: 3144 } }),
      call({
        callID: "call_mcp",
        toolName: "semgrep_get_supported_languages",
        identity: { sourceClass: "mcp_resolved", serverKey: "semgrep" },
        footprint: FOOTPRINT,
      }),
    ]);
    writeFileSync(file, `${JSON.stringify({ kind: "setup" })}\n${JSON.stringify(snap)}\n`);
    const run = spawnSync(process.execPath, [join(REPO, "scripts/report.ts"), file], {
      cwd: REPO, encoding: "utf8", timeout: 60000,
    });
    assert.equal(run.status, 0);
    assert.match(run.stdout, /    shell ~3,144 tokens/);
    assert.match(run.stdout, /    semgrep ~296 tokens/);
    assert.equal(run.stderr, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("M10-11: CLI exit codes unchanged for missing/unreadable input", () => {
  const missing = spawnSync(process.execPath, [join(REPO, "scripts/report.ts")], {
    cwd: REPO, encoding: "utf8", timeout: 60000,
  });
  assert.equal(missing.status, 2);
  const absent = spawnSync(process.execPath, [join(REPO, "scripts/report.ts"), "/no/such/file.jsonl"], {
    cwd: REPO, encoding: "utf8", timeout: 60000,
  });
  assert.equal(absent.status, 2);
});
