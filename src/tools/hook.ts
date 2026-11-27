/**
 * Structural projection of `ctx.tool.hook("execute.before"|"execute.after")`.
 *
 * The before projector reads ONLY `sessionID`, `messageID`, `id`, `tool`,
 * `agent`, `codemode` and `info?.options?.namespace`. The after projector
 * additionally reads `status`. `input`, `result`, `error` and every other
 * payload field are never inspected. Each admitted value passes `safeScalar`;
 * unsafe or missing identifiers fail closed (null).
 */
import { safeScalar } from "../privacy/scalars.ts";
import type { ToolHookPayload } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeString(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : undefined;
}

function safeBoolean(value: unknown): boolean | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "boolean" ? scalar : undefined;
}

/** Reads `info.options.namespace` and nothing else from `info`/`options`. */
function projectNamespace(raw: Record<string, unknown>): string | undefined {
  let info: unknown;
  try {
    info = raw.info;
  } catch {
    return undefined;
  }
  if (!isRecord(info)) return undefined;
  let options: unknown;
  try {
    options = info.options;
  } catch {
    return undefined;
  }
  if (!isRecord(options)) return undefined;
  try {
    return safeString(options.namespace);
  } catch {
    return undefined;
  }
}

function project(
  input: unknown,
  phase: "before" | "after",
  ordinal: number,
): ToolHookPayload | null {
  try {
    if (!isRecord(input)) return null;
    if (typeof ordinal !== "number" || !Number.isFinite(ordinal) || !Number.isInteger(ordinal) || ordinal < 0) return null;

    const sessionID = safeString(input.sessionID);
    const assistantMessageID = safeString(input.messageID);
    const callID = safeString(input.id);
    if (sessionID === undefined || assistantMessageID === undefined || callID === undefined) return null;

    // An unsafe tool name is admissible as a NULL identity, not as content.
    const toolScalar = safeScalar(input.tool);
    const toolName = typeof toolScalar === "string" && toolScalar.length > 0 ? toolScalar : null;
    const codemode = safeBoolean(input.codemode);
    if (codemode === undefined) return null;

    const agent = safeString(input.agent);
    const namespaceRaw = projectNamespace(input);

    let status: "completed" | "error" | undefined;
    if (phase === "after") {
      const scalar = safeScalar(input.status);
      if (scalar !== "completed" && scalar !== "error") return null;
      status = scalar;
    }

    return {
      phase,
      sessionID,
      assistantMessageID,
      callID,
      toolName,
      ...(agent !== undefined ? { agent } : {}),
      codemode,
      ...(status !== undefined ? { status } : {}),
      ...(namespaceRaw !== undefined ? { namespaceRaw } : {}),
      ordinal,
    };
  } catch {
    return null;
  }
}

export function projectBeforeHook(input: unknown, ordinal: number): ToolHookPayload | null {
  return project(input, "before", ordinal);
}

export function projectAfterHook(input: unknown, ordinal: number): ToolHookPayload | null {
  return project(input, "after", ordinal);
}
