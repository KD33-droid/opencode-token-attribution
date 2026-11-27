import assert from "node:assert/strict";
import test from "node:test";
import { createCollector, type Collector } from "../src/collect/index.ts";
import type { NormalizedEvent } from "../src/collect/index.ts";

type Subscribe = (options: { types?: readonly string[]; signal?: AbortSignal }) => AsyncIterable<unknown>;

function rawDurable(seq: number, type: string, data: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `evt_${seq}`,
    created: seq * 100,
    type,
    durable: { aggregateID: "ses_1", seq, version: 1 },
    data: { sessionID: "ses_1", ...data },
  };
}

const validUsage = {
  tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
  cost: 0,
};

function source(values: unknown[], failure?: unknown): Subscribe {
  return async function* ({ signal }) {
    for (const value of values) {
      if (signal?.aborted) return;
      yield value;
    }
    if (failure !== undefined) throw failure;
  };
}

async function collect(collector: Collector): Promise<NormalizedEvent[]> {
  const out: NormalizedEvent[] = [];
  for await (const event of collector.events()) out.push(event);
  return out;
}

test("mixed durable/ephemeral stream preserves order and reports gap/out-of-order", async () => {
  const seq1 = rawDurable(1, "session.step.started", { assistantMessageID: "msg_1", agent: "build" });
  const seq2 = rawDurable(2, "session.step.ended", { assistantMessageID: "msg_1", finish: "stop", ...validUsage });
  const seq4 = rawDurable(4, "session.tool.called", { assistantMessageID: "msg_1", id: "call_1", executed: false });
  const seq3 = rawDurable(3, "session.tool.input.started", { assistantMessageID: "msg_1", id: "call_1", name: "shell" });
  const ephemeral = { id: "evt_e1", created: 900, type: "session.usage.updated", data: { sessionID: "ses_1", ...validUsage } };
  const unknown = { id: "evt_unknown", created: 950, type: "unknown.kind", data: {} };
  const malformed = { id: "evt_bad", created: "not-a-number", type: "session.idle", data: { sessionID: "ses_1" } };

  const collector = createCollector(
    source([seq1, seq2, seq4, seq4, seq3, ephemeral, ephemeral, unknown, malformed]),
  );
  const emitted = await collect(collector);

  assert.deepEqual(emitted.map((event) => event.eventType), [
    "session.step.started",
    "session.step.ended",
    "session.tool.called",
    "collector.gap",
    "session.tool.input.started",
    "collector.out_of_order",
    "session.usage.updated",
  ]);
  assert.equal(emitted.find((event) => event.eventType === "collector.gap")?.data.signal, "gap");
  assert.equal(emitted.find((event) => event.eventType === "collector.out_of_order")?.data.signal, "out_of_order");

  const stats = collector.snapshot();
  assert.equal(stats.emitted, emitted.length);
  assert.equal(stats.seenDurable, 4);
  assert.equal(stats.duplicateDurable, 1);
  assert.equal(stats.gaps, 1); // seq 3 was skipped between seq 2 and seq 4
  assert.equal(stats.outOfOrder, 1);
  assert.equal(stats.seenEphemeral, 1);
  assert.equal(stats.duplicateEphemeral, 1);
  assert.equal(stats.droppedUnknown, 1);
  assert.equal(stats.droppedMalformed, 1);
  assert.equal(stats.errors, 0);
});

test("conflicting durable data emits a derived conflict signal", async () => {
  const first = rawDurable(1, "session.step.ended", { assistantMessageID: "msg_1", finish: "stop", ...validUsage });
  const conflicting = rawDurable(1, "session.step.ended", { assistantMessageID: "msg_1", finish: "error", ...validUsage });
  const collector = createCollector(source([first, conflicting, conflicting]));
  const emitted = await collect(collector);

  assert.deepEqual(emitted.map((event) => event.eventType), ["session.step.ended", "collector.conflict", "collector.conflict"]);
  assert.equal(collector.snapshot().conflicts, 2);
  assert.equal(collector.snapshot().duplicateDurable, 2);
});

test("stream errors are reported once and do not throw into the consumer", async () => {
  const errors: unknown[] = [];
  const collector = createCollector(source([rawDurable(1, "session.idle")], new Error("stream broke")), {
    onError: (error) => errors.push(error),
  });
  const emitted = await collect(collector);

  assert.equal(emitted.length, 1);
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, "stream broke");
  assert.equal(collector.snapshot().errors, 1);
});

test("error callbacks that throw do not break the collector", async () => {
  const collector = createCollector(source([], new Error("boom")), {
    onError: () => { throw new Error("callback failure"); },
  });
  const emitted = await collect(collector);
  assert.equal(emitted.length, 0);
  assert.equal(collector.snapshot().errors, 1);
});

test("stop is idempotent, terminates iteration and leaves snapshot usable", async () => {
  const waiting: Subscribe = async function* ({ signal }) {
    yield rawDurable(1, "session.idle");
    await new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    yield rawDurable(2, "session.idle");
  };

  const collector = createCollector(waiting);
  const iterator = collector.events()[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.done, false);

  collector.stop();
  collector.stop(); // idempotent
  const second = await iterator.next();
  assert.equal(second.done, true);

  const snapshot = collector.snapshot();
  assert.equal(snapshot.emitted, 1);
  assert.equal(snapshot.errors, 0);
});

test("stop before iteration produces an empty stream", async () => {
  const collector = createCollector(source([rawDurable(1, "session.idle")]));
  collector.stop();
  assert.deepEqual(await collect(collector), []);
});

test("events() is single-consumer", () => {
  const collector = createCollector(source([]));
  collector.events();
  assert.throws(() => collector.events(), /single consumer/);
});

test("stop terminates a source that ignores the abort signal", async () => {
  const hanging: Subscribe = () => ({
    [Symbol.asyncIterator]() {
      let yielded = false;
      return {
        next() {
          if (!yielded) {
            yielded = true;
            return Promise.resolve({ value: rawDurable(1, "session.idle"), done: false });
          }
          return new Promise<IteratorResult<unknown>>(() => undefined);
        },
        return() {
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  });

  const collector = createCollector(hanging);
  const iterator = collector.events()[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(first.done, false);

  const pending = iterator.next(); // collector is now waiting on a hanging source
  collector.stop();
  const second = await pending;
  assert.equal(second.done, true);
  assert.equal(collector.snapshot().emitted, 1);
});

test("options.types and signal reach the subscription", async () => {
  let seenTypes: readonly string[] | undefined;
  let seenSignal: AbortSignal | undefined;
  const inspect: Subscribe = ({ types, signal }) => {
    seenTypes = types;
    seenSignal = signal;
    return source([])({ types, signal });
  };
  const collector = createCollector(inspect, { types: ["session.idle"] });
  await collect(collector);
  assert.deepEqual(seenTypes, ["session.idle"]);
  assert.ok(seenSignal instanceof AbortSignal);
});
