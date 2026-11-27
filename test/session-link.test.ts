/**
 * Phase 3E Gate 0 (SA-02/SA-06) — derived session linkage projection tests.
 *
 * Unit only. Covers all four pinned linkage bases, fail-closed behavior and
 * a privacy sentinel scan. Linkage is derived metadata only: these tests
 * assert no token fields, descriptions, prompts, errors, paths or config are
 * ever returned. No deps, no config, no runtime claims.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  projectSessionLink,
  type SessionLinkRecord,
} from "../src/report/session-link.ts";

// Contains spaces and a path so it is also an UNSAFE id string; a
// safe-looking sentinel would be indistinguishable from a real branded ID.
const SENTINEL = "NEVER_REVEAL session-link /home/kd 4d7";

function withSentinels(data: Record<string, unknown>): Record<string, unknown> {
  return {
    ...data,
    description: SENTINEL,
    prompt: SENTINEL,
    error: { message: SENTINEL },
    title: SENTINEL,
    command: `printf ${SENTINEL}`,
    location: { directory: `/home/kd/${SENTINEL}` },
    options: { headers: { Authorization: `Bearer ${SENTINEL}` }, namespace: SENTINEL },
  };
}

function assertNoSentinel(record: SessionLinkRecord, label: string): void {
  assert.ok(!JSON.stringify(record).includes(SENTINEL), `${label}: sentinel retained`);
  assert.deepEqual(Object.keys(record).sort(), [
    "at", "basis", "childSessionID", "confidence", "parentSessionID",
  ]);
}

test("session_created_parentID: child sessionID + parentID from event data", () => {
  const record = projectSessionLink(
    { type: "session.created", data: withSentinels({ sessionID: "ses_child_1", parentID: "ses_parent_1" }) },
    "session_created_parentID",
    100,
  );
  assert.deepEqual(record, {
    childSessionID: "ses_child_1",
    parentSessionID: "ses_parent_1",
    basis: "session_created_parentID",
    confidence: "high",
    at: 100,
  });
  assertNoSentinel(record!, "session.created");
});

test("idle_background: parent sessionID + childSessionID from experimental.idle probe", () => {
  const record = projectSessionLink(
    withSentinels({ sessionID: "ses_parent_2", childSessionID: "ses_child_2", kind: "subagent" }),
    "idle_background",
    200,
  );
  assert.deepEqual(record, {
    childSessionID: "ses_child_2",
    parentSessionID: "ses_parent_2",
    basis: "idle_background",
    confidence: "medium",
    at: 200,
  });
  assertNoSentinel(record!, "idle");
});

test("job_childSessionID: durable JobSubagent childSessionID", () => {
  const record = projectSessionLink(
    withSentinels({ sessionID: "ses_parent_3", childSessionID: "ses_child_3", kind: "subagent" }),
    "job_childSessionID",
    300,
  );
  assert.deepEqual(record, {
    childSessionID: "ses_child_3",
    parentSessionID: "ses_parent_3",
    basis: "job_childSessionID",
    confidence: "high",
    at: 300,
  });
  assertNoSentinel(record!, "job");
});

test("job_childSessionID: nested info shape is read without touching description", () => {
  const record = projectSessionLink(
    withSentinels({ info: { sessionID: "ses_parent_4", childSessionID: "ses_child_4" } }),
    "job_childSessionID",
    310,
  );
  assert.equal(record?.childSessionID, "ses_child_4");
  assert.equal(record?.parentSessionID, "ses_parent_4");
  assertNoSentinel(record!, "job nested");
});

test("fork_boundary: requires a boundary marker, yields a separate low-confidence reference", () => {
  const withBoundary = projectSessionLink(
    { data: withSentinels({ sessionID: "ses_fork_5", parentID: "ses_origin_5", boundary: { type: "before" } }) },
    "fork_boundary",
    400,
  );
  assert.deepEqual(withBoundary, {
    childSessionID: "ses_fork_5",
    parentSessionID: "ses_origin_5",
    basis: "fork_boundary",
    confidence: "low",
    at: 400,
  });
  assertNoSentinel(withBoundary!, "fork");

  const noBoundary = projectSessionLink(
    { sessionID: "ses_fork_5", parentID: "ses_origin_5" },
    "fork_boundary",
    400,
  );
  assert.equal(noBoundary, null, "a fork link without a boundary marker fails closed");
});

test("collision: identical child and parent IDs fail closed (no self-link)", () => {
  assert.equal(
    projectSessionLink({ sessionID: "ses_same", parentID: "ses_same" }, "session_created_parentID", 1),
    null,
  );
  assert.equal(
    projectSessionLink({ sessionID: "ses_same", childSessionID: "ses_same" }, "idle_background", 1),
    null,
  );
});

test("missing required IDs fail closed for every basis", () => {
  const bases: SessionLinkRecord["basis"][] = [
    "session_created_parentID", "idle_background", "job_childSessionID", "fork_boundary",
  ];
  for (const basis of bases) {
    assert.equal(projectSessionLink({}, basis, 1), null, `${basis}: empty input`);
    assert.equal(projectSessionLink(null, basis, 1), null, `${basis}: null input`);
    assert.equal(projectSessionLink("not-an-object", basis, 1), null, `${basis}: scalar input`);
  }
  // One of the two required IDs present is still a miss.
  assert.equal(projectSessionLink({ sessionID: "ses_child" }, "session_created_parentID", 1), null);
  assert.equal(projectSessionLink({ parentID: "ses_parent" }, "session_created_parentID", 1), null);
  assert.equal(projectSessionLink({ sessionID: "ses_parent" }, "idle_background", 1), null);
});

test("late/invalid link: non-finite or negative timestamps fail closed", () => {
  const input = { sessionID: "ses_child_6", parentID: "ses_parent_6" };
  assert.equal(projectSessionLink(input, "session_created_parentID", Number.NaN), null);
  assert.equal(projectSessionLink(input, "session_created_parentID", Number.POSITIVE_INFINITY), null);
  assert.equal(projectSessionLink(input, "session_created_parentID", -1), null);
  assert.equal(projectSessionLink(input, "session_created_parentID", "100" as unknown as number), null);
  // A valid, finite link still projects.
  assert.ok(projectSessionLink(input, "session_created_parentID", 0));
});

test("privacy sentinels in ID fields fail closed", () => {
  assert.equal(
    projectSessionLink({ sessionID: SENTINEL, parentID: "ses_parent" }, "session_created_parentID", 1),
    null,
  );
  assert.equal(
    projectSessionLink({ sessionID: "ses_parent", childSessionID: `/home/kd/${SENTINEL}` }, "idle_background", 1),
    null,
  );
  assert.equal(
    projectSessionLink({ sessionID: "ses_parent", childSessionID: { value: SENTINEL } }, "job_childSessionID", 1),
    null,
  );
});

test("unknown basis fails closed", () => {
  assert.equal(
    projectSessionLink({ sessionID: "a", parentID: "b" }, "bogus" as SessionLinkRecord["basis"], 1),
    null,
  );
  // Prototype keys must not satisfy the allowlist check.
  assert.equal(
    projectSessionLink({ sessionID: "a", parentID: "b" }, "toString" as SessionLinkRecord["basis"], 1),
    null,
  );
});

test("derived link contains no token fields", () => {
  const record = projectSessionLink(
    { sessionID: "ses_child_7", parentID: "ses_parent_7", allocated: 999, tokens: { output: 42 } },
    "session_created_parentID",
    500,
  );
  assert.ok(record !== null);
  assert.ok(!("allocated" in record) && !("tokens" in record));
  assert.equal(Object.keys(record).length, 5);
});
