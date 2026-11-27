/**
 * Phase 3E Gate 0 (SA-05) — session-scoped MCP rollup unit tests.
 *
 * Deterministic fixtures only; no deps, no config, no runtime claims.
 * The regressions below prove a parent and a child session that reuse the
 * same native callID neither collapse into one call nor pool their tokens.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  rollupMcpScoped,
  type ScopedRollupInput,
} from "../src/mcp/rollup-scoped.ts";
import type { Confidence, McpIdentity } from "../src/mcp/types.ts";

const SENTINEL = "SENTINEL_phase3e_scoped_9f1a";

function identity(
  serverKey: string | null,
  confidence: Confidence = "high",
  sourceClass: McpIdentity["sourceClass"] = serverKey === null ? "mcp_unresolved" : "mcp_resolved",
): McpIdentity {
  return {
    identityKey: `${serverKey ?? "null"}|tool`,
    sourceClass,
    serverKey,
    rawServerName: serverKey,
    normalizedTool: "tool",
    resolution: serverKey === null ? "unresolved" : "resolved",
    confidence,
    evidence: [],
    candidates: [],
    collision: false,
    reason: SENTINEL,
  };
}

function row(
  sessionID: string,
  callID: string,
  serverKey: string | null,
  allocated: number,
  eligible = true,
  confidence: Confidence = "high",
): ScopedRollupInput {
  return { sessionID, callID, identity: identity(serverKey, confidence), allocated, eligible };
}

test("scoped rollup: dedupes by (sessionID, callID), first eligible row wins", () => {
  const rollup = rollupMcpScoped([
    row("ses_parent", "shared", "github", 12),
    row("ses_parent", "shared", "github", 99),
  ]);
  assert.deepEqual(rollup, [
    { serverKey: "github", sourceClass: "mcp_resolved", allocated: 12, calls: 1, minConfidence: "high", unresolved: false },
  ]);
});

test("REGRESSION: parent and child with the same callID on different servers do not collapse", () => {
  const rollup = rollupMcpScoped([
    row("ses_parent", "call_shared", "github", 10),
    row("ses_child", "call_shared", "linear", 7),
  ]);
  // Two distinct buckets: the bare callID must not be a dedupe key.
  assert.equal(rollup.length, 2);
  assert.deepEqual(rollup[0], {
    serverKey: "github", sourceClass: "mcp_resolved", allocated: 10, calls: 1, minConfidence: "high", unresolved: false,
  });
  assert.deepEqual(rollup[1], {
    serverKey: "linear", sourceClass: "mcp_resolved", allocated: 7, calls: 1, minConfidence: "high", unresolved: false,
  });
  // Tokens are kept separate, never combined into one bucket.
  assert.equal(rollup.reduce((sum, bucket) => sum + bucket.allocated, 0), 17);
  assert.equal(rollup.reduce((sum, bucket) => sum + bucket.calls, 0), 2);
});

test("REGRESSION: parent and child with the same callID on one server count twice, no token pooling loss", () => {
  const rollup = rollupMcpScoped([
    row("ses_parent", "call_shared", "github", 10, true, "high"),
    row("ses_child", "call_shared", "github", 7, true, "low"),
  ]);
  assert.equal(rollup.length, 1);
  assert.equal(rollup[0].calls, 2, "both session-scoped calls must be counted");
  assert.equal(rollup[0].allocated, 17, "both allocations must be retained");
  assert.equal(rollup[0].minConfidence, "low", "ordinal minimum across both sessions");
});

test("eligible:false rows are excluded from both call counts and token totals", () => {
  const rollup = rollupMcpScoped([
    row("ses_parent", "outer", "github", 10, true),
    row("ses_parent", "nested", "github", 999, false),
    row("ses_parent", "nested2", null, 5, false),
  ]);
  assert.equal(rollup.length, 1);
  assert.equal(rollup[0].calls, 1);
  assert.equal(rollup[0].allocated, 10);
  assert.equal(rollup[0].serverKey, "github");
});

test("unresolved (serverKey:null) identities form a first-class bucket", () => {
  const rollup = rollupMcpScoped([
    row("ses_parent", "a", "github", 1),
    row("ses_parent", "b", null, 3, true, "low"),
    row("ses_child", "c", null, 4, true, "none"),
  ]);
  assert.equal(rollup.length, 2);
  assert.deepEqual(rollup[1], {
    serverKey: null, sourceClass: "mcp_unresolved", allocated: 7, calls: 2, minConfidence: "none", unresolved: true,
  });
});

test("deterministic sort: resolved servers ascending, unresolved bucket last, input order independent", () => {
  const inputs = [
    row("s1", "z", null, 1),
    row("s1", "y", "zeta", 1),
    row("s1", "x", "alpha", 1),
    row("s1", "w", "beta", 1),
  ];
  const forward = rollupMcpScoped(inputs);
  const reversed = rollupMcpScoped([...inputs].reverse());
  assert.deepEqual(forward.map((b) => b.serverKey), ["alpha", "beta", "zeta", null]);
  assert.deepEqual(forward, reversed);
});

test("minConfidence is the ordinal minimum across contributing sessions", () => {
  const rollup = rollupMcpScoped([
    row("s1", "a", "github", 1, true, "high"),
    row("s2", "b", "github", 1, true, "medium"),
    row("s3", "c", "github", 1, true, "low"),
  ]);
  assert.equal(rollup[0].minConfidence, "low");
  assert.equal(rollup[0].calls, 3);
  assert.equal(rollup[0].allocated, 3);
});

test("malformed rows and non-finite allocations fail closed", () => {
  const bad = [
    null,
    "not-a-row",
    { ...row("s1", "a", "github", 1), sessionID: "" },
    { ...row("s1", "b", "github", 1), callID: "" },
    row("s1", "c", "github", Number.NaN),
  ] as unknown as ScopedRollupInput[];
  const rollup = rollupMcpScoped(bad);
  assert.equal(rollup.length, 1);
  assert.equal(rollup[0].calls, 1);
  assert.equal(rollup[0].allocated, 0, "non-finite allocation contributes zero");
});

test("prototype-like confidence values fail closed to 'none'", () => {
  const unsafe = { ...row("s1", "a", "github", 1), identity: identity("github") };
  unsafe.identity = { ...unsafe.identity, confidence: "toString" as Confidence };
  const rollup = rollupMcpScoped([unsafe]);
  assert.equal(rollup[0].minConfidence, "none");
});

test("rollup output carries no identity content or sentinel", () => {
  const rollup = rollupMcpScoped([row("s1", "a", "github", 1)]);
  assert.ok(!JSON.stringify(rollup).includes(SENTINEL));
});

test("scoped rollup: empty input yields no buckets", () => {
  assert.deepEqual(rollupMcpScoped([]), []);
});
