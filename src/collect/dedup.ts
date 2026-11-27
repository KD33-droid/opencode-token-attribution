import { safeScalar } from "../privacy/scalars.ts";
import type { CollectorStats, NormalizedEvent } from "./types.ts";

export type DedupDecision = "emit" | "duplicate" | "gap" | "out_of_order";

type DedupStats = Pick<
  CollectorStats,
  "seenDurable" | "seenEphemeral" | "duplicateDurable" | "duplicateEphemeral" | "gaps" | "outOfOrder" | "conflicts"
>;

interface DurableRecord {
  eventType: string;
  data: string;
}

/**
 * Idempotence layer for the collector.
 *
 * Durable identity is (aggregateID, seq). A lower unseen sequence is
 * out-of-order; a higher sequence with skipped positions is a gap.
 * Ephemeral events dedupe by valid event ID in a bounded LRU.
 */
export class DedupTracker {
  private readonly durable = new Map<string, DurableRecord>();
  private readonly lastSeq = new Map<string, number>();
  /** Insertion-ordered Map used as a true LRU: access refreshes recency. */
  private readonly ephemeral = new Map<string, true>();
  private readonly maxEphemeralEntries: number;
  private readonly stats: DedupStats = {
    seenDurable: 0,
    seenEphemeral: 0,
    duplicateDurable: 0,
    duplicateEphemeral: 0,
    gaps: 0,
    outOfOrder: 0,
    conflicts: 0,
  };

  constructor(maxEphemeralEntries = 10_000) {
    this.maxEphemeralEntries = Number.isInteger(maxEphemeralEntries) && maxEphemeralEntries > 0 ? maxEphemeralEntries : 10_000;
  }

  accept(event: NormalizedEvent): DedupDecision {
    if (event.durable) return this.acceptDurable(event);
    return this.acceptEphemeral(event);
  }

  private acceptDurable(event: NormalizedEvent): DedupDecision {
    const { aggregateID, seq } = event.durable!;
    const key = `${aggregateID}:${seq}`;
    const data = JSON.stringify(event.data);
    const existing = this.durable.get(key);

    if (existing) {
      if (existing.eventType === event.eventType && existing.data === data) {
        this.stats.duplicateDurable += 1;
        return "duplicate";
      }
      // Same durable identity, different content: conflict. Never accept silently.
      this.stats.conflicts += 1;
      this.stats.duplicateDurable += 1;
      return "duplicate";
    }

    this.durable.set(key, { eventType: event.eventType, data });
    this.stats.seenDurable += 1;

    const previous = this.lastSeq.get(aggregateID);
    if (previous !== undefined && seq < previous) {
      this.stats.outOfOrder += 1;
      return "out_of_order";
    }

    let decision: DedupDecision = "emit";
    if (previous !== undefined && seq > previous + 1) {
      const missing = seq - previous - 1;
      this.stats.gaps += missing;
      decision = "gap";
    }
    this.lastSeq.set(aggregateID, previous === undefined ? seq : Math.max(previous, seq));
    return decision;
  }

  private acceptEphemeral(event: NormalizedEvent): DedupDecision {
    const idScalar = safeScalar(event.eventID);
    const id = typeof idScalar === "string" ? idScalar : null;
    if (id === null) return "emit"; // never fabricate an identity key

    if (this.ephemeral.has(id)) {
      // Refresh recency so frequently seen IDs are not evicted before older ones.
      this.ephemeral.delete(id);
      this.ephemeral.set(id, true);
      this.stats.duplicateEphemeral += 1;
      return "duplicate";
    }

    this.ephemeral.set(id, true);
    this.stats.seenEphemeral += 1;
    if (this.ephemeral.size > this.maxEphemeralEntries) {
      const oldest = this.ephemeral.keys().next().value;
      if (oldest !== undefined) this.ephemeral.delete(oldest);
    }
    return "emit";
  }

  snapshot(): DedupStats {
    return { ...this.stats };
  }
}
