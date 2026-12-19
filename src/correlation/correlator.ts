/**
 * Pure Phase 3B prompt correlator.
 *
 * Reads only (sessionID, messageID, delivery) from prompt admissions and the
 * allowlisted NormalizedEvent fields needed for lifecycle/binding identity.
 * Never reads prompt text, metadata, tool payloads, error bodies or usage.
 */
import type { NormalizedEvent } from "../collect/types.ts";
import type {
  CorrelationInput,
  CorrelationRecord,
  CorrelationSnapshot,
  Correlator,
  CorrelatorOptions,
  PromptAdmission,
} from "./types.ts";
import {
  addSummaryStepKeys,
  bumpGapSignals,
  bumpSummarySignal,
  buildCorrelationSummary,
  createState,
  ensureSummarySession,
  isOpenPrompt,
  makeRecord,
  markSummaryDegraded,
  recordExpiryBasis,
  resolveOptions,
  type CorrelatorConfig,
  type CorrelatorState,
  type RecordExtras,
  type StoredBinding,
  type StoredPrompt,
  type StoredSession,
  type SummarySignalField,
} from "./state.ts";
import type { CorrelationSummarySession } from "./types.ts";

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asDelivery(value: unknown): "steer" | "queue" | undefined {
  return value === "steer" || value === "queue" ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function createCorrelator(options: CorrelatorOptions = {}): Correlator {
  const config: CorrelatorConfig = resolveOptions(options);
  const state: CorrelatorState = createState(config);

  /** Timestamp-like marker for a record; never wall clock. */
  function at(session: StoredSession, created?: number): number {
    return created ?? session.ordinal;
  }

  function touch(session: StoredSession, created?: number): void {
    state.globalTouch += 1;
    session.lastTouch = state.globalTouch;
    const value = finite(created);
    if (value !== undefined && (session.lastCreated === undefined || value > session.lastCreated)) {
      session.lastCreated = value;
    }
  }

  function emit(
    out: CorrelationRecord[],
    session: StoredSession,
    created: number | undefined,
    kind: CorrelationRecord["kind"],
    status: string,
    confidence: CorrelationRecord["confidence"],
    basis: string,
    extras: RecordExtras = {},
  ): void {
    out.push(makeRecord(session.sessionID, at(session, created), kind, status, confidence, basis, extras));
  }

  function summaryFor(sessionID: string): CorrelationSummarySession | undefined {
    return ensureSummarySession(state, sessionID);
  }

  function noteSignal(sessionID: string, field: SummarySignalField): void {
    const entry = summaryFor(sessionID);
    if (entry) bumpSummarySignal(entry, field);
  }

  function noteSteps(sessionID: string, stepKeys: readonly string[]): void {
    const entry = summaryFor(sessionID);
    if (entry) addSummaryStepKeys(entry, stepKeys, config.maxCandidates);
  }

  /** An expiry counts as "with step" only when a prompt has bound step keys. */
  function noteExpiry(sessionID: string, basis: string, prompt?: StoredPrompt): void {
    recordExpiryBasis(state, basis);
    if (prompt && prompt.stepKeys.length > 0) {
      noteSignal(sessionID, "expiredWithStep");
      noteSteps(sessionID, prompt.stepKeys);
    }
  }

  function expirePrompt(session: StoredSession, prompt: StoredPrompt, out: CorrelationRecord[], basis: string): void {
    if (!isOpenPrompt(prompt.status)) return;
    prompt.status = "EXPIRED";
    const idx = session.queue.indexOf(prompt.key);
    if (idx >= 0) session.queue.splice(idx, 1);
    emit(out, session, session.lastCreated ?? prompt.created, "expiry", "EXPIRED", "low", basis, {
      promptKey: prompt.key,
    });
    state.expired += 1;
    noteExpiry(session.sessionID, basis, prompt);
  }

  /** Evicts least-recently-touched sessions, emitting explicit expiries. */
  function ensureSession(sessionID: string, created: number | undefined, out: CorrelationRecord[]): StoredSession {
    const existing = state.sessions.get(sessionID);
    if (existing) {
      touch(existing, created);
      return existing;
    }

    while (state.sessions.size >= config.maxSessions) {
      let victim: StoredSession | undefined;
      for (const candidate of state.sessions.values()) {
        if (!victim || candidate.lastTouch < victim.lastTouch) victim = candidate;
      }
      if (!victim) break;
      for (const key of [...victim.promptOrder]) {
        const prompt = victim.prompts.get(key);
        if (prompt) expirePrompt(victim, prompt, out, "session_cap_eviction");
      }
      state.sessions.delete(victim.sessionID);
    }

    const session: StoredSession = {
      sessionID,
      fsm: "UNINITIALIZED",
      turn: 0,
      turnOpen: false,
      ordinal: 0,
      lastTouch: 0,
      degraded: false,
      prompts: new Map(),
      promptOrder: [],
      queue: [],
      bindings: new Map(),
      bindingOrder: [],
      lateSteps: new Set(),
      inboxDelivery: new Map(),
      ...(created !== undefined ? { lastCreated: created } : {}),
    };
    state.sessions.set(sessionID, session);
    touch(session, created);
    return session;
  }

  /** Expires open prompts whose age, measured from created values, exceeds the cap. */
  function checkAge(session: StoredSession, out: CorrelationRecord[]): void {
    const reference = session.lastCreated;
    if (reference === undefined) return;
    for (const key of [...session.promptOrder]) {
      const prompt = session.prompts.get(key);
      if (!prompt || prompt.created === undefined || !isOpenPrompt(prompt.status)) continue;
      if (reference - prompt.created > config.maxAgeMs) {
        expirePrompt(session, prompt, out, "age_cap");
      }
    }
  }

  function findLiteralPrompt(session: StoredSession, inboxID: string): StoredPrompt | undefined {
    for (const key of session.promptOrder) {
      const prompt = session.prompts.get(key);
      if (prompt && prompt.messageID === inboxID) return prompt;
    }
    return undefined;
  }

  /**
   * Exact, asserted ownership only. `ownerMessageID` is an internal projection
   * field, not a claimed OpenCode 2.4.1 event field. It must equal a previously
   * admitted prompt's messageID; proximity, tool names and session lineage are
   * never used to manufacture an owner.
   */
  function findOwnerPrompt(session: StoredSession, ownerMessageID: string): StoredPrompt | undefined {
    for (const key of session.promptOrder) {
      const prompt = session.prompts.get(key);
      if (prompt && prompt.messageID === ownerMessageID) return prompt;
    }
    return undefined;
  }

  function activePrompts(session: StoredSession): StoredPrompt[] {
    const result: StoredPrompt[] = [];
    for (const key of session.promptOrder) {
      const prompt = session.prompts.get(key);
      if (prompt && prompt.status === "ACTIVE") result.push(prompt);
    }
    return result;
  }

  function finishActive(session: StoredSession, out: CorrelationRecord[], status: "COMPLETED" | "FAILED" | "INTERRUPTED", basis: string, confidence: CorrelationRecord["confidence"]): void {
    for (const prompt of activePrompts(session)) {
      prompt.status = status;
      prompt.degraded = status !== "COMPLETED" || prompt.degraded;
      emit(out, session, session.lastCreated, "prompt", status, confidence, basis, { promptKey: prompt.key });
      // A non-completed terminal status downgrades an already bound step.
      if (status !== "COMPLETED" && prompt.stepKeys.length > 0) {
        noteSignal(session.sessionID, "correctionsWithStep");
        noteSteps(session.sessionID, prompt.stepKeys);
      }
    }
  }

  function promote(session: StoredSession, prompt: StoredPrompt, basis: string, confidence: CorrelationRecord["confidence"], out: CorrelationRecord[]): void {
    if (!session.turnOpen) {
      session.turn += 1;
      session.turnOpen = true;
    }
    prompt.status = "ACTIVE";
    prompt.turn = session.turn;
    // A promoted queue item joins only steps that follow its promotion; it
    // never binds to steps of the turn it waited through.
    prompt.admissionOrdinal = session.ordinal;
    session.fsm = "ACTIVE";
    emit(out, session, session.lastCreated, "prompt", "ACTIVE", confidence, basis, { promptKey: prompt.key });
  }

  function storeBinding(session: StoredSession, binding: StoredBinding, out: CorrelationRecord[]): void {
    while (session.bindings.size >= config.maxBindingsPerSession) {
      const oldestKey = session.bindingOrder[0];
      if (!oldestKey) break;
      const evicted = session.bindings.get(oldestKey);
      session.bindingOrder.shift();
      session.bindings.delete(oldestKey);
      emit(out, session, session.lastCreated, "expiry", "EXPIRED", "low", "binding_cap_eviction", {
        stepKey: oldestKey,
      });
      state.expired += 1;
      const boundPrompt = evicted?.promptKey ? session.prompts.get(evicted.promptKey) : undefined;
      noteExpiry(session.sessionID, "binding_cap_eviction", boundPrompt);
    }
    session.bindings.set(binding.stepKey, binding);
    session.bindingOrder.push(binding.stepKey);
  }

  function bindStep(session: StoredSession, assistantMessageID: unknown, out: CorrelationRecord[], ownerMessageID?: unknown): void {
    const id = asString(assistantMessageID);
    if (id === undefined || id.length === 0) {
      emit(out, session, session.lastCreated, "error", "malformed", "low", "missing_step_identity");
      return;
    }
    const stepKey = `${session.sessionID}:${id}`;
    if (session.bindings.has(stepKey)) return; // duplicate step: no state or count change

    const stepOrdinal = session.ordinal;
    const owner = asString(ownerMessageID);
    if (owner !== undefined && owner.length > 0) {
      const ownerPrompt = findOwnerPrompt(session, owner);
      if (ownerPrompt) {
        ownerPrompt.stepKeys.push(stepKey);
        storeBinding(session, {
          stepKey,
          sessionID: session.sessionID,
          assistantMessageID: id,
          promptKey: ownerPrompt.key,
          status: "bound",
          confidence: "high",
          basis: "explicit_owner_message_id",
          candidates: [ownerPrompt.key],
          ordinal: stepOrdinal,
          turn: ownerPrompt.turn,
        }, out);
        emit(out, session, session.lastCreated, "binding", "bound", "high", "explicit_owner_message_id", {
          stepKey,
          promptKey: ownerPrompt.key,
          candidates: [ownerPrompt.key],
        });
        return;
      }
      // An asserted but unmatched owner is authoritative evidence of missing
      // identity. Never fall back to ordering, candidates or the latest prompt.
      storeBinding(session, {
        stepKey,
        sessionID: session.sessionID,
        assistantMessageID: id,
        promptKey: null,
        status: "ambiguous",
        confidence: "low",
        basis: "explicit_owner_not_admitted",
        candidates: [],
        ordinal: stepOrdinal,
        turn: session.turn,
      }, out);
      emit(out, session, session.lastCreated, "binding", "ambiguous", "low", "explicit_owner_not_admitted", {
        stepKey,
        promptKey: null,
        candidates: [],
      });
      return;
    }

    if (!session.turnOpen && session.turn > 0) {
      // Late / out-of-order step after a closed turn: additive correction only.
      if (session.lateSteps.has(stepKey)) return; // duplicate late step: no-op
      session.lateSteps.add(stepKey);
      state.corrections += 1;
      emit(out, session, session.lastCreated, "correction", "ambiguous", "low", "late_step_after_closed_turn", {
        stepKey,
        promptKey: null,
        candidates: [],
      });
      noteSignal(session.sessionID, "correctionsWithStep");
      return;
    }

    const eligible = session.promptOrder
      .map((key) => session.prompts.get(key))
      .filter((prompt): prompt is StoredPrompt =>
        !!prompt && prompt.status === "ACTIVE" && prompt.turn === session.turn && prompt.admissionOrdinal <= stepOrdinal);

    const allCandidates = eligible.map((prompt) => prompt.key);
    const truncated = allCandidates.length > config.maxCandidates;
    const candidates = allCandidates.slice(0, config.maxCandidates);

    let status: StoredBinding["status"];
    let confidence: CorrelationRecord["confidence"];
    let basis: string;
    let promptKey: string | null;

    if (candidates.length === 0) {
      status = "promptless";
      confidence = "medium";
      basis = "no_admitted_prompt_in_turn";
      promptKey = null;
    } else if (candidates.length === 1) {
      promptKey = candidates[0];
      const prompt = session.prompts.get(promptKey)!;
      prompt.stepKeys.push(stepKey);
      if (prompt.degraded || session.degraded) {
        status = "ambiguous";
        confidence = "low";
        basis = "degraded_ordering";
      } else {
        status = "bound";
        confidence = "high";
        basis = "singleton_active_in_turn";
      }
    } else {
      status = "ambiguous";
      confidence = "low";
      basis = "multiple_active_prompts";
      promptKey = null; // never force a single pick
      session.degraded = true;
      for (const candidate of candidates) {
        const prompt = session.prompts.get(candidate);
        if (prompt) {
          prompt.degraded = true;
          prompt.stepKeys.push(stepKey);
        }
      }
    }

    storeBinding(session, {
      stepKey,
      sessionID: session.sessionID,
      assistantMessageID: id,
      promptKey,
      status,
      confidence,
      basis,
      candidates,
      ordinal: stepOrdinal,
      turn: session.turn,
    }, out);

    emit(out, session, session.lastCreated, "binding", status, confidence, basis, {
      stepKey,
      promptKey,
      candidates,
      ...(truncated ? { candidatesTruncated: true } : {}),
    });
  }

  /** Derived collector signals mutate overlays only; they never emit records. */
  function degradeSession(session: StoredSession, kind?: string): void {
    session.degraded = true;
    const activeKeys: string[] = [];
    for (const prompt of session.prompts.values()) {
      if (prompt.status === "ACTIVE") {
        prompt.degraded = true;
        if (prompt.turn === session.turn) activeKeys.push(prompt.key);
      }
    }
    for (const binding of session.bindings.values()) {
      // Exact asserted ownership is not an ordering inference; a gap must not
      // silently downgrade a reliable assistant-to-user message reference.
      if (binding.basis === "explicit_owner_message_id") continue;
      binding.confidence = "low";
      const merged = [...new Set([...binding.candidates, ...activeKeys])];
      const truncated = merged.length > config.maxCandidates;
      binding.candidates = merged.slice(0, config.maxCandidates);
      if (binding.status === "bound" || binding.status === "ambiguous") {
        binding.status = "ambiguous";
        if (binding.candidates.length === 1) {
          binding.basis = "degraded_ordering";
        } else {
          binding.promptKey = null;
          binding.basis = truncated ? "degraded_widened_candidates_truncated" : "degraded_widened_candidates";
        }
      }
    }
    // gap is diagnostic-only: it degrades overlays but never feeds a reason.
    if (kind === "collector.gap") {
      bumpGapSignals(state);
    } else if (kind === "collector.conflict" || kind === "collector.out_of_order") {
      const entry = summaryFor(session.sessionID);
      if (entry) {
        markSummaryDegraded(entry);
        bumpSummarySignal(entry, kind === "collector.conflict" ? "conflictSignals" : "outOfOrderSignals");
        for (const prompt of session.prompts.values()) {
          if (prompt.stepKeys.length > 0) addSummaryStepKeys(entry, prompt.stepKeys, config.maxCandidates);
        }
      }
    }
  }

  function admit(session: StoredSession, admission: PromptAdmission, out: CorrelationRecord[]): void {
    const key = `${admission.sessionID}:${admission.messageID}`;
    if (session.prompts.has(key)) return; // duplicate admission: no state change

    session.ordinal += 1;
    if (session.fsm === "UNINITIALIZED") session.fsm = "IDLE";
    const created = finite(admission.created);

    while (session.prompts.size >= config.maxPromptsPerSession) {
      const oldestKey = session.promptOrder[0];
      if (oldestKey === undefined) break;
      const oldest = session.prompts.get(oldestKey);
      session.promptOrder.shift();
      session.prompts.delete(oldestKey);
      if (oldest) expirePrompt(session, oldest, out, "prompt_cap_eviction");
    }

    const prompt: StoredPrompt = {
      key,
      sessionID: admission.sessionID,
      messageID: admission.messageID,
      delivery: admission.delivery,
      status: "ADMITTED",
      admissionOrdinal: session.ordinal,
      turn: 0,
      degraded: false,
      stepKeys: [],
      ...(created !== undefined ? { created } : {}),
    };
    session.prompts.set(key, prompt);
    session.promptOrder.push(key);

    if (admission.delivery === "queue") {
      prompt.status = "QUEUED";
      while (session.queue.length >= config.maxQueuePerSession) {
        const droppedKey = session.queue.shift();
        if (droppedKey === undefined) break;
        const dropped = session.prompts.get(droppedKey);
        if (dropped) expirePrompt(session, dropped, out, "queue_cap_eviction");
        session.prompts.delete(droppedKey);
        const orderIndex = session.promptOrder.indexOf(droppedKey);
        if (orderIndex >= 0) session.promptOrder.splice(orderIndex, 1);
      }
      session.queue.push(key);
      emit(out, session, created, "prompt", "QUEUED", "medium", "queued_admission", { promptKey: key });
    } else {
      if (!session.turnOpen) {
        session.turn += 1;
        session.turnOpen = true;
      }
      prompt.turn = session.turn;
      prompt.status = "ACTIVE";
      session.fsm = "ACTIVE";
      emit(out, session, created, "prompt", "ACTIVE", "high", "steer_admission", { promptKey: key });
    }

    checkAge(session, out);
  }

  function handleEvent(event: NormalizedEvent, session: StoredSession, out: CorrelationRecord[]): void {
    const data = event.data ?? {};
    const created = finite(event.created);

    switch (event.eventType) {
      case "session.created": {
        const parentID = asString(data.parentID);
        if (parentID !== undefined) session.parentID = parentID; // reference only
        break;
      }
      case "session.forked": {
        const parentID = asString(data.parentID);
        const boundaryMessageID = asString(data.boundaryMessageID);
        if (parentID !== undefined) session.parentID = parentID; // reference only
        if (boundaryMessageID !== undefined) session.boundaryMessageID = boundaryMessageID; // reference only, never a prompt
        break;
      }
      case "session.inbox.enqueued": {
        const inboxID = asString(data.inboxID);
        const value = asDelivery(data.delivery);
        if (inboxID !== undefined && value !== undefined) session.inboxDelivery.set(inboxID, value);
        break;
      }
      case "session.inbox.delivered": {
        const inboxID = asString(data.inboxID);
        if (inboxID === undefined) break;
        // Literal I-to-P match only; inboxID is never assumed equal to messageID.
        const prompt = findLiteralPrompt(session, inboxID);
        if (prompt && prompt.status === "QUEUED") {
          prompt.status = "DELIVERED";
          emit(out, session, created, "prompt", "DELIVERED", "high", "inbox_literal_match", {
            promptKey: prompt.key,
          });
        }
        break;
      }
      case "session.inbox.cancelled": {
        const inboxID = asString(data.inboxID);
        if (inboxID === undefined) break;
        const prompt = findLiteralPrompt(session, inboxID);
        if (prompt && isOpenPrompt(prompt.status)) {
          prompt.status = "CANCELLED";
          session.fsm = "DRAINING";
          session.degraded = true;
          emit(out, session, created, "prompt", "CANCELLED", "high", "inbox_literal_cancel", {
            promptKey: prompt.key,
          });
          if (prompt.stepKeys.length > 0) {
            noteSignal(session.sessionID, "cancelledWithStep");
            noteSteps(session.sessionID, prompt.stepKeys);
          }
        }
        break;
      }
      case "session.inbox.delivery.changed": {
        const inboxID = asString(data.inboxID);
        const value = asDelivery(data.delivery);
        if (inboxID === undefined || value === undefined) break;
        session.inboxDelivery.set(inboxID, value);
        const prompt = findLiteralPrompt(session, inboxID);
        if (!prompt) break;
        prompt.delivery = value;
        if (prompt.stepKeys.length > 0) {
          prompt.status = "AMBIGUOUS";
          prompt.degraded = true;
          session.degraded = true;
          emit(out, session, created, "prompt", "AMBIGUOUS", "low", "delivery_changed_after_binding", {
            promptKey: prompt.key,
          });
          state.corrections += 1;
          noteSignal(session.sessionID, "correctionsWithStep");
          noteSteps(session.sessionID, prompt.stepKeys);
          emit(out, session, created, "correction", "ambiguous", "low", "delivery_changed_no_retroactive_rekey", {
            promptKey: null,
            candidates: [...prompt.stepKeys],
          });
        } else {
          emit(out, session, created, "prompt", prompt.status, "medium", "delivery_updated", {
            promptKey: prompt.key,
          });
        }
        break;
      }
      case "session.execution.started": {
        const delivered = session.promptOrder
          .map((key) => session.prompts.get(key))
          .find((prompt): prompt is StoredPrompt => !!prompt && prompt.status === "DELIVERED");
        if (delivered) {
          promote(session, delivered, "delivered_promotion", "high", out);
        } else if (session.queue.length > 0) {
          const headKey = session.queue[0];
          const head = session.prompts.get(headKey);
          if (head && head.status === "QUEUED") {
            session.queue.shift();
            promote(session, head, "queue_head_unverified_identity", "medium", out);
          }
        }
        session.fsm = "ACTIVE";
        break;
      }
      case "session.execution.succeeded": {
        finishActive(session, out, "COMPLETED", "execution_succeeded_confirmed", "high");
        session.fsm = "DRAINING"; // only session.idle closes the turn
        break;
      }
      case "session.execution.failed": {
        finishActive(session, out, "FAILED", "execution_failed", "high");
        session.fsm = "DRAINING";
        break;
      }
      case "session.execution.interrupted": {
        const reason = asString(data.reason) ?? "unknown";
        finishActive(session, out, "INTERRUPTED", `execution_interrupted:${reason}`, "medium");
        session.fsm = "DRAINING"; // interruption alone does not close the turn
        break;
      }
      case "session.step.started": {
        bindStep(session, data.assistantMessageID, out, data.ownerMessageID);
        break;
      }
      case "session.step.failed": {
        finishActive(session, out, "FAILED", "step_failed", "high");
        session.fsm = "DRAINING";
        break;
      }
      case "session.step.ended":
        // Usage/finality belongs to another phase; binding is already stored.
        break;
      case "session.retry.scheduled": {
        const id = asString(data.assistantMessageID);
        if (id === undefined) break;
        const stepKey = `${session.sessionID}:${id}`;
        const existing = session.bindings.get(stepKey);
        if (existing) {
          // attempt is metadata only: no new prompt, binding or counter.
          emit(out, session, created, "binding", existing.status, existing.confidence, "retry_copies_step_binding", {
            stepKey,
            promptKey: existing.promptKey,
            candidates: [...existing.candidates],
          });
        } else {
          emit(out, session, created, "binding", "promptless", "low", "retry_without_step_binding", {
            stepKey,
            promptKey: null,
            candidates: [],
          });
        }
        break;
      }
      case "session.idle": {
        finishActive(session, out, "COMPLETED", "idle_unconfirmed", "medium");
        session.turnOpen = false;
        session.fsm = "IDLE"; // queued prompts survive; no automatic promotion
        break;
      }
      default:
        // compaction, usage and other auxiliary kinds are out of scope.
        break;
    }
  }

  function ingest(input: CorrelationInput): CorrelationRecord[] {
    if (state.stopped) return [];
    const out: CorrelationRecord[] = [];

    if (input.source === "prompt") {
      const admission = input.admission;
      if (!admission || typeof admission.sessionID !== "string" || typeof admission.messageID !== "string"
        || (admission.delivery !== "steer" && admission.delivery !== "queue")) {
        const sessionID = typeof admission?.sessionID === "string" ? admission.sessionID : "";
        out.push(makeRecord(sessionID, state.globalTouch + 1, "error", "malformed", "low", "invalid_prompt_admission"));
        return out;
      }
      const session = ensureSession(admission.sessionID, finite(admission.created), out);
      admit(session, admission, out);
      return out;
    }

    const event = input.event;
    if (!event || typeof event !== "object") return out;
    const sessionID = asString(event.sessionID) ?? asString(event.data?.sessionID);
    if (event.eventType.startsWith("collector.")) {
      if (sessionID !== undefined) {
        const session = state.sessions.get(sessionID);
        if (session) degradeSession(session, event.eventType);
      }
      return []; // derived signals are inputs only: no records, no lifecycle advance
    }
    if (sessionID === undefined) return out;

    const session = ensureSession(sessionID, finite(event.created), out);
    session.ordinal += 1;
    handleEvent(event, session, out);
    checkAge(session, out);
    return out;
  }

  function stop(): CorrelationRecord[] {
    if (state.stopped) return [];
    state.stopped = true;
    const out: CorrelationRecord[] = [];
    for (const session of state.sessions.values()) {
      for (const key of [...session.promptOrder]) {
        const prompt = session.prompts.get(key);
        if (prompt) expirePrompt(session, prompt, out, "stop_flush");
      }
      session.queue.length = 0;
    }
    return out;
  }

  function snapshot(): CorrelationSnapshot {
    let prompts = 0;
    let queued = 0;
    let bindings = 0;
    let degraded = 0;
    for (const session of state.sessions.values()) {
      if (session.degraded) degraded += 1;
      prompts += session.prompts.size;
      bindings += session.bindings.size;
      for (const prompt of session.prompts.values()) {
        if (prompt.status === "QUEUED") queued += 1;
      }
    }
    return {
      sessions: state.sessions.size,
      prompts,
      bindings,
      queued,
      degraded,
      expired: state.expired,
      corrections: state.corrections,
      correlation: buildCorrelationSummary(state),
    };
  }

  return { ingest, stop, snapshot };
}
