/**
 * Milestone 6 — CLI parity Build test for `scripts/report.ts`.
 *
 * Reuses the Phase 5 fixture style and spawn pattern; the CLI itself is read
 * only and unchanged. Temporary JSONL files are always removed; no credentials,
 * network, global config or live OpenCode process is involved.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/report.ts", import.meta.url));
const SESSION = "ses_m6_current";

function jsonl(records: unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

function withTempFile(content: string, body: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "m6-report-cli-parity-"));
  try {
    const file = join(dir, "attribution.jsonl");
    writeFileSync(file, content, "utf8");
    body(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(file?: string) {
  return spawnSync(process.execPath, file === undefined ? [SCRIPT] : [SCRIPT, file], { encoding: "utf8" });
}

function diagnostics() {
  return {
    collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural" },
    evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
    dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
    reconciliation: {
      verdicts: { consistent_diagnostic: 1 },
      negativeResidualSessions: [],
      indeterminateSessions: [],
    },
    cleanup: { completed: true, failedStages: [] },
    assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    unavailableSteps: { total: 0, emitted: 0, truncated: false },
  };
}

function snapshot() {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION] }],
    diagnostics: diagnostics(),
    measuredSteps: [],
    unavailableSteps: [],
    unattributedOutput: 0,
    mcpRollups: [],
    correctionCount: 1111,
    conflictCount: 2222,
    expiryCount: 3333,
    evictionCount: 4444,
    limitations: ["Report limitations are printed verbatim."],
  };
}

test("M6-08 CLI parity: Phase 5 exit codes and report behavior are preserved after selector extraction", () => {
  // Snapshot among marker lines: reported, exit 0.
  withTempFile(
    jsonl([
      { kind: "setup", plugin: "token-attribution-engine", at: 1 },
      { kind: "attribution_snapshot", ...snapshot() },
      { kind: "cleanup", completed: true },
    ]),
    (file) => {
      const result = run(file);
      assert.equal(result.status, 0, `CLI failed unexpectedly: ${result.stderr}`);
      assert.match(result.stdout, /ATTRIBUTION REPORT/, "Phase 5 report header must remain");
      assert.match(result.stdout, /schemaVersion\s*2|schema\s*version:\s*2/i, "selected schemaVersion 2 must be displayed");
      assert.match(result.stdout, /INCOMPLETE/, "selected snapshot status must be displayed");
    },
  );

  // No snapshot among valid JSON markers: exit 1 with a snapshot-specific error.
  withTempFile(
    jsonl([
      { kind: "setup", plugin: "token-attribution-engine", at: 1 },
      { kind: "cleanup", completed: true },
    ]),
    (file) => {
      const result = run(file);
      assert.equal(result.status, 1, "no-snapshot input must exit 1");
      assert.match(result.stderr, /snapshot/i, "the error must explain the missing snapshot");
    },
  );

  // No JSON records at all (malformed only): exit 1 with a JSON-specific error.
  withTempFile('{not json\n{"kind":"tool"}\n\nnot-a-record\n', (file) => {
    const result = run(file);
    assert.equal(result.status, 1, "malformed-only input must exit 1");
    assert.match(result.stderr, /JSON/i, "the error must explain the absent JSON records");
  });

  // Usage error: exit 2, unchanged from Phase 5.
  const usage = run();
  assert.equal(usage.status, 2, "missing file argument must exit 2");
  assert.match(usage.stderr, /Usage/i, "usage error must remain");
});
