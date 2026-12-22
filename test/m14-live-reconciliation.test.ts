/** M14-B — live canonicalization before cross-channel reconciliation. */
import assert from "node:assert/strict";
import test from "node:test";
import { buildLiveSnapshot } from "../src/report/live-snapshot.ts";
import { formatStats } from "../src/report/format-snapshot.ts";
import { reconcileCrossChannelCalls } from "../src/tools/cross-channel.ts";

const SESSION = "ses_m14_live";
const DURABLE_MSG = "msg_m14_durable";
const HOOK_MSG = "msg_m14_hook";
const CALL = "call_m14";

function step(): Record<string, unknown> {
  return {
    kind: "step",
    sessionID: SESSION,
    assistantMessageID: DURABLE_MSG,
    stepKey: "step_m14_durable",
    label: "measured",
    status: "final",
    at: 1,
    tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: 0,
  };
}

function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    kind: "tool",
    sessionID: SESSION,
    callID: CALL,
    toolName: "shell",
    codemode: false,
    codemodeConfirmed: false,
    lifecycle: "RUNNING",
    semanticOutcome: "unavailable",
    startedOrdinal: 5,
    evidence: [],
    corrections: 0,
    identity: { sourceClass: "native", serverKey: null },
    ...overrides,
  };
}

/** Five emitted rows for one native call across two differing messageIDs. */
function emittedRows(): Record<string, unknown>[] {
  return [
    row({
      assistantMessageID: DURABLE_MSG,
      lifecycle: "BEFORE_ONLY",
      startedOrdinal: 1,
      durable: { aggregateID: "agg_m14", seq: 1 },
      evidence: ["durable.input_started"],
    }),
    row({
      assistantMessageID: HOOK_MSG,
      lifecycle: "BEFORE_ONLY",
      startedOrdinal: 2,
      weight: { ok: true, bytes: 40 },
      evidence: ["hook.before"],
    }),
    row({
      assistantMessageID: HOOK_MSG,
      lifecycle: "RUNNING",
      codemodeConfirmed: true,
      startedOrdinal: 2,
      weight: { ok: true, bytes: 40 },
      namespaceRaw: "shell",
      evidence: ["hook.before"],
    }),
    row({
      assistantMessageID: HOOK_MSG,
      lifecycle: "RUNNING",
      codemodeConfirmed: false,
      startedOrdinal: 2,
      weight: { ok: true, bytes: 40 },
      namespaceRaw: "shell",
      evidence: ["hook.before"],
    }),
    row({
      assistantMessageID: HOOK_MSG,
      lifecycle: "COMPLETED_LIFECYCLE",
      codemodeConfirmed: false,
      startedOrdinal: 2,
      weight: { ok: true, bytes: 40 },
      semanticOutcome: "lifecycle_completed_unknown",
      evidence: ["hook.after.completed"],
      footprint: { method: "fallback_bytes_over_4_v1", classification: "estimated", combinedTokens: 20 },
    }),
  ];
}

test("M14-B1: realistic emitted multiplicity reconciles to one estimated row", () => {
  const snapshot = buildLiveSnapshot([step()], emittedRows(), { toolList: [], mcpList: null }, SESSION);
  assert.ok(snapshot);
  const snap = snapshot as { measuredSteps: Array<{ toolCalls: Array<Record<string, unknown>> }> };
  const rows = snap.measuredSteps[0].toolCalls.filter((call) => call.callID === CALL);
  assert.equal(rows.length, 1);
  const allocation = rows[0].allocation as { classification: string; row: { allocated: number } | null };
  assert.equal(allocation.classification, "estimated");
  assert.equal(allocation.row?.allocated, 20);
  const text = formatStats(snapshot, SESSION);
  assert.match(text, /Tools: shell ~20/);
  assert.doesNotMatch(text, /Tools: None/);
});

test("M14-B2: reconciler still fails closed on genuinely ambiguous groups", () => {
  const rows = emittedRows()
    .concat([row({
      assistantMessageID: "msg_m14_stray_hook",
      codemodeConfirmed: true,
      startedOrdinal: 3,
      evidence: ["hook.after.completed"],
    })]);
  const calls = rows.map((raw) => ({
    key: `${raw.sessionID}\u0000${raw.assistantMessageID}\u0000${raw.callID}`,
    sessionID: SESSION,
    assistantMessageID: raw.assistantMessageID as string,
    callID: CALL,
    toolName: "shell",
    codemode: false,
    codemodeConfirmed: raw.codemodeConfirmed === true,
    lifecycle: raw.lifecycle as "RUNNING",
    semanticOutcome: "unavailable" as const,
    startedOrdinal: raw.startedOrdinal as number,
    evidence: raw.evidence as string[],
    confidence: "high" as const,
    corrections: 0,
    durable: raw.durable as { aggregateID: string; seq: number; version: number } | undefined,
    identity: raw.identity as { sourceClass: "native"; serverKey: null },
  }));
  const reconciled = reconcileCrossChannelCalls(calls);
  // Multiple confirmed hooks remain unreconciled: no row is dropped and no
  // cross-channel identity promotion is invented.
  assert.equal(reconciled.length, calls.length);
  assert.equal(reconciled.some((call) => call.evidence.includes("cross_channel_identity_reconciled")), false);
});

test("M14-B3: genuinely distinct calls sharing a callID are not merged", () => {
  const other = emittedRows().map((raw) => ({ ...raw, assistantMessageID: `${raw.assistantMessageID}_other`, sessionID: "ses_m14_other" }));
  const snapshot = buildLiveSnapshot([step()], [...emittedRows(), ...other], { toolList: [], mcpList: null }, SESSION);
  assert.ok(snapshot);
  const rows = (snapshot as { measuredSteps: Array<{ toolCalls: Array<{ callID: string }> }> })
    .measuredSteps[0].toolCalls.filter((call) => call.callID === CALL);
  assert.equal(rows.length, 1);
});
