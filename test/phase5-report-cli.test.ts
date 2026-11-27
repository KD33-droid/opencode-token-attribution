/**
 * Phase 5 E5 — CLI integration tests for the read-only report command.
 *
 * Spawns `node scripts/report.ts <file>` on temporary JSONL files. No
 * credentials, no live OpenCode process, no network, no global config.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/report.ts", import.meta.url));
const SESSION_A = "ses_alpha";
const SESSION_B = "ses_beta";

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function jsonl(records: unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

function withTempFile(content: string, body: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "phase5-report-cli-"));
  try {
    const file = join(dir, "attribution.jsonl");
    writeFileSync(file, content, "utf8");
    body(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(file: string) {
  return spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8" });
}

function diagnostics() {
  return {
    collection: {
      errors: 0,
      errorKinds: [],
      abort: false,
      consumerTermination: "natural",
    },
    evictions: {
      collectorEphemeral: 0,
      toolCalls: 0,
      ledgerSteps: 0,
      overlappingAttribution: false,
    },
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

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION_A] }],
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
    ...overrides,
  };
}

function step(sessionID: string, stepKey: string, output: number, allocated: number, unallocated: number) {
  const estimated = { callID: `${stepKey}_est`, allocated, eligible: true, weight: 10, allocationClass: "estimated" };
  const unavailable = {
    callID: `${stepKey}_unavail`,
    allocated: 0,
    eligible: false,
    weight: null,
    allocationClass: "unavailable",
  };
  const allocation = {
    stepKey,
    output,
    rows: [estimated, unavailable],
    allocated,
    unallocated,
    status: "incomplete",
    method: "output_weight_largest_remainder_v1",
    reasons: [],
  };
  return {
    stepKey,
    sessionID,
    assistantMessageID: `${stepKey}_msg`,
    measuredOutput: output,
    allocation,
    toolCalls: [],
    conservation: { allocated, unallocated, equalsOutput: allocated + unallocated === output, status: "incomplete" },
  };
}

test("phase5-cli-01: snapshot line among setup/cleanup markers is selected and reported", () => {
  withTempFile(
    jsonl([
      { kind: "setup", plugin: "token-attribution-engine", at: 1 },
      { kind: "attribution_snapshot", ...snapshot() },
      { kind: "cleanup", completed: true },
    ]),
    (file) => {
      const result = run(file);
      assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
      assert.match(result.stdout, /schemaVersion\s*2|schema\s*version:\s*2/i, "selected schemaVersion 2 must be displayed");
      assert.match(result.stdout, /INCOMPLETE/, "selected snapshot status must be displayed");
    },
  );
});

test("phase5-cli-02: mixed v1 then v2 lines select the latest v2 snapshot", () => {
  const historical = {
    kind: "attribution_snapshot",
    ...snapshot({
      schemaVersion: 1,
      status: "unavailable",
      mcpRollups: [
        {
          serverKey: null,
          sourceClass: "unresolved",
          allocated: 20,
          calls: 1,
          minConfidence: "high",
          unresolved: true,
        },
      ],
    }),
  };
  const current = {
    kind: "attribution_snapshot",
    ...snapshot({ schemaVersion: 2, status: "final", finalityReasons: [] }),
  };
  withTempFile(jsonl([historical, current]), (file) => {
    const result = run(file);
    assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
    assert.match(result.stdout, /schemaVersion\s*2|schema\s*version:\s*2/i, "latest v2 snapshot must be selected");
    assert.doesNotMatch(result.stdout, /schemaVersion\s*1\b|schema\s*v1\b/i, "older v1 snapshot must not be selected");
    assert.match(result.stdout, /FINAL/, "latest snapshot status must be displayed");
  });
});

test("phase5-cli-03: malformed lines without a snapshot exit non-zero with a clear message", () => {
  withTempFile('{not json\n{"kind":"tool"}\n\nnot-a-record\n', (file) => {
    const result = run(file);
    assert.notEqual(result.status, 0, "no-snapshot input must fail");
    assert.match(result.stderr, /snapshot|JSON/i, "error must explain the missing snapshot");
  });
  withTempFile(jsonl([{ kind: "setup", plugin: "token-attribution-engine", at: 1 }]), (file) => {
    const result = run(file);
    assert.notEqual(result.status, 0, "marker-only input must fail");
    assert.match(result.stderr, /snapshot/i, "error must explain the missing snapshot");
  });
});

test("phase5-cli-04: missing input file exits non-zero with a clear error", () => {
  const dir = mkdtempSync(join(tmpdir(), "phase5-report-cli-missing-"));
  const missing = join(dir, "absent.jsonl");
  rmSync(dir, { recursive: true, force: true });
  const result = run(missing);
  assert.notEqual(result.status, 0, "missing file must fail");
  assert.match(result.stderr, /cannot read|no such file|not found/i, "error must name the read failure");
});

test("phase5-cli-05: privacy sentinel in an unrelated marker line never reaches report output", () => {
  const sentinel = "CLI_PRIVACY_SENTINEL_9f3c NEVER_EMIT";
  withTempFile(
    jsonl([
      { kind: "setup", plugin: "token-attribution-engine", at: 1 },
      { kind: "tool", callID: "call_other", note: sentinel, arguments: sentinel },
      { kind: "attribution_snapshot", ...snapshot() },
    ]),
    (file) => {
      const result = run(file);
      assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
      assert.ok(!result.stdout.includes(sentinel), "sentinel leaked to stdout");
      assert.ok(!result.stderr.includes(sentinel), "sentinel leaked to stderr");
    },
  );
});

test("phase5-cli-06: run-wide counters stay global and MCP rollups are labelled derived", () => {
  const first = step(SESSION_A, "step_alpha_1", 100, 60, 40);
  const second = step(SESSION_B, "step_beta_1", 210, 130, 80);
  withTempFile(
    jsonl([
      {
        kind: "attribution_snapshot",
        ...snapshot({
          status: "final",
          finalityReasons: [],
          measuredSteps: [first, second],
          unattributedOutput: 120,
          mcpRollups: [
            {
              serverKey: "srv_example",
              sourceClass: "mcp_resolved",
              allocated: 60,
              calls: 1,
              minConfidence: "high",
              unresolved: false,
            },
          ],
        }),
      },
    ]),
    (file) => {
      const result = run(file);
      assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
      assert.match(result.stdout, /derived/i, "MCP rollups must be labelled derived");
      assert.match(result.stdout, /not a token addend/i, "MCP rollups must not be a token addend");
      assert.equal(occurrences(result.stdout, "RUN-WIDE COUNTERS"), 1, "run-wide counters section duplicated");
      for (const value of ["1111", "2222", "3333", "4444"]) {
        assert.equal(occurrences(result.stdout, value), 1, `run-wide counter ${value} duplicated per session`);
      }
      assert.ok(result.stdout.includes(SESSION_A) && result.stdout.includes(SESSION_B), "both sessions must appear");
    },
  );
});
