#!/usr/bin/env node
/**
 * Phase 5 E4 — read an attribution JSONL file and print a human-readable
 * report from its latest valid snapshot. Read-only; no network, no telemetry.
 */
import { readFileSync } from "node:fs";
import { formatSnapshot } from "../src/report/format-snapshot.ts";
import {
  sawJsonRecord, selectLatestSnapshot, selectLatestSnapshotForSession,
} from "../src/report/select-snapshot.ts";

function fail(message: string, code: number): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const file = process.argv[2];
if (typeof file !== "string" || file.length === 0) {
  fail("Usage: npm run report -- <attribution.jsonl> [sessionID]", 2);
}
const sessionID = typeof process.argv[3] === "string" && process.argv[3].length > 0
  ? process.argv[3]
  : undefined;

let raw: string;
try {
  raw = readFileSync(file, "utf8");
} catch {
  fail("Cannot read attribution JSONL file", 2);
}

const selected = sessionID === undefined
  ? selectLatestSnapshot(raw)
  : selectLatestSnapshotForSession(raw, sessionID);

if (selected === undefined) {
  fail(sawJsonRecord(raw)
    ? "No attribution snapshot found in the supplied JSONL file"
    : "No valid JSON records found in the supplied JSONL file", 1);
}

try {
  process.stdout.write(`${formatSnapshot(selected)}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : "Unknown formatting error";
  fail(`Invalid snapshot: ${message}`, 1);
}
