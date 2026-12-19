import { safeScalar } from "../privacy/scalars.ts";
import type {
  DurableRef,
  NormalizedEvent,
  SafeEventData,
  SafeTokens,
} from "./types.ts";

type FieldKind =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "enum"
  | "model"
  | "tokens"
  | "errorType";

interface FieldSpec {
  from: string;
  to: keyof SafeEventData;
  kind: FieldKind;
}

const f = (from: string, to: keyof SafeEventData, kind: FieldKind): FieldSpec => ({ from, to, kind });

const SESSION = f("sessionID", "sessionID", "string");
const ASSISTANT = f("assistantMessageID", "assistantMessageID", "string");
// Internal-only optional field. It is not part of the pinned OpenCode 2.4.1
// event contract; it is admitted only so an authoritative producer can assert
// assistant -> user message ownership without any inference by this project.
const OWNER = f("ownerMessageID", "ownerMessageID", "string");
const CALL = f("id", "callID", "string");
const MODEL = f("model", "model", "model");
const TOKENS = f("tokens", "tokens", "tokens");
const COST = f("cost", "costUSD", "number");
const ERROR_TYPE = f("error", "errorType", "errorType");

const EVENT_SPECS: Readonly<Record<string, readonly FieldSpec[]>> = {
  "session.created": [SESSION, f("parentID", "parentID", "string"), f("agent", "agent", "string"), MODEL],
  "session.forked": [
    SESSION,
    f("parentID", "parentID", "string"),
    f("boundary.type", "boundaryType", "enum"),
    f("boundary.messageID", "boundaryMessageID", "string"),
  ],
  "session.step.started": [SESSION, ASSISTANT, OWNER, f("agent", "agent", "string"), MODEL, f("started", "started", "number")],
  "session.step.ended": [SESSION, ASSISTANT, f("finish", "finish", "enum"), TOKENS, COST],
  "session.step.failed": [SESSION, ASSISTANT, f("finish", "finish", "enum"), TOKENS, COST, ERROR_TYPE],
  "session.tool.input.started": [SESSION, ASSISTANT, CALL, f("name", "toolName", "string")],
  "session.tool.called": [SESSION, ASSISTANT, CALL, f("executed", "executed", "boolean")],
  "session.tool.success": [SESSION, ASSISTANT, CALL, f("executed", "executed", "boolean")],
  "session.tool.failed": [SESSION, ASSISTANT, CALL, f("executed", "executed", "boolean"), ERROR_TYPE],
  "session.inbox.enqueued": [
    SESSION,
    f("inboxID", "inboxID", "string"),
    f("item.type", "itemType", "enum"),
    f("item.delivery", "delivery", "enum"),
  ],
  "session.inbox.delivery.changed": [SESSION, f("inboxID", "inboxID", "string"), f("delivery", "delivery", "enum")],
  "session.inbox.delivered": [SESSION, f("inboxID", "inboxID", "string")],
  "session.inbox.cancelled": [SESSION, f("inboxID", "inboxID", "string")],
  "session.execution.started": [SESSION],
  "session.execution.succeeded": [SESSION],
  "session.execution.failed": [SESSION, ERROR_TYPE],
  "session.execution.interrupted": [SESSION, f("reason", "reason", "enum")],
  "session.retry.scheduled": [SESSION, ASSISTANT, f("attempt", "attempt", "integer"), f("at", "at", "number"), ERROR_TYPE],
  "session.compaction.started": [SESSION, f("reason", "reason", "enum")],
  "session.compaction.ended": [SESSION, f("reason", "reason", "enum"), TOKENS, COST, MODEL],
  "session.compaction.failed": [SESSION, f("reason", "reason", "enum"), TOKENS, COST, ERROR_TYPE],
  "session.usage.updated": [SESSION, TOKENS, COST],
  "session.idle": [SESSION],
};

export function isSupportedEventType(type: unknown): type is string {
  return typeof type === "string" && Object.hasOwn(EVENT_SPECS, type);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MALFORMED = Symbol("malformed path container");

function readPath(value: unknown, path: string): unknown | typeof MALFORMED {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (current === undefined) return undefined;
    if (!isRecord(current)) return MALFORMED;
    current = current[key];
  }
  return current;
}

function safeString(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" ? scalar : undefined;
}

function safeFinite(value: unknown): number | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "number" ? scalar : undefined;
}

function safeInteger(value: unknown): number | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "number" && Number.isInteger(scalar) ? scalar : undefined;
}

function projectTokens(value: unknown): SafeTokens | undefined {
  if (!isRecord(value) || !isRecord(value.cache)) return undefined;
  const input = safeFinite(value.input);
  const output = safeFinite(value.output);
  const reasoning = safeFinite(value.reasoning);
  const read = safeFinite(value.cache.read);
  const write = safeFinite(value.cache.write);
  if (input === undefined || output === undefined || reasoning === undefined || read === undefined || write === undefined) {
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

function projectErrorType(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("malformed error");
  return safeString(value.type);
}

function projectField(spec: FieldSpec, raw: unknown): SafeEventData[keyof SafeEventData] | undefined {
  switch (spec.kind) {
    case "string":
    case "enum":
      return safeString(raw);
    case "number":
      return safeFinite(raw);
    case "integer":
      return safeInteger(raw);
    case "boolean": {
      const scalar = safeScalar(raw);
      return typeof scalar === "boolean" ? scalar : undefined;
    }
    case "model":
      return projectModel(raw);
    case "tokens":
      return projectTokens(raw);
    case "errorType":
      return projectErrorType(raw);
  }
}

function projectDurable(value: unknown): DurableRef | undefined {
  if (!isRecord(value)) return undefined;
  const aggregateID = safeString(value.aggregateID);
  const seq = safeInteger(value.seq);
  const version = safeInteger(value.version);
  if (aggregateID === undefined || seq === undefined || seq < 0 || version === undefined || version < 1) {
    return undefined;
  }
  return { aggregateID, seq, version };
}

/**
 * Structural allowlist projector. Unknown or malformed events return null.
 * Never forwards arbitrary metadata, prompts, arguments, outputs, paths or secrets.
 */
export function projectEvent(event: unknown): NormalizedEvent | null {
  try {
    if (!isRecord(event) || !isSupportedEventType(event.type)) return null;
    const created = safeFinite(event.created);
    if (created === undefined) return null;
    const idScalar = safeScalar(event.id);
    const eventID = typeof idScalar === "string" ? idScalar : null;
    const durable = event.durable === undefined ? undefined : projectDurable(event.durable);
    if (event.durable !== undefined && durable === undefined) return null;
    const rawData = event.data;
    if (!isRecord(rawData)) return null;

    const data: SafeEventData = {};
    for (const spec of EVENT_SPECS[event.type]) {
      const raw = readPath(rawData, spec.from);
      if (raw === MALFORMED) throw new Error(`malformed container ${spec.from}`);
      if (raw === undefined) continue;
      const projected = projectField(spec, raw);
      if (projected === undefined) {
        // A present-but-invalid allowlisted field fails closed; absent optional fields are skipped.
        // errorType may legitimately be absent when an error object has no type code.
        if (spec.kind !== "errorType") throw new Error(`invalid field ${spec.from}`);
        continue;
      }
      (data as Record<string, unknown>)[spec.to] = projected;
    }

    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined;
    return { eventType: event.type, eventID, created, ...(durable ? { durable } : {}), ...(sessionID ? { sessionID } : {}), data };
  } catch {
    return null;
  }
}
