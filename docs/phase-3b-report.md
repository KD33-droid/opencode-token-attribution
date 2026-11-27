# Phase 3B completion report — Prompt Correlator & Runtime Integration

**Status:** complete. **Mode:** Build. **Target:** OpenCode v2.4.1, `@opencode/plugin@2.4.1`.
Authoritative plan: `<plan-dir>/phase-3b-plan.md`.

## 1. Architecture implemented

- **Pure correlator** in `src/correlation/*`: no OpenCode imports, no token numbers, no content.
- **Privacy projector extensions** in `src/collect/*`: prompt-hook projection plus `session.inbox.delivery.changed`.
- **New server plugin** `plugins/token-attribution-correlator/index.ts`, id `token-attribution-correlator`.
  - Injects `ctx.event.subscribe` into the Phase 3A collector.
  - Registers `ctx.session.hook("prompt")` and projects only `(sessionID, messageID, delivery)`.
  - Feeds projected events/prompt admissions into the correlator through one consumer.
  - Writes safe correlation markers to `OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG`.
  - Registers no tool hooks, no transforms, no permissions, no extra model calls.
- Existing observer plugin and Phase 3A collector/dedup/privacy modules remain intact.

## 2. Correlator state machine

- Session: `UNINITIALIZED → IDLE → ACTIVE → DRAINING → IDLE`, with `queued`/`degraded` overlays.
- Prompt: `ADMITTED → ACTIVE | QUEUED → DELIVERED → COMPLETED | FAILED | INTERRUPTED | CANCELLED | AMBIGUOUS | EXPIRED`.
- `COMPLETED` is `confirmed` from `execution.succeeded`, `unconfirmed` from idle only.
- Interruption moves to `DRAINING` but does not alone close a turn; only `session.idle` closes it and queued prompts survive.
- Step key = `(sessionID, assistantMessageID)`; bindings carry status, confidence, basis and bounded candidate sets.

## 3. Prompt/step correlation rules

- Canonical prompt key = `(sessionID, messageID)` from prompt hook only.
- Step binding uses a per-session input ordinal (never timestamps or wall clock).
- Exactly one ACTIVE prompt in the open turn → `bound`/`high` (`singleton_active_in_turn`).
- Multiple candidates → `ambiguous` with all candidates; never forced to one prompt.
- Zero candidates → `promptless` with `promptKey: null`.
- Late/out-of-order steps emit additive corrections; prior bindings are never overwritten.
- Retries copy an existing step binding; `attempt` is metadata only.

## 4. Queue and steering behavior

- `queue` admissions enter FIFO by ordinal and never bind to the turn they waited through.
- Literal `inboxID === messageID` matching is the only proven match. No equality is assumed.
- Without a literal match, queue-head promotion on `execution.started` is `medium` confidence with basis `queue_head_unverified_identity`.
- `session.inbox.delivery.changed` updates delivery; after binding it emits a correction and marks the prompt `AMBIGUOUS` without retroactive re-keying.

## 5. Retry and interruption behavior

- `session.retry.scheduled` copies the binding of its step; no new prompt, counter or token value.
- `execution.failed`, `step.failed` and `execution.interrupted` finish active prompts with explicit status and reason-enum basis; no usage is synthesized.

## 6. Fork/session behavior

- `session.created.parentID` and `session.forked.boundary.messageID` are stored as references only.
- Child sessions keep their own IDs and prompt keys; no `parentAgentID`/`parentSessionID` is invented.

## 7. Ambiguity handling

- Candidate sets are capped at 32; truncation is explicit.
- `collector.out_of_order` and `collector.conflict` degrade confidence and widen candidates.
- `collector.gap` is recorded as derived metadata but does **not** degrade correlation (see deviation below).
- Ambiguous and promptless records remain explicit and are never silently resolved.

## 8. Privacy safeguards

- Prompt hook projection reads only three allowlisted fields via `safeScalar`; prompt text/metadata are never accessed.
- `session.inbox.delivery.changed` projection emits exactly `sessionID`, `inboxID`, `delivery`.
- Strict key-set and sentinel tests cover the new projections.
- Runtime logs contain only IDs, enums, derived ordinals and status fields.
- Retained runtime scan for sentinel, `NEVER_REVEAL`, `Bearer`, `eyJ`, `sk-`, `command`: clean.

## 9. Files created/modified

**Created:** `src/correlation/{types,state,correlator,index}.ts`, `src/collect/prompt-hook.ts`,
`plugins/token-attribution-correlator/index.ts`, `test/correlation.test.ts`,
`test/collect-prompt-hook.test.ts`, `test/correlator-runtime.test.ts`,
`test/fixtures/opencode.correlator-runtime.jsonc`, `test/validate-correlator-runtime.sh`, this report.

**Modified:** `src/collect/allowlist.ts` (one new event type), `src/collect/index.ts` (re-export),
`test/collect-allowlist.test.ts` (strict tests), `docs/api-verification.md`, `AGENTS.md` (phase note).

**Unchanged:** `plugins/token-attribution/index.ts` (SHA-256 `007a06da…efa497`),
`src/collect/{collector,dedup,types}.ts`, `src/privacy/**`, `package.json`, `tsconfig.json`, global config.

## 10. Test results

- `npm run typecheck`: **PASS** (exit 0).
- `npm test`: **67 tests, 67 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo**.
- `./test/validate-native-tool-hook.sh`: `NATIVE_TOOL_HOOK_VALIDATION_PASS`.
- `./test/validate-correlator-runtime.sh`: `CORRELATOR_RUNTIME_VALIDATION_PASS`.
- Retained-log runtime: prompt `ACTIVE/high`, two step bindings `bound/high` (`singleton_active_in_turn`),
  prompt `COMPLETED/high`, `cleanup` snapshot `degraded: 0`, privacy scan clean.

## 11. Runtime verification results

Real OpenCode execution with the credential-free fake model fixture produced:
`setup`, `prompt`, `event`, `derived`, `binding`, `cleanup` rows. The real `shell` tool wrote `ok` to
`.smoke/native-tool-marker`, proving no interference with normal tool execution.

## 12. Independent review findings

Nemotron 3.5 Lightning Free found one MUST-FIX: the 23-type subscription filter creates apparent durable `seq`
gaps, which originally degraded every simple run to `ambiguous/low` via `degradeSession()`.

**Adjudication:** valid. Fixed at the adapter boundary: `collector.gap` rows are still emitted as derived
metadata but are no longer fed to the correlator as ordering-ambiguity evidence. `collector.out_of_order`
and `collector.conflict` still degrade. Re-verification shows `bound/high` and `degraded: 0`.
No other reviewer findings remained.

## 13. Known limitations

- `inboxID === messageID`, prompt-hook runtime firing, idle-with-queued behavior and multi-location event visibility remain runtime-unverified; each has a documented fallback and a covering test.
- Filter-induced `collector.gap` rows remain in logs as metadata; they are not used for binding confidence.
- Queue-head promotion without literal identity match is deliberately `medium` confidence.
- Steering/queue/fork/gap scenarios are covered deterministically by unit/integration tests, not by runtime fixtures.

## 14. Deviations from the accepted plan

- The plan says collector gaps degrade confidence. Implementation evidence showed that a **filtered subscription**
  generates gaps for unsubscribed event types, which would falsely pessimize normal runs. Gaps are therefore
  recorded but not used to degrade. This is documented here and in `docs/api-verification.md`.

## 15. Phase status and next phase

**Phase 3B is complete.** No dependencies added, no global config changed, no credentials introduced, no commits created.

Recommended next phase: **Phase 3C — usage ledger and reconciliation**, using the now-verified prompt and step
identity bindings as the primary keys for measured per-step usage.
