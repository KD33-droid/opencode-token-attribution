import { safeScalar } from "../privacy/scalars.ts";

/** The only fields admitted from a `ctx.session.hook("prompt")` payload. */
export interface PromptHookProjection {
  sessionID: string;
  messageID: string;
  delivery: "steer" | "queue";
}

/**
 * Project a prompt-hook payload to the native identity/status triple.
 *
 * Deliberately reads only `sessionID`, `messageID` and `delivery`. Prompt text,
 * metadata and every other payload field are never inspected or forwarded.
 * Malformed input fails closed (null).
 */
export function projectPromptHook(input: unknown): PromptHookProjection | null {
  try {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
    const raw = input as Record<string, unknown>;
    const sessionID = safeScalar(raw.sessionID);
    const messageID = safeScalar(raw.messageID);
    const delivery = safeScalar(raw.delivery);
    if (typeof sessionID !== "string" || typeof messageID !== "string") return null;
    if (delivery !== "steer" && delivery !== "queue") return null;
    return { sessionID, messageID, delivery };
  } catch {
    return null;
  }
}
