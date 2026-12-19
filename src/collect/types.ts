import type { SafeScalar } from "../privacy/scalars.ts";

/** Finite, validated numeric usage at the projection boundary. */
export interface SafeTokens {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
}

/** Explicitly typed, allowlisted event data. Never a copy of event.data. */
export interface SafeEventData {
  sessionID?: string;
  assistantMessageID?: string;
  callID?: string;
  inboxID?: string;
  parentID?: string;
  /**
   * Internal, optional ownership assertion at the projection boundary. Pinned
   * OpenCode 2.4.1 does not emit this field; it exists only for callers that can
   * supply an authoritative assistant-to-user message reference. It is never
   * inferred from proximity, tool names, turn order or session lineage.
   */
  ownerMessageID?: string;
  boundaryMessageID?: string;
  boundaryType?: string;
  agent?: string;
  model?: { providerID: string; id: string; variant?: string };
  toolName?: string;
  finish?: string;
  reason?: string;
  source?: string;
  delivery?: string;
  itemType?: string;
  errorType?: string;
  attempt?: number;
  at?: number;
  started?: number;
  created?: number;
  executed?: boolean;
  codemode?: boolean;
  tokens?: SafeTokens;
  costUSD?: number;
  /** Derived collector signal; never sourced from the raw event. */
  signal?: "gap" | "out_of_order" | "conflict";
}

export type CollectorTerminationState = "streaming" | "natural" | "abort" | "error";

/** One-shot, content-free termination fact. No timestamp or event count. */
export interface CollectorTermination {
  state: CollectorTerminationState;
  /** True when `done` was not observed; never an estimate of unread events. */
  partialConsumption: boolean;
}

export interface DurableRef {
  aggregateID: string;
  seq: number;
  version: number;
}

export interface NormalizedEvent {
  eventType: string;
  eventID: SafeScalar;
  created: number;
  durable?: DurableRef;
  sessionID?: string;
  data: SafeEventData;
}

export interface CollectorStats {
  emitted: number;
  seenDurable: number;
  seenEphemeral: number;
  duplicateDurable: number;
  duplicateEphemeral: number;
  droppedUnknown: number;
  droppedMalformed: number;
  gaps: number;
  outOfOrder: number;
  conflicts: number;
  errors: number;
}

export const EMPTY_STATS: CollectorStats = {
  emitted: 0,
  seenDurable: 0,
  seenEphemeral: 0,
  duplicateDurable: 0,
  duplicateEphemeral: 0,
  droppedUnknown: 0,
  droppedMalformed: 0,
  gaps: 0,
  outOfOrder: 0,
  conflicts: 0,
  errors: 0,
};
