/** M14-A — session-scoped finalized snapshot selection. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  selectLatestSnapshot, selectLatestSnapshotForSession,
} from "../src/report/select-snapshot.ts";
import { buildStatsText } from "../src/report/stats-command.ts";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const X = "ses_m14_invoker";
const Y = "ses_m14_other";

function snapshot(session: string, status: string, options: {
  tokens?: number;
  toolName?: string;
  allocation?: "estimated" | "unavailable";
  withFootprint?: boolean;
} = {}): Record<string, unknown> {
  const estimated = options.allocation === "estimated";
  return {
    kind: "attribution_snapshot",
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status,
    finalityReasons: [],
    measuredSteps: [{
      stepKey: `step_${session}_${status}`,
      sessionID: session,
      assistantMessageID: `msg_${session}`,
      measuredOutput: options.tokens ?? 20,
      nativeUsage: { input: options.tokens ?? 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      allocation: { allocated: estimated ? 20 : 0, unallocated: estimated ? 0 : 20, status: "final", method: "m", reasons: [] },
      toolCalls: [{
        callID: `call_${session}`,
        sessionID: session,
        assistantMessageID: `msg_${session}`,
        stepKey: `step_${session}_${status}`,
        promptKey: null,
        toolName: options.toolName ?? "shell",
        lifecycle: "COMPLETED_LIFECYCLE",
        semanticOutcome: "lifecycle_completed_unknown",
        identity: { sourceClass: "native", serverKey: null },
        allocation: estimated
          ? { classification: "estimated", row: { allocated: 20, allocationClass: "estimated" } }
          : { classification: "unavailable", row: null },
        corrections: 0,
        ...(options.withFootprint === true
          ? { footprint: { method: "fallback_bytes_over_4_v1", classification: "estimated", combinedTokens: 25 } }
          : {}),
      }],
      conservation: { allocated: estimated ? 20 : 0, unallocated: estimated ? 0 : 20, equalsOutput: true, status: "final" },
    }],
    unavailableSteps: [],
    mcpRollups: [],
    limitations: [],
  };
}

function jsonl(...records: unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

test("M14-A1: a later other-session snapshot does not shadow the invoker session", () => {
  const raw = jsonl(
    snapshot(X, "final", { tokens: 100, allocation: "estimated", toolName: "edit" }),
    snapshot(Y, "final", { tokens: 900, allocation: "estimated", toolName: "write" }),
  );
  const selected = selectLatestSnapshotForSession(raw, X) as Record<string, unknown>;
  assert.equal((selected.measuredSteps as Array<Record<string, unknown>>)[0].sessionID, X);
  assert.equal((selectLatestSnapshot(raw) as Record<string, unknown>).measuredSteps
    ? (selectLatestSnapshot(raw) as { measuredSteps: Array<{ sessionID: string }> }).measuredSteps[0].sessionID
    : undefined, Y);
  const text = buildStatsText({ attributionPath: "unused", readFile: () => raw }, { sessionID: X }).text;
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.doesNotMatch(text, /900/);
  assert.match(text, /Tools: edit ~/);
});

test("M14-A2: the later snapshot for the same session wins", () => {
  const raw = jsonl(
    snapshot(X, "final", { tokens: 100, allocation: "estimated" }),
    snapshot(X, "final", { tokens: 200, allocation: "estimated" }),
  );
  const selected = selectLatestSnapshotForSession(raw, X) as {
    measuredSteps: Array<{ nativeUsage: { input: number } }>;
  };
  assert.equal(selected.measuredSteps[0].nativeUsage.input, 200);
});

test("M14-A3: no matching session keeps honest global fallback behavior", () => {
  const raw = jsonl(snapshot(Y, "final", { tokens: 900, allocation: "estimated" }));
  const selected = selectLatestSnapshotForSession(raw, X) as Record<string, unknown>;
  assert.equal((selected.measuredSteps as Array<Record<string, unknown>>)[0].sessionID, Y);
  const result = buildStatsText({ attributionPath: "unused", readFile: () => raw }, { sessionID: X });
  assert.equal(result.outcome, "delivered");
  assert.match(result.text, /No completed prompts for this session yet/);
  assert.doesNotMatch(result.text, /900/);
});

test("M14-A4: a later tool-less incomplete snapshot does not shadow an earlier final one", () => {
  const raw = jsonl(
    snapshot(X, "final", { tokens: 100, allocation: "estimated", toolName: "semgrep_scan" }),
    snapshot(X, "incomplete", { tokens: 100, allocation: "unavailable" }),
  );
  const selected = selectLatestSnapshotForSession(raw, X) as { status: string };
  assert.equal(selected.status, "final");
  const text = buildStatsText({ attributionPath: "unused", readFile: () => raw }, { sessionID: X }).text;
  assert.match(text, /Tools: semgrep_scan ~/);
});

test("M14-A4c: a final footprint-only snapshot outranks a later estimated incomplete one", () => {
  const finalFootprintOnly = snapshot(X, "final", { tokens: 100, allocation: "unavailable", withFootprint: true });
  const laterIncomplete = snapshot(X, "incomplete", { tokens: 100, allocation: "estimated" });
  const raw = jsonl(finalFootprintOnly, laterIncomplete);
  const selected = selectLatestSnapshotForSession(raw, X) as { status: string };
  assert.equal(selected.status, "final");
});

test("M14-A4b: a later estimated incomplete snapshot does not shadow an earlier final one", () => {
  const raw = jsonl(
    snapshot(X, "final", { tokens: 100, allocation: "estimated" }),
    snapshot(X, "incomplete", { tokens: 100, allocation: "estimated" }),
  );
  const selected = selectLatestSnapshotForSession(raw, X) as { status: string };
  assert.equal(selected.status, "final");
});

test("M14-A5: CLI default stays last-wins; optional session argument selects invoker data", () => {
  const root = mkdtempSync(join(tmpdir(), "opencode-m14-cli-"));
  try {
    const file = join(root, "attribution.jsonl");
    writeFileSync(file, jsonl(
      snapshot(X, "final", { tokens: 100, allocation: "estimated", toolName: "edit" }),
      snapshot(Y, "final", { tokens: 900, allocation: "estimated", toolName: "write" }),
    ));
    const run = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
      const result = spawnSync(process.execPath, [join(REPO, "scripts/report.ts"), ...args], {
        cwd: REPO, encoding: "utf8", timeout: 60000,
      });
      return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    };
    const defaultRun = run([file]);
    assert.equal(defaultRun.status, 0);
    assert.match(defaultRun.stdout, /ATTRIBUTION REPORT/);
    assert.match(defaultRun.stdout, /write/);
    assert.doesNotMatch(defaultRun.stdout, /edit/);
    const scoped = run([file, X]);
    assert.equal(scoped.status, 0);
    assert.match(scoped.stdout, /edit/);
    assert.doesNotMatch(scoped.stdout, /write/);
    assert.equal(defaultRun.stderr, "");
    assert.equal(scoped.stderr, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
