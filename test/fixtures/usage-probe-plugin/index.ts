/**
 * Phase 3C Gate 1 — fixture-only usage semantics probe.
 *
 * This plugin is never loaded by production config. It subscribes to a small,
 * explicitly allowlisted set of V2 events and inspects finalized assistant
 * messages through the read-only `ctx.session.context({ sessionID })` API.
 *
 * It logs ONLY identifiers, enum-like strings and finite numbers. It never
 * reads or logs prompt text, tool arguments/results, error messages, native
 * payloads, files, metadata, paths or raw model responses. It registers no
 * tool hooks, no permission hooks, no transforms and makes no model calls.
 */
import { Plugin } from "@opencode/plugin";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Six required usage events, plus session.idle as a finalized-message trigger. */
const PROBE_TYPES = [
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.usage.updated",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.idle",
] as const;

/** Trigger points at which assistant-message context is inspected. */
const CONTEXT_TRIGGERS = new Set<string>([
  "session.step.ended",
  "session.step.failed",
  "session.usage.updated",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.idle",
]);

type Row = Record<string, unknown>;

const SAFE_STRING = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Identifier / enum allowlist: strings outside the safe shape are dropped. */
function safeString(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_STRING.test(value) ? value : undefined;
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function safeInteger(value: unknown): number | undefined {
  const value2 = safeNumber(value);
  return value2 !== undefined && Number.isInteger(value2) ? value2 : undefined;
}

/** Read a dotted path without traversing arrays or exposing containers. */
function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (current === undefined || !isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** Five-bucket token projection; missing/invalid buckets are never zero-filled. */
function projectTokens(value: unknown):
  | { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  | undefined {
  if (!isRecord(value) || !isRecord(value.cache)) return undefined;
  const input = safeNumber(value.input);
  const output = safeNumber(value.output);
  const reasoning = safeNumber(value.reasoning);
  const read = safeNumber(value.cache.read);
  const write = safeNumber(value.cache.write);
  if (
    input === undefined ||
    output === undefined ||
    reasoning === undefined ||
    read === undefined ||
    write === undefined
  ) {
    return undefined;
  }
  return { input, output, reasoning, cache: { read, write } };
}

function projectModel(value: unknown): { providerID: string; id: string; variant?: string } | undefined {
  if (!isRecord(value)) return undefined;
  const providerID = safeString(value.providerID);
  const id = safeString(value.id);
  if (providerID === undefined || id === undefined) return undefined;
  const result: { providerID: string; id: string; variant?: string } = { providerID, id };
  if (value.variant !== undefined) {
    const variant = safeString(value.variant);
    if (variant === undefined) return undefined;
    result.variant = variant;
  }
  return result;
}

function projectDurable(value: unknown): { aggregateID: string; seq: number; version: number } | undefined {
  if (!isRecord(value)) return undefined;
  const aggregateID = safeString(value.aggregateID);
  const seq = safeInteger(value.seq);
  const version = safeInteger(value.version);
  if (aggregateID === undefined || seq === undefined || seq < 0 || version === undefined || version < 1) {
    return undefined;
  }
  return { aggregateID, seq, version };
}

export default Plugin.define({
  id: "usage-probe",
  async setup(ctx) {
    const override = process.env.OPENCODE_USAGE_PROBE_LOG;
    const logPath = resolve(
      process.cwd(),
      typeof override === "string" && override.length > 0 ? override : ".smoke/usage-probe.jsonl",
    );
    try {
      mkdirSync(dirname(logPath), { recursive: true });
    } catch {
      // Observation must never prevent plugin load.
    }

    let seq = 0;
    const record = (fields: Row): void => {
      try {
        appendFileSync(logPath, `${JSON.stringify({ seq: ++seq, ...fields })}\n`, "utf8");
      } catch {
        // Best effort only.
      }
    };
    record({ kind: "setup", plugin: "usage-probe" });

    const controller = new AbortController();
    const inspected = new Set<string>();
    const pending = new Set<Promise<void>>();

    /** Inspect only the allowlisted assistant-message fields of a finalized message. */
    const inspect = async (sessionID: string, trigger: string): Promise<void> => {
      let messages: unknown;
      try {
        messages = await ctx.session.context({ sessionID });
      } catch (error) {
        record({ kind: "context.error", trigger, sessionID, detail: error instanceof Error ? error.name : "unknown" });
        return;
      }
      if (!Array.isArray(messages)) return;
      for (const raw of messages) {
        if (!isRecord(raw) || raw.type !== "assistant") continue;
        const id = safeString(raw.id);
        if (id === undefined) continue;
        const dedupeKey = `${trigger}|${sessionID}|${id}`;
        if (inspected.has(dedupeKey)) continue;
        inspected.add(dedupeKey);

        const tokens = projectTokens(raw.tokens);
        const cost = safeNumber(raw.cost);
        const finish = safeString(raw.finish);
        const completed = safeNumber(readPath(raw.time, "completed"));
        const model = projectModel(raw.model);
        const retryAttempt = safeInteger(readPath(raw.retry, "attempt"));

        record({
          kind: "assistant",
          trigger,
          sessionID,
          assistantMessageID: id,
          tokensPresent: raw.tokens !== undefined,
          tokens,
          costPresent: raw.cost !== undefined,
          costUSD: cost,
          finishPresent: raw.finish !== undefined,
          finish,
          completedPresent: readPath(raw.time, "completed") !== undefined,
          completed,
          modelPresent: raw.model !== undefined,
          model,
          retryPresent: raw.retry !== undefined,
          retryAttempt,
          finalized: tokens !== undefined && completed !== undefined,
        });
      }
    };

    const consumer = (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: PROBE_TYPES, signal: controller.signal })) {
          const raw = event as unknown;
          if (!isRecord(raw) || typeof raw.type !== "string") continue;
          const data = raw.data;
          const eventType = raw.type;
          const sessionID = safeString(readPath(data, "sessionID"));
          const row: Row = {
            kind: "event",
            event: eventType,
            created: safeNumber(raw.created),
            sessionID,
            ...(projectDurable(raw.durable) ? { durable: projectDurable(raw.durable) } : {}),
          };

          switch (eventType) {
            case "session.step.started": {
              row.assistantMessageID = safeString(readPath(data, "assistantMessageID"));
              row.model = projectModel(readPath(data, "model"));
              break;
            }
            case "session.step.ended":
            case "session.step.failed": {
              row.assistantMessageID = safeString(readPath(data, "assistantMessageID"));
              const finish = safeString(readPath(data, "finish"));
              if (finish !== undefined) row.finish = finish;
              break;
            }
            case "session.usage.updated":
              break;
            case "session.compaction.ended":
            case "session.compaction.failed": {
              row.model = projectModel(readPath(data, "model"));
              break;
            }
            case "session.idle":
              break;
            default:
              continue;
          }

          // Tokens/cost are logged for every usage-bearing event with explicit
          // presence flags, so zero is distinguishable from absent.
          const rawTokens = readPath(data, "tokens");
          const rawCost = readPath(data, "cost");
          row.tokensPresent = rawTokens !== undefined;
          row.costPresent = rawCost !== undefined;
          const tokens = projectTokens(rawTokens);
          if (tokens !== undefined) row.tokens = tokens;
          const cost = safeNumber(rawCost);
          if (cost !== undefined) row.costUSD = cost;
          record(row);

          if (sessionID !== undefined && CONTEXT_TRIGGERS.has(eventType)) {
            const task: Promise<void> = inspect(sessionID, eventType).catch(() => undefined);
            pending.add(task);
            void task.then(() => pending.delete(task));
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          record({ kind: "probe.error", detail: error instanceof Error ? error.name : "unknown" });
        }
      }
    })();

    return async () => {
      controller.abort();
      await Promise.allSettled([...pending]);
      await consumer.catch(() => undefined);
      record({ kind: "cleanup", inspected: inspected.size });
    };
  },
});
