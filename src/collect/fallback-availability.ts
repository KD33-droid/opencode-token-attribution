/**
 * Pure, content-free fallback identity / availability bookkeeping (F4C-03).
 *
 * This module holds no raw message text, error text, paths, timestamps or
 * credentials: only safe-scalar IDs, booleans and bounded arrays. There is no
 * module-level mutable state; each factory instance owns its own sets.
 *
 * CALL-SITE RESPONSIBILITY (important): this helper cannot inspect the ledger.
 * `markAccepted()` MUST be called by the plugin only AFTER
 * `ledger.ingestAssistantMessage()` has accepted a FINALIZED projection
 * (`timeCompleted !== undefined`). Calling it earlier would fabricate
 * availability and burn a dedupe key for a message that can still finalize.
 * No availability claim is derived from message content, index or timestamp.
 */
import { safeScalar } from "../privacy/scalars.ts";

/** Bounds from contract §9. */
export const MAX_SEEN_ASSISTANT = 4096;
export const MAX_SESSIONS = 256;

/** Unsafe components never enter a key; `!` is outside the safe-scalar alphabet. */
const INVALID_COMPONENT = "!invalid";

export interface FallbackIdentity {
  sessionID: string;
  assistantMessageID: string;
}

export interface FallbackAvailabilitySnapshot {
  /** At least one fallback attempt/rejection was observed (boolean, bounded). */
  attempted: boolean;
  availableSessions: string[];
  unavailableSessions: string[];
  /** A session could not be recorded because a 256-entry array was full. */
  truncated: boolean;
}

function safeID(value: unknown): string | undefined {
  const scalar = safeScalar(value);
  return typeof scalar === "string" ? scalar : undefined;
}

function keyComponent(value: unknown): string {
  return safeID(value) ?? INVALID_COMPONENT;
}

/**
 * Collision-safe, bounded dedupe key. Length prefixes make tuples such as
 * `("a:b", "c")` and `("a", "b:c")` distinct. Unsafe components collapse to a
 * fixed marker so no raw content or unbounded string can enter the key.
 */
export function fallbackKey(sessionID: string, assistantMessageID: string): string {
  const a = keyComponent(sessionID);
  const b = keyComponent(assistantMessageID);
  return `${a.length}:${a}|${b.length}:${b}`;
}

/** Deduped, FIFO-capped session array; returns true when an entry was evicted. */
class BoundedSessions {
  private readonly values = new Set<string>();
  private readonly order: string[] = [];

  private readonly cap: number;

  constructor(cap: number) {
    this.cap = cap;
  }

  has(sessionID: string): boolean {
    return this.values.has(sessionID);
  }

  add(sessionID: string): boolean {
    if (this.values.has(sessionID)) return false;
    let evicted = false;
    if (this.order.length >= this.cap) {
      const oldest = this.order.shift();
      if (oldest !== undefined) {
        this.values.delete(oldest);
        evicted = true;
      }
    }
    this.values.add(sessionID);
    this.order.push(sessionID);
    return evicted;
  }

  delete(sessionID: string): void {
    if (!this.values.delete(sessionID)) return;
    const index = this.order.indexOf(sessionID);
    if (index !== -1) this.order.splice(index, 1);
  }

  snapshot(): string[] {
    return [...this.values].sort();
  }
}

/**
 * Bounded availability tracker for assistant fallbacks.
 *
 * - `seenAssistant`: FIFO cap 4096; a key is added only after accepted
 *   ingestion of a finalized message; re-ingest of an evicted key is harmless.
 * - `availableSessions` / `unavailableSessions`: deduped, FIFO cap 256, sorted
 *   on emission; overflow sets `truncated`.
 * - `attempted` is a boolean flag (matching `AssistantFallbackDiagnostics`),
 *   never a growing counter. No raw content is retained.
 */
export class FallbackAvailability {
  private readonly seen = new Set<string>();
  private readonly seenOrder: string[] = [];
  private readonly available = new BoundedSessions(MAX_SESSIONS);
  private readonly unavailable = new BoundedSessions(MAX_SESSIONS);
  private attemptedFlag = false;
  private truncatedFlag = false;

  /** A fallback attempt was made (context inspection or projection attempt). */
  markAttempt(_sessionID: string): void {
    this.attemptedFlag = true;
  }

  /** Projection failed closed: attempt recorded, but no identity is burned. */
  markRejected(_sessionID: string): void {
    this.attemptedFlag = true;
  }

  /**
   * Call ONLY after the ledger accepted a finalized projection. Burns the
   * dedupe key, records rank-2 availability and resolves any earlier miss.
   * Invalid identities are ignored (fail closed, nothing stored).
   */
  markAccepted(sessionID: string, assistantMessageID: string): void {
    const sid = safeID(sessionID);
    const aid = safeID(assistantMessageID);
    if (sid === undefined || aid === undefined) return;
    const key = fallbackKey(sid, aid);
    if (!this.seen.has(key)) {
      if (this.seenOrder.length >= MAX_SEEN_ASSISTANT) {
        const oldest = this.seenOrder.shift();
        if (oldest !== undefined) this.seen.delete(oldest);
      }
      this.seen.add(key);
      this.seenOrder.push(key);
    }
    this.unavailable.delete(sid);
    if (this.available.add(sid)) this.truncatedFlag = true;
  }

  /** Miss for a session with no successful rank-2 ingestion (cleanup path). */
  markUnavailable(sessionID: string): void {
    const sid = safeID(sessionID);
    if (sid === undefined || this.available.has(sid)) return;
    if (this.unavailable.add(sid)) this.truncatedFlag = true;
  }

  /**
   * Ambiguous duplicate identity with differing fingerprints. This is an
   * independent failure signal: unlike the cleanup miss above it must
   * override a prior availability claim so finality cannot silently pick a
   * winner (contract §5.3, finding F-01).
   */
  markAmbiguous(sessionID: string): void {
    const sid = safeID(sessionID);
    if (sid === undefined) return;
    this.available.delete(sid);
    if (this.unavailable.add(sid)) this.truncatedFlag = true;
  }

  /**
   * `context()` threw or returned a non-array. This is an independent failure
   * signal, so it force-marks unavailable (and removes a stale availability
   * claim) even if an earlier inspection succeeded.
   */
  markContextFailure(sessionID: string): void {
    const sid = safeID(sessionID);
    if (sid === undefined) return;
    this.available.delete(sid);
    if (this.unavailable.add(sid)) this.truncatedFlag = true;
  }

  /** Introspection for callers/tests: no key material is exposed. */
  hasSeen(sessionID: string, assistantMessageID: string): boolean {
    const sid = safeID(sessionID);
    const aid = safeID(assistantMessageID);
    if (sid === undefined || aid === undefined) return false;
    return this.seen.has(fallbackKey(sid, aid));
  }

  seenCount(): number {
    return this.seen.size;
  }

  snapshot(): FallbackAvailabilitySnapshot {
    return {
      attempted: this.attemptedFlag,
      availableSessions: this.available.snapshot(),
      unavailableSessions: this.unavailable.snapshot(),
      truncated: this.truncatedFlag,
    };
  }
}

/** Conventional factory alias; identical to `new FallbackAvailability()`. */
export function createFallbackAvailability(): FallbackAvailability {
  return new FallbackAvailability();
}

/**
 * True iff session S has a retained call whose `(sessionID, assistantMessageID)`
 * tuple has no rank-1 step covering it. Coverage requires both components to
 * match, so a step from another session never covers S. Unsafe identities
 * cannot be proven covered and therefore fail closed to `true`.
 *
 * Token-fingerprint ambiguity of duplicate IDs is handled by the ledger/plugin;
 * this pure function never invents a winner.
 */
export function needsFallback(
  sessionID: string,
  calls: readonly FallbackIdentity[],
  rank1Keys: readonly FallbackIdentity[],
): boolean {
  const covered = new Set<string>();
  for (const key of rank1Keys) {
    if (key.sessionID !== sessionID) continue;
    const sid = safeID(key.sessionID);
    const aid = safeID(key.assistantMessageID);
    if (sid === undefined || aid === undefined) continue;
    covered.add(fallbackKey(sid, aid));
  }
  for (const call of calls) {
    if (call.sessionID !== sessionID) continue;
    const sid = safeID(call.sessionID);
    const aid = safeID(call.assistantMessageID);
    if (sid === undefined || aid === undefined) return true;
    if (!covered.has(fallbackKey(sid, aid))) return true;
  }
  return false;
}
