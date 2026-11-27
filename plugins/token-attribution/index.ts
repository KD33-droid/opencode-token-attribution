/**
 * Passive OpenCode V2 observer spike.
 *
 * Records only non-sensitive metadata. No token attribution, no reports,
 * no tool mutation, no extra model requests, no network calls.
 */
import { Plugin } from "@opencode/plugin";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const OBSERVED_TYPES = [
  "session.created",
  "session.execution.started",
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.idle",
] as const;

export type SafeRecord = Record<string, string | number | boolean | null | undefined>;

/**
 * Collection-boundary filter. Only identifier/enum-like scalars are kept;
 * anything that could be prompt text, a tool argument, an output, or a path is dropped.
 */
const SAFE_SCALAR = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}$/;

export function redactValue(value: unknown): string | number | boolean | null | undefined {
  if (typeof value === "string") return SAFE_SCALAR.test(value) ? value : null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  return null;
}

/** Deterministic JSONL marker with an explicit ordering signal. */
export function formatRecord(
  seq: number,
  kind: string,
  fields: SafeRecord,
  at: string,
): string {
  return JSON.stringify({ seq, kind, at, ...fields });
}

export function resolveLogPath(
  options: Record<string, unknown>,
  env: Record<string, string | undefined>,
  cwd: string,
): string {
  const override = env.OPENCODE_TOKEN_ATTRIBUTION_LOG;
  if (typeof override === "string" && override.length > 0) return resolve(cwd, override);
  const configured = options.logPath;
  const relative = typeof configured === "string" && configured.length > 0 ? configured : ".smoke/observer.jsonl";
  return resolve(cwd, relative);
}

export function safeTimestamp(created: unknown): string {
  return typeof created === "number" && Number.isFinite(created) ? new Date(created).toISOString() : new Date().toISOString();
}

export default Plugin.define({
  id: "token-attribution-observer",
  async setup(ctx) {
    const logPath = resolveLogPath(ctx.options as Record<string, unknown>, process.env, process.cwd());
    try {
      mkdirSync(dirname(logPath), { recursive: true });
    } catch {
      // Observation must never prevent plugin load or normal execution.
    }

    let sequence = 0;
    const record = (kind: string, fields: SafeRecord = {}): void => {
      const line = formatRecord(++sequence, kind, fields, new Date().toISOString());
      try {
        appendFileSync(logPath, `${line}\n`, "utf8");
      } catch {
        // Never interfere with normal execution if observation fails.
      }
    };

    record("setup", { plugin: "token-attribution-observer" });

    const controller = new AbortController();
    const registrations: Array<{ dispose: () => Promise<void> }> = [];

    const stream = (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: OBSERVED_TYPES,
          signal: controller.signal,
        })) {
          const common: SafeRecord = {
            event: event.type,
            eventID: redactValue(event.id),
            created: safeTimestamp(event.created),
            sessionID: "sessionID" in event.data ? redactValue(event.data.sessionID) : undefined,
          };

          switch (event.type) {
            case "session.created":
              record("event", common);
              break;
            case "session.execution.started":
            case "session.idle":
              record("event", common);
              break;
            case "session.step.started":
              record("event", {
                ...common,
                assistantMessageID: redactValue(event.data.assistantMessageID),
                agent: redactValue(event.data.agent),
                model: event.data.model
                  ? `${redactValue(event.data.model.providerID)}/${redactValue(event.data.model.id)}`
                  : undefined,
              });
              break;
            case "session.step.ended":
              record("event", {
                ...common,
                assistantMessageID: redactValue(event.data.assistantMessageID),
                finish: redactValue(event.data.finish),
              });
              break;
            case "session.step.failed":
              record("event", {
                ...common,
                assistantMessageID: redactValue(event.data.assistantMessageID),
                failed: true,
              });
              break;
            case "session.tool.input.started":
              record("event", {
                ...common,
                assistantMessageID: redactValue(event.data.assistantMessageID),
                callID: redactValue(event.data.id),
                tool: redactValue(event.data.name),
              });
              break;
            case "session.tool.called":
            case "session.tool.success":
            case "session.tool.failed":
              record("event", {
                ...common,
                assistantMessageID: redactValue(event.data.assistantMessageID),
                callID: redactValue(event.data.id),
                executed: "executed" in event.data ? redactValue(event.data.executed) : undefined,
              });
              break;
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          record("observer.error", { detail: error instanceof Error ? error.name : "unknown" });
        }
      }
    })();

    registrations.push(
      await ctx.tool.hook("execute.before", (event) => {
        record("tool.before", {
          sessionID: redactValue(event.sessionID),
          messageID: redactValue(event.messageID),
          callID: redactValue(event.id),
          tool: redactValue(event.tool),
          agent: redactValue(event.agent),
          codemode: redactValue(event.codemode),
        });
      }),
      await ctx.tool.hook("execute.after", (event) => {
        record("tool.after", {
          sessionID: redactValue(event.sessionID),
          messageID: redactValue(event.messageID),
          callID: redactValue(event.id),
          tool: redactValue(event.tool),
          status: redactValue(event.status),
        });
      }),
    );

    return async () => {
      controller.abort();
      for (const registration of registrations) {
        try {
          await registration.dispose();
        } catch {
          // Cleanup must not throw; observation is best-effort.
        }
      }
      await stream.catch(() => undefined);
      record("cleanup", { observers: registrations.length });
    };
  },
});
