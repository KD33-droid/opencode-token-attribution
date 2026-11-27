/** F4C-03 (Phase 4C-1): fallback identity and availability — content-free tests. */
import assert from "node:assert/strict";
import test from "node:test";
import { projectAssistantMessage } from "../src/collect/assistant-message.ts";
import {
  createFallbackAvailability,
  fallbackKey,
  needsFallback,
  FallbackAvailability,
  MAX_SEEN_ASSISTANT,
  MAX_SESSIONS,
} from "../src/collect/fallback-availability.ts";

const TOKENS = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
const COMPLETED = 1795598066761;

/** Pinned `SessionMessageAssistant` shape: no per-message `sessionID`. */
function pinnedMessage(id: string, completed?: number) {
  return {
    id,
    tokens: TOKENS,
    cost: 0,
    finish: "tool-calls",
    time: completed === undefined ? {} : { completed },
    model: { providerID: "fake", id: "tool" },
  };
}

const FINALIZED = {
  assistantMessageID: "msg_pinned",
  sessionID: "ses_from_ctx",
  tokens: TOKENS,
  costUSD: 0,
  finish: "tool-calls",
  timeCompleted: COMPLETED,
  model: { providerID: "fake", id: "tool" },
};

/** F4C-03-01 — pinned-shaped message + explicit sessionID projects correctly. */
test("F4C-03-01: pinned message without sessionID uses the explicit call-site ID", () => {
  const projected = projectAssistantMessage(pinnedMessage("msg_pinned", COMPLETED), "ses_from_ctx");
  assert.deepEqual(projected, FINALIZED);
  assert.deepEqual(Object.keys(projected!).sort(), Object.keys(FINALIZED).sort());
  // The alias path works identically when no `id` is present.
  const { id, ...aliasInput } = pinnedMessage("msg_pinned", COMPLETED);
  assert.deepEqual(projectAssistantMessage({ ...aliasInput, assistantMessageID: id }, "ses_from_ctx"), FINALIZED);
});

/** F4C-03-02 — conflicting identity and unsafe IDs fail closed. */
test("F4C-03-02: differing message sessionID or unsafe ID yields null", () => {
  assert.equal(
    projectAssistantMessage({ ...pinnedMessage("msg_x", COMPLETED), sessionID: "ses_other" }, "ses_from_ctx"),
    null,
  );
  // A message-carried unsafe ID is a conflict, not something to silently ignore.
  assert.equal(
    projectAssistantMessage({ ...pinnedMessage("msg_x", COMPLETED), sessionID: "bad id\n" }, "ses_from_ctx"),
    null,
  );
  for (const unsafe of ["", "bad id\n", "/tmp/path", "x".repeat(200), 42, null]) {
    assert.equal(projectAssistantMessage(pinnedMessage("msg_x", COMPLETED), unsafe as string), null);
    assert.equal(projectAssistantMessage({ ...pinnedMessage("msg_x", COMPLETED), id: unsafe }, "ses_from_ctx"), null);
  }
  assert.equal(
    projectAssistantMessage({ ...pinnedMessage("msg_x", COMPLETED), sessionID: "ses_from_ctx" }, "ses_from_ctx")
      ?.sessionID,
    "ses_from_ctx",
  );
});

/** F4C-03-03 — one-argument legacy behavior is untouched. */
test("F4C-03-03: one-argument projection keeps its identity source and key set", () => {
  const withSession = { ...pinnedMessage("msg_legacy", COMPLETED), sessionID: "ses_legacy" };
  assert.deepEqual(projectAssistantMessage(withSession), {
    ...FINALIZED,
    assistantMessageID: "msg_legacy",
    sessionID: "ses_legacy",
  });
  assert.equal(projectAssistantMessage(pinnedMessage("msg_missing_session", COMPLETED)), null);
  assert.equal(projectAssistantMessage({ ...withSession, sessionID: "bad id\n" }), null);
  // In-progress messages still project; finality is a ledger gate, not a projection gate.
  const inProgress = projectAssistantMessage({ ...pinnedMessage("msg_wip"), sessionID: "ses_legacy" });
  assert.ok(inProgress);
  assert.equal(inProgress!.timeCompleted, undefined);
});

/** F4C-03-04 — in-progress does not burn the key; finalized dedupes on repeat. */
test("F4C-03-04: in-progress is not burned; accepted finalized message dedupes", () => {
  const avail = createFallbackAvailability();
  const inProgress = projectAssistantMessage(pinnedMessage("msg_burn"), "ses_1");
  assert.ok(inProgress);
  assert.equal(inProgress!.timeCompleted, undefined);

  avail.markAttempt("ses_1");
  assert.equal(avail.hasSeen("ses_1", "msg_burn"), false);
  assert.deepEqual(avail.snapshot().unavailableSessions, []);

  const finalized = projectAssistantMessage(pinnedMessage("msg_burn", 123), "ses_1");
  assert.equal(finalized!.timeCompleted, 123);
  // Call-site responsibility: only now, after accepted ingestion, mark accepted.
  avail.markAccepted(finalized!.sessionID, finalized!.assistantMessageID);
  assert.equal(avail.hasSeen("ses_1", "msg_burn"), true);
  assert.deepEqual(avail.snapshot().availableSessions, ["ses_1"]);

  avail.markAccepted("ses_1", "msg_burn");
  assert.equal(avail.seenCount(), 1);
  assert.deepEqual(avail.snapshot().availableSessions, ["ses_1"]);
});

/** F4C-03-05 — rejected projection records no identity; context failure marks unavailable. */
test("F4C-03-05: rejection leaves no seen/unavailable mark; context failure marks unavailable", () => {
  const avail = new FallbackAvailability();
  avail.markRejected("ses_reject");
  assert.equal(avail.snapshot().attempted, true);
  assert.equal(avail.hasSeen("ses_reject", "msg_reject"), false);
  assert.deepEqual(avail.snapshot().unavailableSessions, []);

  avail.markContextFailure("ses_ctx");
  assert.deepEqual(avail.snapshot().unavailableSessions, ["ses_ctx"]);
  assert.equal(avail.hasSeen("ses_ctx", "msg_ctx"), false);
  assert.deepEqual(avail.snapshot().availableSessions, []);
});

/** F4C-03-06 — needsFallback requires an uncovered retained call for S. */
test("F4C-03-06: needsFallback is true only for calls with no rank-1 coverage", () => {
  const calls = [
    { sessionID: "S", assistantMessageID: "M1" },
    { sessionID: "S", assistantMessageID: "M2" },
  ];
  const rank1M1 = [{ sessionID: "S", assistantMessageID: "M1" }];
  const rank1Both = [...rank1M1, { sessionID: "S", assistantMessageID: "M2" }];

  assert.equal(needsFallback("S", calls, []), true);
  assert.equal(needsFallback("S", calls, rank1M1), true, "M2 is uncovered");
  assert.equal(needsFallback("S", calls, rank1Both), false);
  assert.equal(needsFallback("S", [], []), false, "no retained call for S");
  assert.equal(
    needsFallback("S", calls, [
      { sessionID: "OTHER", assistantMessageID: "M1" },
      { sessionID: "OTHER", assistantMessageID: "M2" },
    ]),
    true,
    "another session's rank-1 step cannot cover S",
  );
  assert.equal(
    needsFallback("S", [{ sessionID: "S", assistantMessageID: "bad id\n" }], []),
    true,
    "unsafe identity cannot be proven covered",
  );

  // Cleanup gating: a covered session is never marked unavailable.
  const avail = createFallbackAvailability();
  if (needsFallback("S", calls, rank1Both)) avail.markUnavailable("S");
  assert.deepEqual(avail.snapshot().unavailableSessions, []);
  avail.markAccepted("S", "M1");
  avail.markUnavailable("S");
  assert.deepEqual(avail.snapshot().unavailableSessions, []);
});

/** F4C-03-07 — 4096-key FIFO and 256-entry sorted, truncated session arrays. */
test("F4C-03-07: bounds — 4096 seen FIFO and 256 sorted sessions with truncated", () => {
  const avail = createFallbackAvailability();
  const sid = "ses_fifo";
  const key = (i: number) => `msg_${String(i).padStart(5, "0")}`;
  for (let i = 0; i < MAX_SEEN_ASSISTANT; i += 1) avail.markAccepted(sid, key(i));
  assert.equal(avail.seenCount(), MAX_SEEN_ASSISTANT);
  assert.equal(avail.hasSeen(sid, key(0)), true);
  avail.markAccepted(sid, "msg_last");
  assert.equal(avail.seenCount(), MAX_SEEN_ASSISTANT);
  assert.equal(avail.hasSeen(sid, key(0)), false, "oldest key evicted FIFO");
  assert.equal(avail.hasSeen(sid, key(1)), true);
  assert.equal(avail.hasSeen(sid, "msg_last"), true);

  const many = createFallbackAvailability();
  for (let i = 0; i < 300; i += 1) {
    const session = `ses_${String(i).padStart(3, "0")}`;
    many.markAccepted(session, `msg_${session}`);
  }
  const snap = many.snapshot();
  assert.equal(snap.availableSessions.length, MAX_SESSIONS);
  assert.deepEqual(snap.availableSessions, [...snap.availableSessions].sort());
  assert.equal(snap.availableSessions.includes("ses_000"), false);
  assert.equal(snap.availableSessions.includes("ses_299"), true);
  assert.equal(snap.truncated, true);

  const misses = createFallbackAvailability();
  for (let i = 0; i < 300; i += 1) misses.markUnavailable(`miss_${String(i).padStart(3, "0")}`);
  const missSnap = misses.snapshot();
  assert.equal(missSnap.unavailableSessions.length, MAX_SESSIONS);
  assert.deepEqual(missSnap.unavailableSessions, [...missSnap.unavailableSessions].sort());
  assert.equal(missSnap.truncated, true);
});

/** F4C-03-08 — length-prefixed keys keep different tuples distinct. */
test("F4C-03-08: (a:b,c) and (a,b:c) produce distinct, deterministic keys", () => {
  const first = fallbackKey("a:b", "c");
  const second = fallbackKey("a", "b:c");
  assert.notEqual(first, second);
  assert.equal(fallbackKey("a:b", "c"), first, "key is deterministic");
  assert.equal(fallbackKey("a", "b:c"), second);
  assert.ok(first.length < 64 && second.length < 64, "keys are bounded");

  const avail = createFallbackAvailability();
  avail.markAccepted("a:b", "c");
  assert.equal(avail.hasSeen("a:b", "c"), true);
  assert.equal(avail.hasSeen("a", "b:c"), false);
});

/** F4C-03-09 — no sentinel/path/error text enters a snapshot. */
test("F4C-03-09: privacy — unsafe strings never enter helper snapshots", () => {
  const avail = createFallbackAvailability();
  // These contain spaces, paths, punctuation or credentials and fail safeScalar.
  const unsafe = [
    "SENTINEL PROMPT",
    "/tmp/SENTINEL/secret.path",
    "SENTINEL_ERROR apiKey=leak",
    "file:///SENTINEL/path?token=x",
    "bad id\n",
  ];
  for (const value of unsafe) {
    avail.markAttempt(value);
    avail.markRejected(value);
    avail.markAccepted(value, value);
    avail.markUnavailable(value);
    avail.markContextFailure(value);
    assert.equal(avail.hasSeen(value, value), false, `unsafe value stored: ${value}`);
  }
  assert.equal(
    needsFallback(unsafe[0]!, [{ sessionID: unsafe[0]!, assistantMessageID: unsafe[0]! }], []),
    true,
  );

  // Safe-scalar sentinels are indistinguishable from IDs at the boundary: even
  // if accepted, only the ID token is retained — never the surrounding text.
  avail.markAccepted("SENTINEL_ID", "SENTINEL_MSG");
  const snapshot = avail.snapshot();
  assert.deepEqual(snapshot.availableSessions, ["SENTINEL_ID"]);
  const serialized = JSON.stringify(snapshot);
  for (const forbidden of ["/tmp", "apiKey", "file:", "token=", "PROMPT", "ERROR", " secret", "\n"]) {
    assert.ok(!serialized.includes(forbidden), `leaked: ${forbidden}`);
  }
});

/** F4C-03-10 — rank-2 acceptance after a miss resolves availability. */
test("F4C-03-10: successful later ingestion removes the session from unavailable", () => {
  const avail = createFallbackAvailability();
  avail.markUnavailable("ses_resolve");
  assert.deepEqual(avail.snapshot().unavailableSessions, ["ses_resolve"]);
  avail.markAccepted("ses_resolve", "msg_resolve");
  const snap = avail.snapshot();
  assert.deepEqual(snap.availableSessions, ["ses_resolve"]);
  assert.deepEqual(snap.unavailableSessions, []);
  assert.equal(avail.hasSeen("ses_resolve", "msg_resolve"), true);
});
