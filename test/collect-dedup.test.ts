import assert from "node:assert/strict";
import test from "node:test";
import { DedupTracker } from "../src/collect/dedup.ts";
import type { NormalizedEvent } from "../src/collect/types.ts";

function durable(seq: number, type = "session.step.ended", data: Record<string, unknown> = { sessionID: "ses_1" }): NormalizedEvent {
  return {
    eventType: type,
    eventID: `evt_${seq}`,
    created: seq * 100,
    durable: { aggregateID: "ses_1", seq, version: 1 },
    sessionID: "ses_1",
    data,
  };
}

function ephemeral(id: string, type = "session.usage.updated"): NormalizedEvent {
  return {
    eventType: type,
    eventID: id,
    created: 100,
    sessionID: "ses_1",
    data: { sessionID: "ses_1" },
  };
}

test("same durable event twice is a duplicate with no stat change", () => {
  const tracker = new DedupTracker();
  const event = durable(1);
  assert.equal(tracker.accept(event), "emit");
  assert.equal(tracker.accept(event), "duplicate");
  assert.deepEqual(tracker.snapshot(), {
    seenDurable: 1, seenEphemeral: 0, duplicateDurable: 1, duplicateEphemeral: 0,
    gaps: 0, outOfOrder: 0, conflicts: 0,
  });
});

test("conflicting durable identity is flagged, not silently accepted", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durable(1, "session.step.ended", { sessionID: "ses_1", costUSD: 1 })), "emit");
  assert.equal(tracker.accept(durable(1, "session.step.ended", { sessionID: "ses_1", costUSD: 2 })), "duplicate");
  assert.equal(tracker.accept(durable(1, "session.step.started", { sessionID: "ses_1", costUSD: 1 })), "duplicate");
  assert.equal(tracker.snapshot().conflicts, 2);
  assert.equal(tracker.snapshot().seenDurable, 1);
});

test("normal higher-sequence progression emits without gaps", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durable(1)), "emit");
  assert.equal(tracker.accept(durable(2)), "emit");
  assert.equal(tracker.accept(durable(3)), "emit");
  assert.equal(tracker.snapshot().gaps, 0);
  assert.equal(tracker.snapshot().outOfOrder, 0);
});

test("higher sequence with skipped positions reports a gap", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durable(1)), "emit");
  assert.equal(tracker.accept(durable(4)), "gap");
  assert.equal(tracker.snapshot().gaps, 2); // missing seq 2 and 3
  assert.equal(tracker.snapshot().outOfOrder, 0);
});

test("lower unseen sequence is out-of-order, replay is duplicate, last seq stays high", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durable(4)), "emit");
  assert.equal(tracker.accept(durable(3)), "out_of_order");
  assert.equal(tracker.accept(durable(3)), "duplicate");
  assert.equal(tracker.accept(durable(5)), "emit");
  assert.equal(tracker.snapshot().outOfOrder, 1);
  assert.equal(tracker.snapshot().gaps, 0);
});

test("ephemeral duplicate uses a valid event ID only", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(ephemeral("evt_e1")), "emit");
  assert.equal(tracker.accept(ephemeral("evt_e1")), "duplicate");
  assert.equal(tracker.accept(ephemeral("evt_e2")), "emit");
  assert.equal(tracker.snapshot().seenEphemeral, 2);
  assert.equal(tracker.snapshot().duplicateEphemeral, 1);
});

test("missing or unsafe ephemeral IDs emit without fabricated identity", () => {
  const tracker = new DedupTracker();
  const missing: NormalizedEvent = { ...ephemeral("evt_x"), eventID: null };
  const unsafe: NormalizedEvent = { ...ephemeral("evt_y"), eventID: "Bearer sk_live_secret" };
  assert.equal(tracker.accept(missing), "emit");
  assert.equal(tracker.accept(missing), "emit");
  assert.equal(tracker.accept(unsafe), "emit");
  assert.equal(tracker.accept(unsafe), "emit");
  assert.equal(tracker.snapshot().seenEphemeral, 0);
  assert.equal(tracker.snapshot().duplicateEphemeral, 0);
});

test("bounded LRU eviction allows old ephemeral events to re-emit without changing counters", () => {
  const tracker = new DedupTracker(2);
  assert.equal(tracker.accept(ephemeral("evt_a")), "emit");
  assert.equal(tracker.accept(ephemeral("evt_b")), "emit");
  assert.equal(tracker.accept(ephemeral("evt_c")), "emit"); // evicts evt_a
  assert.equal(tracker.accept(ephemeral("evt_a")), "emit"); // old event can re-emit
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.seenEphemeral, 4);
  assert.equal(snapshot.duplicateEphemeral, 0);
  assert.equal(snapshot.gaps, 0);
  assert.equal(snapshot.conflicts, 0);
});

test("true LRU refreshes recency before eviction", () => {
  const tracker = new DedupTracker(2);
  assert.equal(tracker.accept(ephemeral("evt_a")), "emit");
  assert.equal(tracker.accept(ephemeral("evt_b")), "emit");
  assert.equal(tracker.accept(ephemeral("evt_a")), "duplicate"); // refresh A
  assert.equal(tracker.accept(ephemeral("evt_c")), "emit"); // evicts B, not A
  assert.equal(tracker.accept(ephemeral("evt_a")), "duplicate"); // A survived
  assert.equal(tracker.accept(ephemeral("evt_b")), "emit"); // B was evicted
  assert.equal(tracker.snapshot().duplicateEphemeral, 2);
});

test("durable sequences are tracked independently per aggregate", () => {
  const tracker = new DedupTracker();
  const event = (aggregateID: string, seq: number): NormalizedEvent => ({
    eventType: "session.step.ended",
    eventID: `evt_${aggregateID}_${seq}`,
    created: seq,
    durable: { aggregateID, seq, version: 1 },
    sessionID: aggregateID,
    data: { sessionID: aggregateID },
  });

  assert.equal(tracker.accept(event("ses_a", 1)), "emit");
  assert.equal(tracker.accept(event("ses_b", 1)), "emit");
  assert.equal(tracker.accept(event("ses_a", 3)), "gap");
  assert.equal(tracker.accept(event("ses_b", 2)), "emit");
  assert.equal(tracker.snapshot().gaps, 1);
  assert.equal(tracker.snapshot().seenDurable, 4);
});

test("a gap position arriving later is out-of-order and is not silently discarded", () => {
  const tracker = new DedupTracker();
  assert.equal(tracker.accept(durable(1)), "emit");
  assert.equal(tracker.accept(durable(4)), "gap");
  assert.equal(tracker.accept(durable(2)), "out_of_order");
  assert.equal(tracker.accept(durable(2)), "duplicate");
  assert.equal(tracker.snapshot().gaps, 2);
  assert.equal(tracker.snapshot().outOfOrder, 1);
});
