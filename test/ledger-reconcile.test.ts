import assert from "node:assert/strict";
import test from "node:test";
import type { DurableRef, NormalizedEvent, SafeEventData } from "../src/collect/index.ts";
import { createLedger, type Ledger, type Tokens } from "../src/ledger/index.ts";

function tokens(input: number, output = 0, reasoning = 0, read = 0, write = 0): Tokens {
  return { input, output, reasoning, cache: { read, write } };
}

function ev(
  eventType: string,
  data: Record<string, unknown>,
  created: number,
  durable?: DurableRef,
  sessionID = "ses_1",
): NormalizedEvent {
  const payload = { sessionID, ...data } as unknown as SafeEventData;
  return {
    eventType,
    eventID: null,
    created,
    ...(durable === undefined ? {} : { durable }),
    sessionID,
    data: payload,
  };
}

const durable = (seq: number, aggregateID = "ses_1"): DurableRef => ({ aggregateID, seq, version: 1 });

function ended(value: Tokens, costUSD: number, seq = 2, created = 2000): NormalizedEvent {
  return ev("session.step.ended", { assistantMessageID: "msg_1", finish: "stop", tokens: value, costUSD }, created, durable(seq));
}

function failed(value: Tokens | undefined, costUSD: number | undefined, seq = 3, created = 2100): NormalizedEvent {
  return ev(
    "session.step.failed",
    {
      assistantMessageID: "msg_fail",
      finish: "error",
      errorType: "provider_error",
      ...(value === undefined ? {} : { tokens: value }),
      ...(costUSD === undefined ? {} : { costUSD }),
    },
    created,
    durable(seq),
  );
}

function aux(value: Tokens, costUSD: number, seq = 4, created = 2200, sessionID = "ses_1"): NormalizedEvent {
  return ev(
    "session.compaction.ended",
    { reason: "auto", tokens: value, costUSD, model: { providerID: "fake", id: "tool" } },
    created,
    durable(seq, sessionID),
    sessionID,
  );
}

function assertDisjointness(ledger: Ledger, sessionID = "ses_1"): void {
  assert.deepEqual(ledger.reconcile(sessionID).disjointness, { additiveSet: "enforced", subsetOfC: "unproven" });
}

test("R1: missing snapshot yields missing_snapshot; addends are still computed", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  const result = ledger.reconcile("ses_1");
  assert.equal(result.verdict, "missing_snapshot");
  assert.equal(result.C.label, "unavailable");
  assert.equal(result.C.value, null);
  assert.equal(result.P.label, "measured");
  assert.equal(result.P.value, 0.001);
  assert.equal(result.residual.label, "unavailable");
  assert.equal(result.residual.value, null);
  assert.ok(result.reasons.includes("missing_snapshot"));
  assertDisjointness(ledger);
});

test("R2: complete balanced data gives a diagnostic, never a measured identity", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.001, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.verdict, "consistent_diagnostic");
  assert.equal(result.C.label, "measured");
  assert.deepEqual(result.C.value, tokens(100, 20, 0, 5, 2));
  assert.equal(result.P.value, 0.001);
  assert.equal(result.F.value, 0);
  assert.equal(result.A.value, 0);
  assert.equal(result.residual.value, 0);
  assert.equal(result.residual.label, "unavailable");
  assert.ok(result.reasons.includes("residual_diagnostic_only"));
  assert.ok(result.reasons.includes("subset_of_C_unproven"));
});

test("R3: positive residual is magnitude-only unavailable and never redistributed", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.01, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.verdict, "consistent_diagnostic");
  assert.equal(result.residual.label, "unavailable");
  assert.ok(Math.abs((result.residual.value ?? 0) - 0.009) < 1e-12);
  assert.equal(result.residual.reason, "positive_residual_magnitude_only");
  assert.ok(result.reasons.includes("residual_never_redistributed"));
  assert.equal(result.P.value, 0.001); // measured record untouched
});

test("R4: negative residual raises an alarm without clamping measured values", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.0005, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.verdict, "negative_residual");
  assert.equal(result.residual.label, "unavailable");
  assert.ok((result.residual.value ?? 0) < 0);
  assert.equal(result.residual.reason, "negative_residual_alarm");
  assert.equal(result.P.value, 0.001);
  assert.equal(ledger.reconcile("ses_1").P.value, 0.001);
});

test("R5: bucket-wise negative residual alarms even when cost residual is zero", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestSnapshot("ses_1", tokens(50, 20, 0, 5, 2), 0.001, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.verdict, "negative_residual");
  assert.equal(result.residual.value, 0);
  assert.ok(result.reasons.includes("negative_residual_alarm"));
});

test("R6: failed-attempt and auxiliary buckets add into F and A exactly once", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestEvent(failed(tokens(7, 1, 0, 0, 0), 0.0005));
  ledger.ingestEvent(aux(tokens(500, 10, 0, 0, 0), 0.0005));
  ledger.ingestSnapshot("ses_1", tokens(607, 31, 0, 5, 2), 0.002, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.value, 0.001);
  assert.equal(result.F.value, 0.0005);
  assert.equal(result.A.value, 0.0005);
  assert.equal(result.verdict, "consistent_diagnostic");
  assert.ok(Math.abs(result.residual.value ?? 1) < 1e-12);
});

test("R7: unavailable failed/aux records are non-additive, not zero-filled", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestEvent(failed(undefined, undefined));
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.001, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.F.value, 0);
  assert.equal(result.A.value, 0);
  assert.equal(result.verdict, "consistent_diagnostic");
  assert.ok(result.reasons.includes("failed_attempt_unavailable_non_additive"));
});

test("R8: an unavailable primary addend makes P unavailable and residual indeterminate", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ev("session.step.ended", { assistantMessageID: "msg_1", finish: "stop" }, 2000, durable(2)));
  ledger.ingestSnapshot("ses_1", tokens(0, 0, 0, 0, 0), 0, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.label, "unavailable");
  assert.equal(result.P.value, null);
  assert.equal(result.verdict, "indeterminate");
  assert.equal(result.residual.value, null);
  assert.ok(result.reasons.includes("residual_not_computed_unavailable_addend"));
});

test("R9: latest-wins snapshot; older snapshot is a correction and never changes C", () => {
  const ledger = createLedger();
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.001, 1000);
  ledger.ingestSnapshot("ses_1", tokens(200, 40, 0, 0, 0), 0.002, 2000);
  const late = ledger.ingestSnapshot("ses_1", tokens(999, 999, 0, 0, 0), 0.999, 1500);
  assert.equal(late.length, 1);
  assert.equal(late[0].kind, "correction");
  assert.equal(late[0].status, "late_snapshot_ignored");
  const result = ledger.reconcile("ses_1");
  assert.equal(result.C.value?.input, 200);
  assert.equal(result.P.value, 0);
});

test("R10: invalid session id is invalid_inputs", () => {
  const ledger = createLedger();
  const result = ledger.reconcile("");
  assert.equal(result.verdict, "invalid_inputs");
  assert.equal(result.residual.label, "unavailable");
  assert.equal(result.residual.value, null);
  assert.deepEqual(result.disjointness, { additiveSet: "enforced", subsetOfC: "unproven" });
});

test("R11: reconciliation is read-only and repeated calls are identical", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001));
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.001, 3000);
  const before = ledger.snapshot();
  const first = ledger.reconcile("ses_1");
  const second = ledger.reconcile("ses_1");
  assert.deepEqual(second, first);
  assert.deepEqual(ledger.snapshot(), before);
});

test("F4A-P0-01 reconcile: conflicted primary keeps P unavailable, residual indeterminate, C unchanged", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001, 2, 2000));
  ledger.ingestEvent(ended(tokens(100, 19, 0, 5, 2), 0.002, 2, 2100)); // equal-seq conflict
  ledger.ingestSnapshot("ses_1", tokens(100, 20, 0, 5, 2), 0.001, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.label, "unavailable");
  assert.equal(result.P.value, null);
  assert.equal(result.verdict, "indeterminate");
  assert.equal(result.residual.value, null);
  assert.deepEqual(result.C.value, tokens(100, 20, 0, 5, 2));
  assert.ok(result.reasons.includes("primary_conflict_unresolved"));
  assert.equal(ledger.listMeasuredSteps().length, 0);
  assert.equal(ledger.listConflictedSteps().length, 1);
  assert.deepEqual(ledger.reconcile("ses_1"), result); // no redistribution on reread
});

test("F4A-P0-03 reconcile: superseded usage is the sole additive in P", () => {
  const ledger = createLedger();
  ledger.ingestEvent(ended(tokens(100, 20, 0, 5, 2), 0.001, 2, 2000));
  ledger.ingestEvent(ended(tokens(99, 19, 0, 5, 2), 0.002, 3, 2100));
  ledger.ingestSnapshot("ses_1", tokens(99, 19, 0, 5, 2), 0.002, 3000);
  const result = ledger.reconcile("ses_1");
  assert.equal(result.P.label, "measured");
  assert.equal(result.P.value, 0.002);
  assert.equal(result.verdict, "consistent_diagnostic");
  assert.equal(result.residual.value, 0);
  assert.ok(!result.reasons.includes("primary_conflict_unresolved"));
  assert.equal(ledger.listConflictedSteps().length, 0);
});
