/**
 * Pure, in-memory Phase 3C usage ledger.
 *
 * Invariants enforced here:
 *  - exactly one authoritative record per (sessionID, assistantMessageID);
 *  - finality rank step.ended (1) > finalized assistant message (2) > step.failed (3);
 *  - cumulative snapshots and auxiliary usage live in separate namespaces;
 *  - no estimates, no pricing, no tokenizer, no synthesis of missing usage;
 *  - reconciliation is a read-only diagnostic alarm, never an accounting identity.
 */
import type { DurableRef, NormalizedEvent } from "../collect/types.ts";
import type { CorrelationRecord } from "../correlation/types.ts";
import type {
  AssistantMessageProjection,
  ConflictedStepView,
  Ledger,
  LedgerOptions,
  MeasuredStepView,
  LedgerRecord,
  LedgerSnapshot,
  ModelRef,
  ReconciliationResult,
  SourceRef,
  StepBindingRef,
  Tokens,
  UnavailableStepView,
  UsageValue,
} from "./types.ts";
import {
  assistantSource,
  attemptKey,
  auxKey,
  copyTokens,
  createState,
  derivedSource,
  eventSource,
  finite,
  fullStepKey,
  isTokens,
  makeBindingRef,
  MAX_CONFLICT_ARTIFACTS,
  MAX_UNAVAILABLE_STEPS_PER_SESSION,
  MAX_UNAVAILABLE_STEPS_TOTAL,
  measured,
  nextBindingVersion,
  pushConflictArtifact,
  resolveOptions,
  snapshotSource,
  stepKeyOf,
  text,
  unavailable,
  usageFingerprint,
  type LedgerConfig,
  type LedgerState,
  type StoredAttempt,
  type StoredAux,
  type StoredSession,
  type StoredSnapshot,
  type StoredStep,
} from "./state.ts";

const FORBIDDEN_MESSAGE_KEYS = [
  "text", "content", "error", "native", "files", "rawFinish", "metadata",
  "prompt", "arguments", "result", "uri", "path", "command", "output",
] as const;

interface BucketSum {
  input: number;
  output: number;
  reasoning: number;
  read: number;
  write: number;
  cost: number;
}

function emptySum(): BucketSum {
  return { input: 0, output: 0, reasoning: 0, read: 0, write: 0, cost: 0 };
}

function addToSum(sum: BucketSum, tokens: Tokens, cost: number): void {
  sum.input += tokens.input;
  sum.output += tokens.output;
  sum.reasoning += tokens.reasoning;
  sum.read += tokens.cache.read;
  sum.write += tokens.cache.write;
  sum.cost += cost;
}

function modelRef(value: unknown): ModelRef | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  const providerID = text(obj.providerID);
  const id = text(obj.id);
  if (providerID === undefined || id === undefined) return undefined;
  const variant = text(obj.variant);
  return variant === undefined ? { providerID, id } : { providerID, id, variant };
}

function finiteInteger(value: unknown): number | undefined {
  const n = finite(value);
  return n === undefined || !Number.isInteger(n) ? undefined : n;
}

/**
 * Durable seq is authority only within one aggregate and only when both sides
 * carry a durable reference. Never compare seq across aggregates.
 */
function seqAuthority(
  incoming: DurableRef | undefined,
  stored: DurableRef | undefined,
): "higher" | "lower" | "equal" | "incomparable" {
  if (incoming === undefined || stored === undefined) return "incomparable";
  if (!Number.isFinite(incoming.seq) || !Number.isFinite(stored.seq)) return "incomparable";
  if (incoming.aggregateID !== stored.aggregateID) return "incomparable";
  if (incoming.seq > stored.seq) return "higher";
  if (incoming.seq < stored.seq) return "lower";
  return "equal";
}

/** Strict key-set projection for assistant messages. Extra fields fail closed. */
function validMessage(value: unknown): value is AssistantMessageProjection {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (FORBIDDEN_MESSAGE_KEYS.some((key) => Object.hasOwn(obj, key))) return false;
  if (text(obj.sessionID) === undefined || text(obj.assistantMessageID) === undefined) return false;
  if (!isTokens(obj.tokens)) return false;
  if (finite(obj.costUSD) === undefined) return false;
  if (obj.finish !== undefined && text(obj.finish) === undefined) return false;
  if (obj.timeCompleted !== undefined && finite(obj.timeCompleted) === undefined) return false;
  if (obj.model !== undefined && modelRef(obj.model) === undefined) return false;
  if (obj.retryAttempt !== undefined && finiteInteger(obj.retryAttempt) === undefined) return false;
  return true;
}

export function createLedger(options: LedgerOptions = {}): Ledger {
  const config: LedgerConfig = resolveOptions(options);
  const state: LedgerState = createState(config);

  function touch(session: StoredSession, created: number | undefined): void {
    state.globalTouch += 1;
    session.lastTouch = state.globalTouch;
    const value = finite(created);
    if (value !== undefined && value > session.lastCreated) session.lastCreated = value;
  }

  function record(
    out: LedgerRecord[],
    sessionID: string,
    kind: LedgerRecord["kind"],
    status: string,
    at: number,
    extras: Partial<LedgerRecord> = {},
  ): void {
    out.push({ kind, sessionID, status, at, ...extras });
  }

  function ensureSession(sessionID: string, created: number | undefined, out: LedgerRecord[]): StoredSession {
    const existing = state.sessions.get(sessionID);
    if (existing) {
      touch(existing, created);
      return existing;
    }
    while (state.sessions.size >= config.maxSessions) {
      let victim: StoredSession | undefined;
      for (const candidate of state.sessions.values()) {
        if (victim === undefined || candidate.lastTouch < victim.lastTouch) victim = candidate;
      }
      if (victim === undefined) break;
      for (const key of [...victim.stepOrder]) {
        const step = victim.steps.get(key);
        if (!step) continue;
        record(out, victim.sessionID, "expiry", "unavailable", victim.lastCreated, {
          stepKey: step.stepKey,
          assistantMessageID: step.assistantMessageID,
          label: "unavailable",
          reason: "session_cap_eviction",
        });
      }
      state.sessions.delete(victim.sessionID);
      state.expired += 1;
      state.capacityExpired += 1;
    }
    const session: StoredSession = {
      sessionID,
      steps: new Map(),
      stepOrder: [],
      attempts: new Map(),
      attemptOrder: [],
      aux: new Map(),
      auxOrder: [],
      bindings: new Map(),
      bindingOrder: [],
      bindingVersions: new Map(),
      lastCreated: 0,
      lastTouch: 0,
    };
    state.sessions.set(sessionID, session);
    touch(session, created);
    return session;
  }

  function checkAge(session: StoredSession, out: LedgerRecord[]): void {
    const reference = session.lastCreated;
    if (reference <= 0) return;
    for (const key of [...session.stepOrder]) {
      const step = session.steps.get(key);
      if (!step || step.rank !== 0) continue;
      if (reference - step.at > config.maxAgeMs) {
        record(out, session.sessionID, "expiry", "unavailable", reference, {
          stepKey: step.stepKey,
          assistantMessageID: step.assistantMessageID,
          label: "unavailable",
          reason: "age_cap",
        });
        session.steps.delete(key);
        state.expired += 1;
      }
    }
    session.stepOrder = session.stepOrder.filter((key) => state.sessions.has(session.sessionID) && session.steps.has(key));
    for (const key of [...session.auxOrder]) {
      const aux = session.aux.get(key);
      if (!aux) continue;
      if (reference - aux.at > config.maxAgeMs) {
        record(out, session.sessionID, "expiry", "unavailable", reference, {
          label: "unavailable",
          basis: aux.source,
          reason: "age_cap",
        });
        session.aux.delete(key);
        state.expired += 1;
      }
    }
    session.auxOrder = session.auxOrder.filter((key) => session.aux.has(key));
  }

  function putStep(session: StoredSession, step: StoredStep, out: LedgerRecord[]): void {
    if (session.steps.has(step.key)) {
      session.steps.set(step.key, step);
      return;
    }
    while (session.steps.size >= config.maxStepRecordsPerSession) {
      const oldestKey = session.stepOrder[0];
      if (oldestKey === undefined) break;
      const oldest = session.steps.get(oldestKey);
      session.stepOrder.shift();
      session.steps.delete(oldestKey);
      if (oldest) {
        record(out, session.sessionID, "expiry", "unavailable", session.lastCreated, {
          stepKey: oldest.stepKey,
          assistantMessageID: oldest.assistantMessageID,
          label: "unavailable",
          reason: "step_cap_eviction",
        });
      }
      state.expired += 1;
      state.capacityExpired += 1;
    }
    session.steps.set(step.key, step);
    session.stepOrder.push(step.key);
  }

  function putAttempt(session: StoredSession, attempt: StoredAttempt, out: LedgerRecord[]): void {
    if (session.attempts.has(attempt.key)) return;
    while (session.attempts.size >= config.maxStepRecordsPerSession) {
      const oldestKey = session.attemptOrder[0];
      if (oldestKey === undefined) break;
      const oldest = session.attempts.get(oldestKey);
      session.attemptOrder.shift();
      session.attempts.delete(oldestKey);
      if (oldest) {
        record(out, session.sessionID, "expiry", "unavailable", session.lastCreated, {
          stepKey: oldest.stepKey,
          assistantMessageID: oldest.assistantMessageID,
          label: "unavailable",
          reason: "attempt_cap_eviction",
        });
      }
      state.expired += 1;
      state.capacityExpired += 1;
    }
    session.attempts.set(attempt.key, attempt);
    session.attemptOrder.push(attempt.key);
  }

  function putAux(session: StoredSession, aux: StoredAux, out: LedgerRecord[]): void {
    if (session.aux.has(aux.key)) return;
    while (session.aux.size >= config.maxAuxPerSession) {
      const oldestKey = session.auxOrder[0];
      if (oldestKey === undefined) break;
      const oldest = session.aux.get(oldestKey);
      session.auxOrder.shift();
      session.aux.delete(oldestKey);
      if (oldest) {
        record(out, session.sessionID, "expiry", "unavailable", session.lastCreated, {
          label: "unavailable",
          basis: oldest.source,
          reason: "aux_cap_eviction",
        });
      }
      state.expired += 1;
      state.capacityExpired += 1;
    }
    session.aux.set(aux.key, aux);
    session.auxOrder.push(aux.key);
  }

  function getOrCreateStep(
    session: StoredSession,
    assistantMessageID: string,
    created: number,
    source: SourceRef,
    out: LedgerRecord[],
  ): StoredStep {
    const key = fullStepKey(session.sessionID, assistantMessageID);
    const existing = session.steps.get(key);
    if (existing) return existing;
    const step: StoredStep = {
      key,
      stepKey: stepKeyOf(session.sessionID, assistantMessageID),
      sessionID: session.sessionID,
      assistantMessageID,
      rank: 0,
      classification: "primary",
      tokens: unavailable<Tokens>(source, "no_terminal_usage"),
      costUSD: unavailable<number>(source, "no_terminal_usage"),
      status: "unavailable",
      conflicts: [],
      conflictArtifacts: [],
      at: created,
      order: state.globalOrder++,
    };
    putStep(session, step, out);
    return step;
  }

  function bindingFor(session: StoredSession, assistantMessageID: string): StepBindingRef | undefined {
    return session.bindings.get(stepKeyOf(session.sessionID, assistantMessageID));
  }

  function bindingExtras(binding: StepBindingRef | undefined): Partial<LedgerRecord> {
    if (!binding) return {};
    return {
      promptKey: binding.promptKey,
      confidence: binding.confidence,
      basis: binding.basis,
    };
  }

  function labelOfStep(step: StoredStep): "measured" | "unavailable" {
    // A quarantined step is unavailable even if a stale measured value was
    // left in place by an older code path: no conflicted value is ever emitted.
    if (step.conflicts.length > 0 || step.conflictArtifacts.length > 0) return "unavailable";
    return step.tokens.label === "measured" && step.costUSD.label === "measured"
      ? "measured"
      : "unavailable";
  }

  function emitStep(out: LedgerRecord[], session: StoredSession, step: StoredStep, at: number): void {
    const label = labelOfStep(step);
    const extras: Partial<LedgerRecord> = {
      stepKey: step.stepKey,
      assistantMessageID: step.assistantMessageID,
      ...bindingExtras(step.binding),
      label,
      // Unavailable steps carry no token or cost fields at all.
      ...(label !== "measured" ? {} : {
        ...(step.tokens.value === null ? {} : { tokens: copyTokens(step.tokens.value) }),
        ...(step.costUSD.value === null ? {} : { costUSD: step.costUSD.value }),
      }),
    };
    if (label !== "measured") {
      extras.reason = step.tokens.reason ?? step.costUSD.reason ?? "conflicted_usage_unresolved";
    }
    record(out, session.sessionID, "step", step.binding ? step.binding.status : step.status, at, extras);
  }

  /** Quarantine a step on unresolved authority, keeping content-free candidates. */
  function quarantineStep(
    step: StoredStep,
    session: StoredSession,
    source: SourceRef,
    durable: DurableRef | undefined,
    incomingFingerprint: string,
    authority: "equal_seq" | "unknown_seq" | "cross_aggregate",
    out: LedgerRecord[],
    at: number,
  ): void {
    const storedFingerprint = usageFingerprint(step.tokens, step.costUSD);
    pushConflictArtifact(step, {
      source: step.tokens.source,
      ...(step.durable ? { durable: step.durable } : {}),
      fingerprint: storedFingerprint,
      at: step.at,
      authority,
    });
    pushConflictArtifact(step, {
      source,
      ...(durable ? { durable } : {}),
      fingerprint: incomingFingerprint,
      at,
      authority,
    });
    step.conflicts.push(source);
    step.tokens = unavailable<Tokens>(derivedSource(), "conflicted_usage_unresolved");
    step.costUSD = unavailable<number>(derivedSource(), "conflicted_usage_unresolved");
    step.status = "conflicted";
    state.conflicts += 1;
    record(out, session.sessionID, "correction", "conflict", at, {
      stepKey: step.stepKey,
      assistantMessageID: step.assistantMessageID,
      ...bindingExtras(step.binding),
      reason: authority === "equal_seq" ? "first_authoritative_retained" : "incomparable_authority",
      basis: authority,
    });
    emitStep(out, session, step, at);
  }

  function emitAttempt(out: LedgerRecord[], session: StoredSession, attempt: StoredAttempt, at: number): void {
    const binding = bindingFor(session, attempt.assistantMessageID);
    const label = attempt.tokens.label === "measured" && attempt.costUSD.label === "measured"
      ? "measured"
      : "unavailable";
    const extras: Partial<LedgerRecord> = {
      stepKey: attempt.stepKey,
      assistantMessageID: attempt.assistantMessageID,
      ...bindingExtras(binding),
      label,
      ...(attempt.tokens.value === null ? {} : { tokens: copyTokens(attempt.tokens.value) }),
      ...(attempt.costUSD.value === null ? {} : { costUSD: attempt.costUSD.value }),
    };
    if (attempt.status === "superseded") extras.reason = "superseded_by_authoritative_step";
    else if (attempt.status === "unavailable") extras.reason = attempt.tokens.reason;
    record(out, session.sessionID, "failed_attempt", binding ? binding.status : attempt.status, at, extras);
  }

  function supersedeAttempts(session: StoredSession, assistantMessageID: string, byKey: string): void {
    for (const key of session.attemptOrder) {
      const attempt = session.attempts.get(key);
      if (!attempt || attempt.assistantMessageID !== assistantMessageID || attempt.supersededBy !== undefined) continue;
      attempt.supersededBy = byKey;
      attempt.status = "superseded";
    }
  }

  function setSnapshot(
    session: StoredSession,
    tokens: Tokens,
    costUSD: number,
    at: number,
    out: LedgerRecord[],
    basis: string,
  ): LedgerRecord[] {
    const source = snapshotSource();
    const existing = session.snapshot;
    if (existing && existing.at > at) {
      record(out, session.sessionID, "correction", "late_snapshot_ignored", at, {
        label: "unavailable",
        basis,
        reason: "latest_wins",
      });
      return out;
    }
    if (existing && existing.at === at
      && usageFingerprint(existing.tokens, existing.costUSD) === usageFingerprint(measured(copyTokens(tokens), source), measured(costUSD, source))) {
      return out; // exact duplicate snapshot: no record
    }
    const snapshot: StoredSnapshot = {
      key: `snap:${session.sessionID}`,
      sessionID: session.sessionID,
      tokens: measured(copyTokens(tokens), source),
      costUSD: measured(costUSD, source),
      at,
    };
    session.snapshot = snapshot;
    record(out, session.sessionID, "snapshot", "snapshot", at, {
      label: "measured",
      tokens: copyTokens(tokens),
      costUSD,
      basis,
      reason: "non_additive_snapshot",
    });
    return out;
  }

  function handleStepStarted(event: NormalizedEvent, session: StoredSession, out: LedgerRecord[]): void {
    const data = event.data ?? {};
    const assistantMessageID = text(data.assistantMessageID);
    if (assistantMessageID === undefined) {
      record(out, session.sessionID, "error", "malformed", event.created, {
        basis: "session.step.started",
        reason: "missing_assistantMessageID",
      });
      return;
    }
    const step = getOrCreateStep(session, assistantMessageID, event.created, eventSource(event.eventType), out);
    const model = modelRef(data.model);
    if (model !== undefined && step.model === undefined) step.model = model;
    const agent = text(data.agent);
    if (agent !== undefined && step.agent === undefined) step.agent = agent;
  }

  function handleStepEnded(event: NormalizedEvent, session: StoredSession, out: LedgerRecord[]): void {
    const data = event.data ?? {};
    const assistantMessageID = text(data.assistantMessageID);
    if (assistantMessageID === undefined) {
      record(out, session.sessionID, "error", "malformed", event.created, {
        basis: "session.step.ended",
        reason: "missing_assistantMessageID",
      });
      return;
    }
    const source = eventSource(event.eventType);
    const tokensOk = isTokens(data.tokens);
    const cost = finite(data.costUSD);
    const finish = text(data.finish) ?? "unknown";
    const tokenReason = tokensOk ? undefined : "malformed_or_missing_tokens";
    const costReason = cost === undefined ? "malformed_or_missing_cost" : undefined;
    // Normalize malformed usage to the exact unavailable form produced by
    // usageFingerprint() so identical malformed replays are C1 no-ops, not C4
    // conflicts. Magnitudes never appear in an unavailable fingerprint.
    const fingerprint = tokensOk && cost !== undefined
      ? usageFingerprint(measured(data.tokens as Tokens, source), measured(cost, source))
      : `unavailable:${tokenReason ?? ""}:${costReason ?? ""}`;
    const key = fullStepKey(session.sessionID, assistantMessageID);
    const existing = session.steps.get(key);

    if (existing !== undefined && existing.rank === 1) {
      const existingFingerprint = usageFingerprint(existing.tokens, existing.costUSD);
      const wellFormed = tokensOk && cost !== undefined;
      const authority = seqAuthority(event.durable, existing.durable);

      // C1: identical fingerprint — no state change and no correction. Only a
      // higher seq within the same aggregate advances the stored durable.
      // Malformed replays with the same normalized fingerprint AND the same
      // reason codes are no-ops too; they never inflate the conflict count.
      const sameMalformedReasons = !wellFormed
        && existing.tokens.reason === tokenReason
        && existing.costUSD.reason === costReason;
      const sameUnavailableReplay = !wellFormed
        && existing.unavailableFingerprint !== undefined
        && existing.unavailableFingerprint === fingerprint;
      const identicalReplay = wellFormed
        ? existingFingerprint === fingerprint
        : (sameMalformedReasons || sameUnavailableReplay);
      if (identicalReplay) {
        if (authority === "higher") existing.durable = event.durable;
        return;
      }

      // C2: higher seq in the same aggregate supersedes tokens/cost. A prior
      // conflict is resolved and the step is re-admitted as measured.
      if (authority === "higher" && wellFormed) {
        const wasConflicted = existing.conflicts.length > 0 || existing.conflictArtifacts.length > 0;
        existing.tokens = measured(copyTokens(data.tokens as Tokens), source);
        existing.costUSD = measured(cost as number, source);
        existing.status = "finalized";
        existing.durable = event.durable;
        existing.finish = finish;
        existing.conflictArtifacts = [];
        existing.conflicts = [];
        existing.unavailableFingerprint = undefined;
        state.corrections += 1;
        record(out, session.sessionID, "correction", "higher_seq_supersede", event.created, {
          stepKey: existing.stepKey,
          assistantMessageID,
          ...bindingExtras(existing.binding),
          reason: wasConflicted ? "conflict_resolved_by_higher_seq" : "durable_seq_authority",
          basis: "higher_seq",
        });
        emitStep(out, session, existing, event.created);
        return;
      }

      // C3: lower seq in the same aggregate is stale. Retaining the highest-seq
      // value makes the outcome independent of arrival order.
      if (authority === "lower") {
        state.corrections += 1;
        record(out, session.sessionID, "correction", "lower_seq_stale_ignored", event.created, {
          stepKey: existing.stepKey,
          assistantMessageID,
          ...bindingExtras(existing.binding),
          reason: "durable_seq_authority",
          basis: "lower_seq",
        });
        return;
      }

      // C6: higher seq in the same aggregate but malformed usage. Supersede to
      // unavailable rather than keeping the stale measured value as final.
      if (authority === "higher") {
        existing.tokens = unavailable<Tokens>(source, "higher_seq_usage_absent");
        existing.costUSD = unavailable<number>(source, "higher_seq_usage_absent");
        existing.status = "unavailable";
        existing.durable = event.durable;
        existing.finish = finish;
        existing.conflictArtifacts = [];
        existing.conflicts = [];
        existing.unavailableFingerprint = fingerprint;
        state.corrections += 1;
        record(out, session.sessionID, "correction", "higher_seq_supersede", event.created, {
          stepKey: existing.stepKey,
          assistantMessageID,
          ...bindingExtras(existing.binding),
          reason: "higher_seq_usage_absent",
          basis: "higher_seq",
        });
        emitStep(out, session, existing, event.created);
        return;
      }

      // C4/C5: equal seq within the aggregate, or incomparable authority.
      // Seq is never compared across aggregates or without both durables.
      const basis = authority === "equal"
        ? "equal_seq"
        : event.durable !== undefined && existing.durable !== undefined
          ? "cross_aggregate"
          : "unknown_seq";
      quarantineStep(existing, session, source, event.durable, fingerprint, basis, out, event.created);
      return;
    }

    if (existing !== undefined && existing.rank === 2) {
      state.corrections += 1;
      record(out, session.sessionID, "correction", "late_authoritative_supersedes_fallback", event.created, {
        stepKey: existing.stepKey,
        assistantMessageID,
        reason: "rank_1_over_rank_2",
      });
    }

    const tokensUsage = tokensOk
      ? measured(copyTokens(data.tokens as Tokens), source)
      : unavailable<Tokens>(source, "malformed_or_missing_tokens");
    const costUsage = cost === undefined
      ? unavailable<number>(source, "malformed_or_missing_cost")
      : measured(cost, source);
    const status = tokensOk && cost !== undefined ? "finalized" : "unavailable";
    const step: StoredStep = {
      key,
      stepKey: stepKeyOf(session.sessionID, assistantMessageID),
      sessionID: session.sessionID,
      assistantMessageID,
      rank: 1,
      classification: "primary",
      tokens: tokensUsage,
      costUSD: costUsage,
      status,
      binding: existing?.binding ?? bindingFor(session, assistantMessageID),
      agent: existing?.agent,
      model: modelRef(data.model) ?? existing?.model,
      finish,
      retryAttempt: existing?.retryAttempt,
      durable: event.durable ?? existing?.durable,
      conflicts: existing?.conflicts ?? [],
      conflictArtifacts: existing?.conflictArtifacts ?? [],
      unavailableFingerprint: tokensOk && cost !== undefined ? undefined : fingerprint,
      at: event.created,
      order: existing?.order ?? state.globalOrder++,
    };
    putStep(session, step, out);
    emitStep(out, session, step, event.created);
    supersedeAttempts(session, assistantMessageID, step.key);
  }

  function handleStepFailed(event: NormalizedEvent, session: StoredSession, out: LedgerRecord[]): void {
    const data = event.data ?? {};
    const assistantMessageID = text(data.assistantMessageID);
    if (assistantMessageID === undefined) {
      record(out, session.sessionID, "error", "malformed", event.created, {
        basis: "session.step.failed",
        reason: "missing_assistantMessageID",
      });
      return;
    }
    const source = eventSource(event.eventType);
    const key = attemptKey(session.sessionID, assistantMessageID, event.durable, session.attemptOrder.length + 1);
    if (session.attempts.has(key)) return; // duplicate failed occurrence: no state change
    const tokensOk = isTokens(data.tokens);
    const cost = finite(data.costUSD);
    const measuredBoth = tokensOk && cost !== undefined;
    const tokensUsage = measuredBoth
      ? measured(copyTokens(data.tokens as Tokens), source)
      : unavailable<Tokens>(source, "failed_step_usage_absent");
    const costUsage = measuredBoth
      ? measured(cost as number, source)
      : unavailable<number>(source, "failed_step_cost_absent");
    const authoritative = session.steps.get(fullStepKey(session.sessionID, assistantMessageID));
    const superseded = authoritative !== undefined && authoritative.rank >= 1;
    const attempt: StoredAttempt = {
      key,
      stepKey: stepKeyOf(session.sessionID, assistantMessageID),
      sessionID: session.sessionID,
      assistantMessageID,
      tokens: tokensUsage,
      costUSD: costUsage,
      status: superseded ? "superseded" : measuredBoth ? "failed" : "unavailable",
      ...(text(data.finish) === undefined ? {} : { finish: text(data.finish) }),
      ...(text(data.errorType) === undefined ? {} : { errorType: text(data.errorType) }),
      durable: event.durable,
      ...(superseded ? { supersededBy: authoritative.key } : {}),
      at: event.created,
      order: state.globalOrder++,
    };
    putAttempt(session, attempt, out);
    emitAttempt(out, session, attempt, event.created);
  }

  function handleSnapshotEvent(event: NormalizedEvent, session: StoredSession, out: LedgerRecord[]): void {
    const data = event.data ?? {};
    if (!isTokens(data.tokens) || finite(data.costUSD) === undefined) {
      record(out, session.sessionID, "error", "malformed", event.created, {
        basis: event.eventType,
        reason: "malformed_snapshot_usage",
      });
      return;
    }
    setSnapshot(session, data.tokens, data.costUSD as number, event.created, out, event.eventType);
  }

  function handleAux(
    event: NormalizedEvent,
    session: StoredSession,
    out: LedgerRecord[],
    auxSource: StoredAux["source"],
    failed: boolean,
  ): void {
    const data = event.data ?? {};
    const source = eventSource(event.eventType);
    const key = auxKey(session.sessionID, auxSource, event.durable, session.auxOrder.length + 1);
    if (session.aux.has(key)) return;
    const tokensOk = isTokens(data.tokens);
    const cost = finite(data.costUSD);
    const tokensUsage = tokensOk
      ? measured(copyTokens(data.tokens as Tokens), source)
      : unavailable<Tokens>(source, "aux_usage_absent");
    const costUsage = cost === undefined
      ? unavailable<number>(source, "aux_cost_absent")
      : measured(cost, source);
    const status: StoredAux["status"] = tokensOk && cost !== undefined
      ? failed ? "failed" : "completed"
      : "unavailable";
    const aux: StoredAux = {
      key,
      sessionID: session.sessionID,
      source: auxSource,
      tokens: tokensUsage,
      costUSD: costUsage,
      status,
      model: modelRef(data.model),
      durable: event.durable,
      at: event.created,
      order: state.globalOrder++,
    };
    putAux(session, aux, out);
    const label = aux.tokens.label === "measured" && aux.costUSD.label === "measured" ? "measured" : "unavailable";
    const extras: Partial<LedgerRecord> = {
      label,
      basis: auxSource,
      ...(aux.tokens.value === null ? {} : { tokens: copyTokens(aux.tokens.value) }),
      ...(aux.costUSD.value === null ? {} : { costUSD: aux.costUSD.value }),
    };
    if (label === "unavailable") extras.reason = aux.tokens.reason ?? aux.costUSD.reason;
    record(out, session.sessionID, "aux", aux.status, event.created, extras);
  }

  function handleRetry(event: NormalizedEvent, session: StoredSession, out: LedgerRecord[]): void {
    const data = event.data ?? {};
    const assistantMessageID = text(data.assistantMessageID);
    const attempt = finiteInteger(data.attempt);
    if (assistantMessageID === undefined || attempt === undefined) {
      record(out, session.sessionID, "error", "malformed", event.created, {
        basis: "session.retry.scheduled",
        reason: "missing_retry_identity",
      });
      return;
    }
    const step = session.steps.get(fullStepKey(session.sessionID, assistantMessageID));
    if (step !== undefined) step.retryAttempt = attempt;
    // attempt is metadata only: no token counter changes, no new step record.
    state.corrections += 1;
    record(out, session.sessionID, "correction", "retry", event.created, {
      stepKey: stepKeyOf(session.sessionID, assistantMessageID),
      assistantMessageID,
      basis: "retry_metadata_no_counter_change",
      reason: `attempt_${attempt}`,
    });
  }

  function ingestEvent(event: NormalizedEvent): LedgerRecord[] {
    if (state.stopped) return [];
    const out: LedgerRecord[] = [];
    if (event === null || typeof event !== "object") return out;
    if (event.eventType.startsWith("collector.")) return out; // derived signals carry no usage
    const data = event.data ?? {};
    const sessionID = text(event.sessionID) ?? text(data.sessionID);
    if (sessionID === undefined) {
      record(out, "", "error", "malformed", finite(event.created) ?? 0, {
        basis: event.eventType,
        reason: "missing_session_identity",
      });
      return out;
    }
    const session = ensureSession(sessionID, finite(event.created), out);
    switch (event.eventType) {
      case "session.step.started":
        handleStepStarted(event, session, out);
        break;
      case "session.step.ended":
        handleStepEnded(event, session, out);
        break;
      case "session.step.failed":
        handleStepFailed(event, session, out);
        break;
      case "session.usage.updated":
        handleSnapshotEvent(event, session, out);
        break;
      case "session.compaction.ended":
        handleAux(event, session, out, "compaction", false);
        break;
      case "session.compaction.failed":
        handleAux(event, session, out, "compaction", true);
        break;
      case "session.generate":
        handleAux(event, session, out, "generate", false);
        break;
      case "session.retry.scheduled":
        handleRetry(event, session, out);
        break;
      case "session.usage.recorded":
        // Internal accounting is not plugin-visible; public repeats are used instead.
        break;
      case "session.idle":
        // Not a finalization prerequisite; carries no usage.
        break;
      default:
        break;
    }
    checkAge(session, out);
    return out;
  }

  function ingestBinding(binding: CorrelationRecord): void {
    if (state.stopped) return;
    if (binding === null || typeof binding !== "object") return;
    const sessionID = text(binding.sessionID);
    const rawStepKey = text(binding.stepKey);
    if (sessionID === undefined || rawStepKey === undefined) return;
    const normalized = rawStepKey.startsWith(`${sessionID}:`) ? rawStepKey : stepKeyOf(sessionID, rawStepKey);
    const session = ensureSession(sessionID, finite(binding.at), []);
    const prior = session.bindings.get(normalized);
    const version = nextBindingVersion(session, normalized);
    const ref = makeBindingRef(
      normalized,
      binding.status,
      binding.confidence,
      binding.basis,
      binding.promptKey ?? null,
      binding.candidates ?? [],
      binding.candidatesTruncated,
      version,
    );
    if (prior && prior.bindingVersion > version) return; // stale binding update
    session.bindings.set(normalized, ref);
    if (!session.bindingOrder.includes(normalized)) session.bindingOrder.push(normalized);
    // Re-attach to an already stored step without emitting a new record.
    const step = session.steps.get(fullStepKey(sessionID, assistantMessageIDFrom(normalized, sessionID)));
    if (step !== undefined) step.binding = ref;
  }

  function assistantMessageIDFrom(rawStepKey: string, sessionID: string): string {
    const prefix = `${sessionID}:`;
    return rawStepKey.startsWith(prefix) ? rawStepKey.slice(prefix.length) : rawStepKey;
  }

  function ingestAssistantMessage(message: AssistantMessageProjection): LedgerRecord[] {
    if (state.stopped) return [];
    const out: LedgerRecord[] = [];
    if (!validMessage(message)) {
      const sid = message !== null && typeof message === "object" ? text((message as Record<string, unknown>).sessionID) ?? "" : "";
      record(out, sid, "error", "malformed", 0, {
        basis: "assistant_message_projection",
        reason: "rejected_by_strict_key_set",
      });
      return out;
    }
    // Finality requires tokens AND time.completed. A message without a
    // completion timestamp is in progress: no usage record is created.
    if (message.timeCompleted === undefined || finite(message.timeCompleted) === undefined) return out;
    const source = assistantSource(message.assistantMessageID);
    const at = message.timeCompleted;
    const session = ensureSession(message.sessionID, finite(at), out);
    const key = fullStepKey(session.sessionID, message.assistantMessageID);
    const existing = session.steps.get(key);
    if (existing !== undefined && existing.rank >= 1) return out; // mutually exclusive fallback
    const step: StoredStep = {
      key,
      stepKey: stepKeyOf(session.sessionID, message.assistantMessageID),
      sessionID: session.sessionID,
      assistantMessageID: message.assistantMessageID,
      rank: 2,
      classification: "primary",
      tokens: measured(copyTokens(message.tokens), source),
      costUSD: measured(message.costUSD, source),
      status: "fallback",
      binding: existing?.binding ?? bindingFor(session, message.assistantMessageID),
      model: message.model ?? existing?.model,
      finish: message.finish,
      timeCompleted: message.timeCompleted,
      retryAttempt: message.retryAttempt ?? existing?.retryAttempt,
      durable: existing?.durable,
      conflicts: existing?.conflicts ?? [],
      conflictArtifacts: existing?.conflictArtifacts ?? [],
      at,
      order: existing?.order ?? state.globalOrder++,
    };
    putStep(session, step, out);
    emitStep(out, session, step, at);
    supersedeAttempts(session, message.assistantMessageID, step.key);
    return out;
  }

  function ingestSnapshot(sessionID: string, tokens: Tokens, costUSD: number, at: number): LedgerRecord[] {
    if (state.stopped) return [];
    const out: LedgerRecord[] = [];
    const sid = text(sessionID);
    if (sid === undefined || !isTokens(tokens) || finite(costUSD) === undefined || finite(at) === undefined) {
      record(out, sid ?? "", "error", "malformed", finite(at) ?? 0, {
        basis: "ingest_snapshot",
        reason: "invalid_snapshot_input",
      });
      return out;
    }
    const session = ensureSession(sid, finite(at), out);
    return setSnapshot(session, tokens, costUSD, at, out, "ingest_snapshot");
  }

  function aggregate(values: Array<{ tokens: UsageValue<Tokens>; cost: UsageValue<number> }>): {
    sum: BucketSum;
    ok: boolean;
    reason?: string;
  } {
    const sum = emptySum();
    for (const value of values) {
      if (value.tokens.label !== "measured" || value.tokens.value === null
        || value.cost.label !== "measured" || value.cost.value === null) {
        return { sum, ok: false, reason: value.tokens.reason ?? value.cost.reason ?? "unavailable_addend" };
      }
      addToSum(sum, value.tokens.value, value.cost.value);
    }
    return { sum, ok: true };
  }

  function usageFromSum(result: { sum: BucketSum; ok: boolean; reason?: string }, prefix: string): UsageValue<number> {
    return result.ok
      ? measured(result.sum.cost, derivedSource())
      : unavailable<number>(derivedSource(), `${prefix}:${result.reason ?? "unavailable_addend"}`);
  }

  function reconcile(sessionID: string): ReconciliationResult {
    const source = derivedSource();
    const sid = text(sessionID);
    const disjointness: ReconciliationResult["disjointness"] = { additiveSet: "enforced", subsetOfC: "unproven" };
    if (sid === undefined) {
      const bad = unavailable<number>(source, "invalid_session_id");
      return {
        sessionID: "",
        verdict: "invalid_inputs",
        C: unavailable<Tokens>(source, "invalid_session_id"),
        P: bad,
        F: bad,
        A: bad,
        residual: bad,
        reasons: ["invalid_session_id"],
        disjointness,
      };
    }
    const session = state.sessions.get(sid);
    const reasons: string[] = ["additive_set_enforced", "subset_of_C_unproven", "failed_step_in_C_unverified", "compaction_in_C_unverified"];
    const snapshot = session?.snapshot;
    const C: UsageValue<Tokens> = snapshot !== undefined && snapshot.tokens.label === "measured" && snapshot.tokens.value !== null
      ? measured(copyTokens(snapshot.tokens.value), snapshot.tokens.source)
      : unavailable<Tokens>(source, snapshot === undefined ? "missing_snapshot" : "incomplete_snapshot");
    if (snapshot === undefined) reasons.push("missing_snapshot");
    else if (C.label !== "measured") reasons.push("incomplete_snapshot");

    const primaryValues: Array<{ tokens: UsageValue<Tokens>; cost: UsageValue<number> }> = [];
    const failedValues: Array<{ tokens: UsageValue<Tokens>; cost: UsageValue<number> }> = [];
    const auxValues: Array<{ tokens: UsageValue<Tokens>; cost: UsageValue<number> }> = [];
    for (const step of session?.steps.values() ?? []) {
      if (step.rank < 1 || step.supersededBy !== undefined) continue;
      if (step.conflicts.length > 0 || step.conflictArtifacts.length > 0) {
        // Conflict-unresolved usage is unavailable, never silently dropped.
        primaryValues.push({
          tokens: unavailable<Tokens>(derivedSource(), "conflicted_usage_unresolved"),
          cost: unavailable<number>(derivedSource(), "conflicted_usage_unresolved"),
        });
        reasons.push("primary_conflict_unresolved");
        continue;
      }
      primaryValues.push({ tokens: step.tokens, cost: step.costUSD });
    }
    for (const attempt of session?.attempts.values() ?? []) {
      if (attempt.supersededBy !== undefined || attempt.status === "superseded" || attempt.status === "conflicted") continue;
      if (attempt.tokens.label !== "measured" || attempt.costUSD.label !== "measured") {
        reasons.push("failed_attempt_unavailable_non_additive");
        continue;
      }
      failedValues.push({ tokens: attempt.tokens, cost: attempt.costUSD });
    }
    for (const aux of session?.aux.values() ?? []) {
      if (aux.source === "title" || aux.tokens.label !== "measured" || aux.costUSD.label !== "measured") {
        reasons.push("aux_unavailable_non_additive");
        continue;
      }
      auxValues.push({ tokens: aux.tokens, cost: aux.costUSD });
    }
    const pAgg = aggregate(primaryValues);
    const fAgg = aggregate(failedValues);
    const aAgg = aggregate(auxValues);
    const P = usageFromSum(pAgg, "P");
    const F = usageFromSum(fAgg, "F");
    const A = usageFromSum(aAgg, "A");

    let verdict: ReconciliationResult["verdict"] = "missing_snapshot";
    let residual: UsageValue<number> = unavailable<number>(source, "missing_snapshot");
    if (snapshot === undefined) {
      reasons.push("residual_not_computed_missing_C");
    } else if (C.label !== "measured" || C.value === null
      || snapshot.costUSD.label !== "measured" || snapshot.costUSD.value === null) {
      verdict = "missing_snapshot";
      residual = unavailable<number>(source, "incomplete_snapshot");
      reasons.push("residual_not_computed_incomplete_C");
    } else if (!pAgg.ok || !fAgg.ok || !aAgg.ok) {
      verdict = "indeterminate";
      residual = unavailable<number>(source, "unavailable_addend");
      reasons.push("residual_not_computed_unavailable_addend");
    } else {
      const cCost = snapshot.costUSD.value;
      const addendCost = pAgg.sum.cost + fAgg.sum.cost + aAgg.sum.cost;
      const costResidual = cCost - addendCost;
      const bucketResiduals = [
        snapshot.tokens.value!.input - (pAgg.sum.input + fAgg.sum.input + aAgg.sum.input),
        snapshot.tokens.value!.output - (pAgg.sum.output + fAgg.sum.output + aAgg.sum.output),
        snapshot.tokens.value!.reasoning - (pAgg.sum.reasoning + fAgg.sum.reasoning + aAgg.sum.reasoning),
        snapshot.tokens.value!.cache.read - (pAgg.sum.read + fAgg.sum.read + aAgg.sum.read),
        snapshot.tokens.value!.cache.write - (pAgg.sum.write + fAgg.sum.write + aAgg.sum.write),
      ];
      const negative = costResidual < 0 || bucketResiduals.some((value) => value < 0);
      verdict = negative ? "negative_residual" : "consistent_diagnostic";
      residual = {
        value: costResidual,
        label: "unavailable",
        source,
        reason: negative
          ? "negative_residual_alarm"
          : costResidual > 0 ? "positive_residual_magnitude_only" : "balanced_diagnostic",
      };
      reasons.push(negative ? "negative_residual_alarm" : "residual_diagnostic_only");
      reasons.push("residual_never_redistributed");
    }
    return { sessionID: sid, verdict, C, P, F, A, residual, reasons, disjointness };
  }

  function snapshot(): LedgerSnapshot {
    let stepRecords = 0;
    let auxRecords = 0;
    let snapshots = 0;
    for (const session of state.sessions.values()) {
      stepRecords += session.steps.size + session.attempts.size;
      auxRecords += session.aux.size;
      if (session.snapshot !== undefined) snapshots += 1;
    }
    return {
      sessions: state.sessions.size,
      stepRecords,
      auxRecords,
      snapshots,
      expired: state.expired,
      corrections: state.corrections,
      conflicts: state.conflicts,
      activeConflicts: [...state.sessions.values()].reduce((count, session) =>
        count + [...session.steps.values()].filter((step) =>
          step.conflicts.length > 0 || step.conflictArtifacts.length > 0).length, 0),
      capacityExpired: state.capacityExpired,
    };
  }

  function listMeasuredSteps(): MeasuredStepView[] {
    const out: MeasuredStepView[] = [];
    for (const session of state.sessions.values()) {
      for (const key of session.stepOrder) {
        const step = session.steps.get(key);
        if (!step || step.rank === 0 || step.supersededBy !== undefined) continue;
        if (step.conflicts.length > 0 || step.conflictArtifacts.length > 0) continue;
        if (step.tokens.label !== "measured" || step.tokens.value === null) continue;
        if (step.costUSD.label !== "measured" || step.costUSD.value === null) continue;
        out.push({
          stepKey: step.stepKey,
          sessionID: step.sessionID,
          assistantMessageID: step.assistantMessageID,
          output: step.tokens.value.output,
          tokens: copyTokens(step.tokens.value),
          costUSD: step.costUSD.label === "measured" ? step.costUSD.value : null,
          ...(step.model ? { model: step.model } : {}),
          ...(step.binding ? { binding: step.binding } : {}),
          rank: step.rank as 1 | 2,
          ...(step.supersededBy ? { supersededBy: step.supersededBy } : {}),
        });
      }
    }
    return out;
  }

  function unavailableStepReason(
    step: StoredStep,
    basis: "conflict" | "malformed_authoritative_usage",
  ): string {
    if (basis === "conflict") return "conflicted_usage_unresolved";
    if (step.tokens.reason === "higher_seq_usage_absent"
      || step.costUSD.reason === "higher_seq_usage_absent") return "higher_seq_usage_absent";
    if (step.tokens.label !== "measured" || step.tokens.value === null) return "malformed_or_missing_tokens";
    return "malformed_or_missing_cost";
  }

  function unavailableCandidates(step: StoredStep): UnavailableStepView["candidates"] {
    return step.conflictArtifacts.slice(0, MAX_CONFLICT_ARTIFACTS).map((artifact) => ({
      ...(artifact.durable ? { seq: artifact.durable.seq, aggregateID: artifact.durable.aggregateID } : {}),
      fingerprint: artifact.fingerprint,
      authority: artifact.authority,
    }));
  }

  /**
   * Uncapped superset of conflicted + malformed authoritative steps. The
   * shared caps and deterministic ordering are applied only by the public
   * view; `unavailableStepTotal()` reports this true count before the cap.
   */
  function collectUnavailableSteps(): UnavailableStepView[] {
    const out: UnavailableStepView[] = [];
    for (const session of state.sessions.values()) {
      for (const key of session.stepOrder) {
        const step = session.steps.get(key);
        if (!step || step.rank < 1 || step.rank > 2 || step.supersededBy !== undefined) continue;
        const conflicted = step.conflictArtifacts.length > 0;
        const malformed = step.tokens.label !== "measured" || step.tokens.value === null
          || step.costUSD.label !== "measured" || step.costUSD.value === null;
        if (!conflicted && !malformed) continue;
        const basis: "conflict" | "malformed_authoritative_usage" = conflicted
          ? "conflict"
          : "malformed_authoritative_usage";
        out.push({
          stepKey: step.stepKey,
          sessionID: step.sessionID,
          assistantMessageID: step.assistantMessageID,
          rank: step.rank,
          reason: unavailableStepReason(step, basis),
          conflictCount: conflicted ? step.conflictArtifacts.length : 0,
          candidates: conflicted ? unavailableCandidates(step) : [],
          basis,
          source: conflicted ? derivedSource() : eventSource("session.step.ended"),
        });
      }
    }
    return out;
  }

  function compareStrings(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  function compareUnavailableSteps(left: UnavailableStepView, right: UnavailableStepView): number {
    return compareStrings(left.sessionID, right.sessionID)
      || compareStrings(left.stepKey, right.stepKey)
      || compareStrings(left.assistantMessageID, right.assistantMessageID);
  }

  /** Deterministic bounded superset: 16/session, 64 total, identity-sorted. */
  function listUnavailableSteps(): UnavailableStepView[] {
    const all = collectUnavailableSteps().sort(compareUnavailableSteps);
    const out: UnavailableStepView[] = [];
    const perSession = new Map<string, number>();
    for (const view of all) {
      if (out.length >= MAX_UNAVAILABLE_STEPS_TOTAL) break;
      const seen = perSession.get(view.sessionID) ?? 0;
      if (seen >= MAX_UNAVAILABLE_STEPS_PER_SESSION) continue;
      perSession.set(view.sessionID, seen + 1);
      out.push(view);
    }
    return out;
  }

  function unavailableStepTotal(): number {
    return collectUnavailableSteps().length;
  }

  /** Quarantined rank>=1 steps; IDs, fingerprints and authority bases only. */
  function listConflictedSteps(): ConflictedStepView[] {
    const out: ConflictedStepView[] = [];
    for (const session of state.sessions.values()) {
      for (const key of session.stepOrder) {
        const step = session.steps.get(key);
        if (!step || step.rank < 1 || step.supersededBy !== undefined) continue;
        if (step.conflicts.length === 0 && step.conflictArtifacts.length === 0) continue;
        out.push({
          stepKey: step.stepKey,
          sessionID: step.sessionID,
          assistantMessageID: step.assistantMessageID,
          rank: step.rank,
          reason: step.tokens.reason ?? step.costUSD.reason ?? "conflicted_usage_unresolved",
          conflictCount: step.conflictArtifacts.length,
          candidates: step.conflictArtifacts.map((artifact) => ({
            ...(artifact.durable ? { seq: artifact.durable.seq, aggregateID: artifact.durable.aggregateID } : {}),
            fingerprint: artifact.fingerprint,
            authority: artifact.authority,
          })),
        });
      }
    }
    return out;
  }

  function stop(): LedgerRecord[] {
    if (state.stopped) return [];
    state.stopped = true;
    const out: LedgerRecord[] = [];
    for (const session of state.sessions.values()) {
      const remaining: string[] = [];
      for (const key of session.stepOrder) {
        const step = session.steps.get(key);
        if (!step || step.rank !== 0) {
          remaining.push(key);
          continue;
        }
        record(out, session.sessionID, "expiry", "unavailable", session.lastCreated, {
          stepKey: step.stepKey,
          assistantMessageID: step.assistantMessageID,
          ...bindingExtras(step.binding),
          label: "unavailable",
          reason: "stop_flush",
        });
        session.steps.delete(key);
        state.expired += 1;
      }
      session.stepOrder = remaining;
    }
    return out;
  }

  return {
    ingestEvent,
    ingestBinding,
    ingestAssistantMessage,
    ingestSnapshot,
    reconcile,
    listMeasuredSteps,
    listConflictedSteps,
    listUnavailableSteps,
    unavailableStepTotal,
    snapshot,
    stop,
  };
}
