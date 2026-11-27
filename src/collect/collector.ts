import { projectEvent, isSupportedEventType } from "./allowlist.ts";
import { DedupTracker } from "./dedup.ts";
import { EMPTY_STATS, type CollectorStats, type CollectorTermination, type NormalizedEvent } from "./types.ts";

export interface CollectorOptions {
  types?: readonly string[];
  maxEphemeralEntries?: number;
  onError?: (error: unknown) => void;
}

export interface Collector {
  events(): AsyncIterable<NormalizedEvent>;
  stop(): void;
  snapshot(): CollectorStats;
  /** One-shot, content-free termination classification (Phase 4C). */
  termination(): CollectorTermination;
}

type Subscribe = (options: { types?: readonly string[]; signal?: AbortSignal }) => AsyncIterable<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function derivedSignal(kind: "gap" | "out_of_order" | "conflict", event: NormalizedEvent): NormalizedEvent {
  return {
    eventType: `collector.${kind}`,
    eventID: null,
    created: event.created,
    ...(event.durable ? { durable: { ...event.durable } } : {}),
    ...(event.sessionID ? { sessionID: event.sessionID } : {}),
    data: { signal: kind },
  };
}

export function createCollector(subscribe: Subscribe, options: CollectorOptions = {}): Collector {
  const controller = new AbortController();
  const dedup = new DedupTracker(options.maxEphemeralEntries);
  const stats: CollectorStats = { ...EMPTY_STATS };
  let stopped = false;
  let consumed = false;
  let termination: CollectorTermination = { state: "streaming", partialConsumption: true };

  /** One-shot, first observed terminal fact wins; no timestamps or counts. */
  const setTermination = (state: CollectorTermination["state"]): void => {
    if (termination.state !== "streaming") return;
    termination = { state, partialConsumption: state !== "natural" };
  };

  const reportError = (error: unknown): void => {
    stats.errors += 1;
    if (termination.state === "streaming") setTermination("error");
    if (options.onError) {
      try {
        options.onError(error);
      } catch {
        // error callbacks must never break the collector
      }
    }
  };

  async function* iterate(): AsyncGenerator<NormalizedEvent, void, void> {
    if (stopped) {
      setTermination("abort");
      return;
    }
    let iterator: AsyncIterator<unknown> | undefined;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<{ kind: "abort" }>((resolve) => {
      onAbort = () => resolve({ kind: "abort" });
      controller.signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
      const iterable = subscribe({
        ...(options.types ? { types: options.types } : {}),
        signal: controller.signal,
      });
      iterator = iterable[Symbol.asyncIterator]();

      while (!stopped && !controller.signal.aborted) {
        const nextPromise = iterator.next();
        nextPromise.catch(() => undefined); // avoid unhandled rejection if abort wins the race
        const raced = await Promise.race([
          nextPromise.then((value) => ({ kind: "next" as const, value })),
          aborted,
        ]);
        if (raced.kind === "abort") {
          setTermination("abort");
          break;
        }
        if (raced.value.done) {
          setTermination("natural");
          break;
        }

        const raw = raced.value.value;
        if (!isRecord(raw) || !isSupportedEventType(raw.type)) {
          if (isRecord(raw) && typeof raw.type === "string") stats.droppedUnknown += 1;
          else stats.droppedMalformed += 1;
          continue;
        }

        const event = projectEvent(raw);
        if (!event) {
          stats.droppedMalformed += 1;
          continue;
        }

        const before = dedup.snapshot();
        const decision = dedup.accept(event);
        const after = dedup.snapshot();

        if (after.conflicts > before.conflicts) {
          stats.emitted += 1;
          yield derivedSignal("conflict", event);
        }
        if (decision === "duplicate") continue;

        stats.emitted += 1;
        yield event;

        if (decision === "gap") {
          stats.emitted += 1;
          yield derivedSignal("gap", event);
        } else if (decision === "out_of_order") {
          stats.emitted += 1;
          yield derivedSignal("out_of_order", event);
        }
      }
    } catch (error) {
      reportError(error);
    } finally {
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      if (iterator) {
        const closing = iterator.return?.();
        if (closing && controller.signal.aborted) {
          // A source that ignores the signal may never settle its pending next();
          // do not let cleanup hang the consumer.
          closing.catch(() => undefined);
        } else if (closing) {
          try {
            await closing;
          } catch {
            // shutdown is best-effort
          }
        }
      }
    }
  }

  return {
    events(): AsyncIterable<NormalizedEvent> {
      if (consumed) throw new Error("collector.events() supports a single consumer in v1");
      consumed = true;
      return iterate();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      setTermination("abort");
      controller.abort();
    },
    snapshot(): CollectorStats {
      return { ...stats, ...dedup.snapshot() };
    },
    termination(): CollectorTermination {
      return { ...termination };
    },
  };
}
