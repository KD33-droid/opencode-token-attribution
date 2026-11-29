#!/usr/bin/env node
// Runtime attribution harness (execution-to-attribution verification).
// Read-only: never modifies logs.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

interface ManifestEntry {
  sessionID: string;
  promptID?: string;
  type: "tool" | "mcp";
  tool: string;
  server?: string;
  mcpTool?: string;
  status?: string;
  callID?: string;
}

interface Args { attribution: string; ledger: string; correlator?: string; manifest?: string; outJson?: string; outMd?: string; }
function parseArgs(argv: string[]): Args {
  const args: Args = { attribution: ".smoke/attribution.jsonl", ledger: ".smoke/ledger.jsonl" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--attribution") args.attribution = argv[++i];
    else if (a === "--ledger") args.ledger = argv[++i];
    else if (a === "--correlator") args.correlator = argv[++i];
    else if (a === "--manifest") args.manifest = argv[++i];
    else if (a === "--out-json") args.outJson = argv[++i];
    else if (a === "--out-md") args.outMd = argv[++i];
  }
  return args;
}

function readLines(path?: string): any[] {
  if (!path) return [];
  try {
    return readFileSync(resolve(path), "utf8").split("\n").map((l) => l.trim()).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  } catch { return []; }
}

function matchKey(r: any): string {
  return `${r?.sessionID ?? r?.session ?? ""}\u0000${r?.callID ?? r?.id ?? ""}`;
}

function classify(manifest: ManifestEntry, attr: any[], corr: any[], ledger: any[]): { classification: string; stage: string; matched: any } {
  const candidates = attr.filter((r) => (r?.sessionID ?? r?.session) === manifest.sessionID && (manifest.callID ? (r?.callID ?? r?.id) === manifest.callID : (r?.toolName ?? r?.tool) === manifest.tool));
  const corrCandidates = corr.filter((r) => (r?.sessionID ?? r?.session) === manifest.sessionID && (manifest.callID ? (r?.callID ?? r?.id) === manifest.callID : (r?.toolName ?? r?.tool) === manifest.tool));
  const ledgerCandidates = ledger.filter((r) => (r?.sessionID ?? r?.session) === manifest.sessionID && (manifest.callID ? (r?.callID ?? r?.id) === manifest.callID : true));

  if (manifest.status && /fail/i.test(manifest.status)) {
    // failed execution: still may be attributed; classify as execution failed if not present
    if (candidates.length === 0) return { classification: "EXECUTION_FAILED", stage: "event capture", matched: null };
  }

  if (candidates.length === 0) {
    if (corrCandidates.length === 0) return { classification: "NOT_ATTRIBUTED", stage: "event capture", matched: null };
    return { classification: "NOT_ATTRIBUTED", stage: "snapshot generation", matched: corrCandidates[0] };
  }
  const rec = candidates[0];
  const identity = rec?.identity?.sourceClass ?? rec?.sourceClass;
  const unresolved = typeof identity === "string" && identity.includes("unresolved");
  const incomplete = rec?.lifecycle && /MISSING|BEFORE_ONLY|RUNNING/i.test(String(rec.lifecycle));
  if (unresolved) return { classification: "EXECUTED_BUT_UNRESOLVED", stage: "identity resolution", matched: rec };
  if (incomplete) return { classification: "EXECUTED_BUT_INCOMPLETE", stage: "lifecycle completion", matched: rec };
  if (corrCandidates.length === 0) return { classification: "EXECUTED_BUT_INCOMPLETE", stage: "correlator", matched: rec };
  if (ledgerCandidates.length === 0) return { classification: "EXECUTED_BUT_INCOMPLETE", stage: "ledger", matched: rec };
  return { classification: "EXECUTED_AND_ATTRIBUTED", stage: "none", matched: rec };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const attr = readLines(args.attribution);
  const ledger = readLines(args.ledger);
  const corr = readLines(args.correlator);
  const manifest: ManifestEntry[] = args.manifest ? JSON.parse(readFileSync(resolve(args.manifest), "utf8")) : [];

  const entries = manifest.map((m) => {
    const r = classify(m, attr, corr, ledger);
    return { expected: m, ...r };
  });

  // aggregation
  const dupCheck = new Map<string, number>();
  for (const r of attr) { const k = matchKey(r); dupCheck.set(k, (dupCheck.get(k) ?? 0) + 1); }
  const potentialDuplicates = [...dupCheck.entries()].filter(([, c]) => c > 1).map(([k]) => k);

  const agg = {
    expected: manifest.length,
    observed: attr.length,
    attributed: entries.filter((e) => e.classification === "EXECUTED_AND_ATTRIBUTED").length,
    unresolved: entries.filter((e) => e.classification === "EXECUTED_BUT_UNRESOLVED").length,
    incomplete: entries.filter((e) => e.classification === "EXECUTED_BUT_INCOMPLETE").length,
    failed: entries.filter((e) => e.classification === "EXECUTION_FAILED").length,
    notAttributed: entries.filter((e) => e.classification === "NOT_ATTRIBUTED").length,
    unmatchedRecords: attr.length - entries.filter((e) => e.matched).length,
    potentialDuplicates: potentialDuplicates.length,
  };

  const summary = { aggregation: agg, entries, potentialDuplicates };
  const json = JSON.stringify(summary, null, 2);
  if (args.outJson) writeFileSync(resolve(args.outJson), json); else process.stdout.write(json + "\n");
  if (args.outMd) {
    let md = `# Runtime attribution harness\n\n`;
    md += `- Expected: ${agg.expected}\n- Observed: ${agg.observed}\n- Attributed: ${agg.attributed}\n- Unresolved: ${agg.unresolved}\n- Incomplete: ${agg.incomplete}\n- Failed: ${agg.failed}\n- Not attributed: ${agg.notAttributed}\n- Unmatched records: ${agg.unmatchedRecords}\n- Potential duplicates: ${agg.potentialDuplicates}\n\n`;
    for (const e of entries) md += `- ${e.expected.type} ${e.expected.tool}: ${e.classification} (stage: ${e.stage})\n`;
    writeFileSync(resolve(args.outMd), md);
  }
}

main();