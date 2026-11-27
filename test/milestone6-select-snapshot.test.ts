/**
 * Milestone 6 — Build tests for the shared JSONL snapshot selector.
 *
 * Only pure selector/formatter functions are exercised. No files, network,
 * credentials, global config or production code is touched by these tests.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { formatStats } from "../src/report/format-snapshot.ts";
import { sawJsonRecord, selectLatestSnapshot } from "../src/report/select-snapshot.ts";

type Obj = Record<string, unknown>;

const SESSION = "ses_m6_current";

function jsonl(...lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

function record(value: Obj): string {
  return JSON.stringify(value);
}

function snapshotLine(marker: string, schemaVersion: number, status: string): Obj {
  return {
    kind: "attribution_snapshot",
    marker,
    schemaVersion,
    status,
    targetVersion: "2.4.1",
    finalityReasons: [],
    diagnostics: {},
    measuredSteps: [],
    unavailableSteps: [],
    unattributedOutput: 0,
    mcpRollups: [],
    limitations: [],
  };
}

test("M6-05 selectLatestSnapshot: setup/snapshot/cleanup JSONL selects the last valid snapshot; malformed lines ignored; only snapshot order matters", () => {
  const setup = { kind: "setup", plugin: "token-attribution-engine", at: 1 };
  const cleanup = { kind: "cleanup", completed: true };
  const first = snapshotLine("first", 2, "final");
  const second = snapshotLine("second", 2, "incomplete");

  const ordered = jsonl(
    record(setup),
    "{not json",
    record(first),
    record(cleanup),
    "not-a-record",
    record(second),
  );
  assert.deepEqual(selectLatestSnapshot(ordered), second, "last valid snapshot must win");

  // Moving non-snapshot markers around cannot change the selected snapshot.
  const reorderedMarkers = jsonl(
    record(cleanup),
    "{not json",
    record(first),
    "garbage",
    record(second),
    record(setup),
  );
  assert.deepEqual(selectLatestSnapshot(reorderedMarkers), second);

  // Reversing the snapshots reverses the winner: latest valid wins, not v2-first.
  const reversedSnapshots = jsonl(record(second), record(setup), record(first));
  assert.deepEqual(selectLatestSnapshot(reversedSnapshots), first);

  // Malformed lines alone never select anything.
  assert.equal(selectLatestSnapshot(jsonl("{broken", "nope")), undefined);
});

test("M6-06 mixed v1 then v2: latest v2 selected and its schemaVersion shown; v1 never presented as current", () => {
  const v1: Obj = {
    kind: "attribution_snapshot",
    schemaVersion: 1,
    status: "unavailable",
    targetVersion: "2.4.1",
    finalityReasons: [],
    diagnostics: {},
    measuredSteps: [],
    unavailableSteps: [],
    unattributedOutput: 0,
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
    limitations: [],
  };
  const v2: Obj = { ...v1, schemaVersion: 2, status: "final", mcpRollups: [] };

  const selected = selectLatestSnapshot(jsonl(record(v1), "malformed", record(v2)));
  assert.ok(selected !== undefined, "a snapshot must be selected");
  assert.equal(selected.schemaVersion, 2, "the v2 snapshot must be selected");
  assert.equal(selected.status, "final");

  const out = formatStats(selected, SESSION);
  assert.match(out, /No completed prompts for this session yet/, "the selected v2 snapshot is shown");
  assert.doesNotMatch(out, /\bschema\b|status|unresolved|high|20/, "old v1 rollup details must not be presented");

  // The inverse order selects v1, which is disclosed as historical only.
  const inverted = selectLatestSnapshot(jsonl(record(v2), record(v1)));
  assert.ok(inverted !== undefined);
  assert.equal(inverted.schemaVersion, 1);
  const historical = formatStats(inverted, SESSION);
  assert.match(historical, /No completed prompts for this session yet/);
  assert.doesNotMatch(historical, /schema/, "stale version details must not leak into v1 output");
});

test("M6-07 no snapshot / malformed JSON only: undefined; sawJsonRecord distinguishes object records from malformed-only input", () => {
  assert.equal(selectLatestSnapshot(""), undefined, "empty input selects nothing");
  assert.equal(selectLatestSnapshot("\n\n"), undefined, "blank lines select nothing");

  const malformedOnly = "{not json\nnot-a-record\n{broken\n[]\n";
  assert.equal(selectLatestSnapshot(malformedOnly), undefined, "malformed-only input selects nothing");
  assert.equal(sawJsonRecord(malformedOnly), false, "malformed-only input has no JSON object record");

  const markersOnly = jsonl(
    record({ kind: "setup", plugin: "token-attribution-engine" }),
    record({ kind: "cleanup", completed: true }),
  );
  assert.equal(selectLatestSnapshot(markersOnly), undefined, "non-snapshot markers select nothing");
  assert.equal(sawJsonRecord(markersOnly), true, "markers are parseable JSON object records");

  const nonSnapshotWithMalformed = `${malformedOnly}${record({ kind: "tool", callID: "call_other" })}\n`;
  assert.equal(selectLatestSnapshot(nonSnapshotWithMalformed), undefined);
  assert.equal(sawJsonRecord(nonSnapshotWithMalformed), true, "a non-snapshot JSON object must be seen");

  const withSnapshot = jsonl(record({ kind: "attribution_snapshot", schemaVersion: 2, status: "final" }));
  assert.ok(selectLatestSnapshot(withSnapshot) !== undefined);
  assert.equal(sawJsonRecord(withSnapshot), true);
});
