/**
 * Strict projector for assistant messages exposed by
 * `ctx.session.context({ sessionID })`.
 *
 * Only the allowlisted identity, usage and metadata fields are inspected. The
 * projector never reads (and therefore never returns) `content`, `text`,
 * `error`, `native`, `files`, `rawFinish`, `metadata`, paths, tool payloads or
 * raw model responses. Present-but-invalid allowlisted fields fail closed;
 * absent optional fields are simply omitted. The projector never throws.
 */
import { safeScalar } from "../privacy/scalars.ts";
import type { AssistantMessageProjection } from "../ledger/types.ts";

export type { AssistantMessageProjection };

interface ProjectedTokens {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
}

interface ProjectedModel {
  providerID: string;
  id: string;
  variant?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeString(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" ? scalar : undefined;
}

function safeFinite(value: unknown): number | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "number" ? scalar : undefined;
}

/** Pinned V2 finish enum (`@opencode/client/.../generated/types.d.ts:3846`). */
const FINISH_VALUES = new Set(["stop", "length", "tool-calls", "content-filter", "error", "unknown"]);

/**
 * Five-bucket token projection. All buckets must be finite numbers; missing
 * or malformed buckets are never zero-filled. Only `input`, `output`,
 * `reasoning` and `cache.read`/`cache.write` are read.
 */
function projectTokens(value: unknown): ProjectedTokens | undefined {
  if (!isRecord(value) || !isRecord(value.cache)) return undefined;
  const input = safeFinite(value.input);
  const output = safeFinite(value.output);
  const reasoning = safeFinite(value.reasoning);
  const read = safeFinite(value.cache.read);
  const write = safeFinite(value.cache.write);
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

/** Model reference projection; `variant` is optional but must be safe when present. */
function projectModel(value: unknown): ProjectedModel | undefined {
  if (!isRecord(value)) return undefined;
  const providerID = safeString(value.providerID);
  const id = safeString(value.id);
  if (providerID === undefined || id === undefined) return undefined;
  if (value.variant !== undefined) {
    const variant = safeString(value.variant);
    if (variant === undefined) return undefined;
    return { providerID, id, variant };
  }
  return { providerID, id };
}

/**
 * Project a runtime assistant message to the minimal, privacy-safe projection.
 * Malformed or non-finalizable shapes fail closed (null).
 *
 * The optional `sessionID` is the call-site identity supplied by
 * `ctx.session.context({ sessionID })` (F4C-03). When supplied it is validated
 * with `safeString` and becomes `projection.sessionID`; a message-carried
 * `sessionID` is still read once and, if present, must agree or the projection
 * fails closed. When omitted, the one-argument legacy behavior is preserved:
 * the message-carried `sessionID` supplies identity. Identity is never inferred
 * from content, index, timestamp or an assistant message ID alone.
 */
export function projectAssistantMessage(input: unknown, sessionID?: string): AssistantMessageProjection | null {
  try {
    if (!isRecord(input)) return null;

    // The runtime exposes `id`; `assistantMessageID` is the normalized alias.
    // Each field is read exactly once so adversarial getters cannot switch
    // identity between reads.
    const rawID = input.id;
    const rawAlias = rawID === undefined ? input.assistantMessageID : undefined;
    const rawIDToUse = rawID === undefined ? rawAlias : rawID;
    const assistantMessageID = safeString(rawIDToUse);
    const rawSession = input.sessionID;
    const messageSessionID = safeString(rawSession);
    if (assistantMessageID === undefined) return null;

    let sessionIDToUse: string;
    if (sessionID !== undefined) {
      const callSiteSessionID = safeString(sessionID);
      if (callSiteSessionID === undefined) return null;
      // A present-but-invalid or differing message sessionID is a conflict,
      // not a reason to silently prefer the call-site identity.
      if (rawSession !== undefined && messageSessionID !== callSiteSessionID) return null;
      sessionIDToUse = callSiteSessionID;
    } else {
      if (messageSessionID === undefined) return null;
      sessionIDToUse = messageSessionID;
    }

    const tokens = projectTokens(input.tokens);
    if (tokens === undefined) return null;
    const costUSD = safeFinite(input.cost);
    if (costUSD === undefined) return null;

    const rawFinish = input.finish;
    if (rawFinish !== undefined && (typeof rawFinish !== "string" || !FINISH_VALUES.has(rawFinish))) {
      return null;
    }

    const rawTime = input.time;
    let completed: number | undefined;
    if (rawTime !== undefined) {
      if (!isRecord(rawTime)) return null;
      if (rawTime.completed !== undefined) {
        completed = safeFinite(rawTime.completed);
        if (completed === undefined) return null;
      }
    }

    const rawModel = input.model;
    const model = rawModel === undefined ? undefined : projectModel(rawModel);
    if (rawModel !== undefined && model === undefined) return null;

    const rawRetry = input.retry;
    let retryAttempt: number | undefined;
    if (rawRetry !== undefined) {
      if (!isRecord(rawRetry)) return null;
      if (rawRetry.attempt !== undefined) {
        const attempt = safeFinite(rawRetry.attempt);
        // Retry attempt is an ordinal; the ledger's strict key-set validator
        // requires a finite integer.
        if (attempt === undefined || !Number.isInteger(attempt)) return null;
        retryAttempt = attempt;
      }
    }

    return {
      assistantMessageID,
      sessionID: sessionIDToUse,
      tokens,
      costUSD,
      ...(rawFinish !== undefined ? { finish: rawFinish } : {}),
      ...(completed !== undefined ? { timeCompleted: completed } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(retryAttempt !== undefined ? { retryAttempt } : {}),
    };
  } catch {
    return null;
  }
}
