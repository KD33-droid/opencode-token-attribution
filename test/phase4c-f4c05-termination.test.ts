import assert from "node:assert/strict";
import test from "node:test";
import { createCollector } from "../src/collect/index.ts";
import type { NormalizedEvent } from "../src/collect/index.ts";

const event = (seq: number): NormalizedEvent => ({
  eventType: "session.step.ended",
  eventID: `e${seq}`,
  created: seq,
  sessionID: "ses_1",
  data: { sessionID: "ses_1", assistantMessageID: `msg_${seq}`, finish: "stop" },
});

test("F4C-05-01 natural completion is distinguishable from cleanup abort", async () => {
  const natural = createCollector(async function* () {
    yield event(1);
  });
  for await (const _ of natural.events()) { /* consume */ }
  assert.deepEqual(natural.termination(), { state: "natural", partialConsumption: false });

  const aborted = createCollector(async function* () {
    yield event(1);
    await new Promise<void>(() => undefined);
  });
  const consumer = (async () => {
    for await (const _ of aborted.events()) { /* consume */ }
  })();
  await Promise.resolve();
  aborted.stop();
  await consumer;
  assert.deepEqual(aborted.termination(), { state: "abort", partialConsumption: true });
});

test("F4C-05-02 stop before iteration is an abort with no invented event count", async () => {
  const collector = createCollector(async function* () {
    yield event(1);
  });
  collector.stop();
  for await (const _ of collector.events()) { /* consume */ }
  assert.deepEqual(collector.termination(), { state: "abort", partialConsumption: true });
  assert.equal(collector.snapshot().emitted, 0);
});

test("F4C-05-03 stream error sets error state once", async () => {
  const collector = createCollector(async function* () {
    yield event(1);
    throw new Error("SENTINEL_ERROR_TEXT");
  });
  for await (const _ of collector.events()) { /* consume */ }
  assert.deepEqual(collector.termination(), { state: "error", partialConsumption: true });
  assert.equal(collector.snapshot().errors, 1);
});

test("F4C-05-04 termination is one-shot and idempotent", () => {
  const collector = createCollector(async function* () {
    yield event(1);
  });
  assert.deepEqual(collector.termination(), { state: "streaming", partialConsumption: true });
  collector.stop();
  collector.stop();
  assert.deepEqual(collector.termination(), { state: "abort", partialConsumption: true });
  const copy = collector.termination();
  copy.state = "natural";
  assert.equal(collector.termination().state, "abort");
});

test("F4C-05-05 abort after natural completion does not overwrite natural", async () => {
  const collector = createCollector(async function* () {
    yield event(1);
  });
  for await (const _ of collector.events()) { /* consume */ }
  collector.stop();
  assert.deepEqual(collector.termination(), { state: "natural", partialConsumption: false });
});
