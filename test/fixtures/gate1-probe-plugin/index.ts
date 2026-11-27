/**
 * Phase 3D Gate 1 fixture-only probe plugin.
 *
 * Records only safe identifiers, lifecycle enums and numeric metadata from
 * native tool hooks and durable tool/step events. Never records prompts,
 * arguments, results, error bodies, native payloads, paths or secrets.
 */
import { Plugin } from "@opencode/plugin";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { safeScalar } from "../../../src/privacy/scalars.ts";
import { measureWeight } from "./serializer.ts";

const EVENT_TYPES = [
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.execution.started",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.retry.scheduled",
  "session.usage.updated",
  "session.idle",
] as const;

type Marker = Record<string, unknown>;

function safeString(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" ? scalar : undefined;
}

function safeFinite(value: unknown): number | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "number" ? scalar : undefined;
}

function inputKind(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export default Plugin.define({
  id: "phase3d-gate1-probe",
  async setup(ctx) {
    const override = process.env.OPENCODE_GATE1_LOG;
    const logPath = typeof override === "string" && override.length > 0
      ? resolve(process.cwd(), override)
      : resolve(process.cwd(), ".smoke/gate1.jsonl");
    try {
      mkdirSync(dirname(logPath), { recursive: true });
    } catch {
      // best effort
    }

    let seq = 0;
    const record = (marker: Marker): void => {
      seq += 1;
      try {
        appendFileSync(logPath, `${JSON.stringify({ seq, ...marker })}\n`, "utf8");
      } catch {
        // observation must not interfere
      }
    };

    record({ kind: "setup", plugin: "phase3d-gate1-probe" });

    const controller = new AbortController();
    const registrations: Array<{ dispose: () => Promise<void> }> = [];

    registrations.push(
      await ctx.tool.hook("execute.before", (event) => {
        const weight = measureWeight(event.tool, event.input);
        record({
          kind: "hook",
          phase: "before",
          sessionID: safeString(event.sessionID),
          assistantMessageID: safeString(event.messageID),
          callID: safeString(event.id),
          tool: safeString(event.tool),
          agent: safeString(event.agent),
          codemode: event.codemode,
          inputKind: inputKind(event.input),
          nameBytes: weight.nameBytes,
          argBytes: weight.argBytes,
          weight: weight.ok ? weight.bytes : null,
          weightOk: weight.ok,
          weightReason: weight.reason,
        });
      }),
      await ctx.tool.hook("execute.after", (event) => {
        record({
          kind: "hook",
          phase: "after",
          sessionID: safeString(event.sessionID),
          assistantMessageID: safeString(event.messageID),
          callID: safeString(event.id),
          tool: safeString(event.tool),
          agent: safeString(event.agent),
          codemode: event.codemode,
          status: safeString(event.status),
        });
      }),
    );

    const stream = (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: EVENT_TYPES, signal: controller.signal })) {
          const common: Marker = {
            kind: "event",
            event: event.type,
            eventID: safeScalar(event.id),
            created: safeFinite(event.created),
            sessionID: "sessionID" in event.data ? safeString(event.data.sessionID) : undefined,
          };
          const data = event.data as Record<string, unknown>;

          switch (event.type) {
            case "session.step.started":
              record({
                ...common,
                assistantMessageID: safeString(data.assistantMessageID),
                agent: safeString(data.agent),
                model: data.model
                  ? `${safeString((data.model as Record<string, unknown>).providerID)}/${safeString((data.model as Record<string, unknown>).id)}`
                  : undefined,
              });
              break;
            case "session.step.ended": {
              const tokens = data.tokens as Record<string, unknown> | undefined;
              const cache = tokens && typeof tokens.cache === "object" && tokens.cache !== null
                ? tokens.cache as Record<string, unknown>
                : undefined;
              record({
                ...common,
                assistantMessageID: safeString(data.assistantMessageID),
                finish: safeString(data.finish),
                tokensPresent: tokens !== undefined,
                inputTokens: tokens ? safeFinite(tokens.input) : undefined,
                outputTokens: tokens ? safeFinite(tokens.output) : undefined,
                reasoningTokens: tokens ? safeFinite(tokens.reasoning) : undefined,
                cacheReadTokens: cache ? safeFinite(cache.read) : undefined,
                cacheWriteTokens: cache ? safeFinite(cache.write) : undefined,
                costPresent: data.cost !== undefined,
                costUSD: safeFinite(data.cost),
              });
              break;
            }
            case "session.step.failed":
              record({
                ...common,
                assistantMessageID: safeString(data.assistantMessageID),
                tokensPresent: data.tokens !== undefined,
                costPresent: data.cost !== undefined,
                errorType: data.error && typeof data.error === "object"
                  ? safeString((data.error as Record<string, unknown>).type)
                  : undefined,
              });
              break;
            case "session.tool.input.started":
            case "session.tool.called":
            case "session.tool.success":
            case "session.tool.failed":
              record({
                ...common,
                assistantMessageID: safeString(data.assistantMessageID),
                callID: safeString(data.id),
                toolName: safeString(data.name),
                executed: typeof data.executed === "boolean" ? data.executed : undefined,
                errorType: data.error && typeof data.error === "object"
                  ? safeString((data.error as Record<string, unknown>).type)
                  : undefined,
              });
              break;
            case "session.retry.scheduled":
              record({
                ...common,
                assistantMessageID: safeString(data.assistantMessageID),
                attempt: safeFinite(data.attempt),
              });
              break;
            case "session.usage.updated": {
              const tokens = data.tokens as Record<string, unknown> | undefined;
              record({
                ...common,
                tokensPresent: tokens !== undefined,
                inputTokens: tokens ? safeFinite(tokens.input) : undefined,
                outputTokens: tokens ? safeFinite(tokens.output) : undefined,
                costPresent: data.cost !== undefined,
                costUSD: safeFinite(data.cost),
              });
              break;
            }
            case "session.execution.failed":
              record({
                ...common,
                errorType: data.error && typeof data.error === "object"
                  ? safeString((data.error as Record<string, unknown>).type)
                  : undefined,
              });
              break;
            case "session.execution.interrupted":
              record({ ...common, reason: safeString(data.reason) });
              break;
            default:
              record(common);
          }
        }
      } catch (error) {
        record({ kind: "error", detail: error instanceof Error ? error.name : "unknown" });
      }
    })();

    return async () => {
      controller.abort();
      for (const registration of registrations) {
        try {
          await registration.dispose();
        } catch {
          // best effort
        }
      }
      await stream.catch(() => undefined);
      record({ kind: "cleanup", hooks: registrations.length });
    };
  },
});
