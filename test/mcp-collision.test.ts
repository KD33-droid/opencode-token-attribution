/**
 * Phase 3D Stage 3D-B — collision handling, unresolved bucket and rollup tests.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveMcpIdentity,
  rollupMcp,
  type McpCallContext,
  type McpIdentity,
  type McpRollupInput,
} from "../src/mcp/index.ts";

function call(overrides: Partial<McpCallContext> = {}): McpCallContext {
  return { toolName: "my_server_run", codemode: false, ...overrides };
}

function server(name: string): Record<string, unknown> {
  return { name, status: "connected" };
}

const COLLISION_SERVERS = [server("my.server"), server("my_server")];

test("collision: two servers normalize to the same prefix with no namespace", () => {
  const identity = resolveMcpIdentity(call(), { mcpList: { data: COLLISION_SERVERS } });
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.resolution, "unresolved");
  assert.equal(identity.confidence, "none");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.rawServerName, null);
  assert.equal(identity.collision, true);
  assert.equal(identity.reason, "mcp_collision");
  assert.deepEqual(identity.candidates, ["my.server", "my_server"]);
  assert.ok(identity.identityKey.includes("my.server"));
  assert.ok(identity.identityKey.includes("my_server"));
  assert.ok(!identity.identityKey.endsWith("|run"), "collision must not pick a winner");
});

test("collision: namespace matches both normalized forms", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "my.server" }), {
    mcpList: { data: COLLISION_SERVERS },
  });
  assert.equal(identity.collision, true);
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.serverKey, null);
  assert.deepEqual(identity.candidates, ["my.server", "my_server"]);
});

test("candidate set is sorted and stable regardless of snapshot order", () => {
  const names = ["a.server", "a:server", "a_server"];
  const forward = resolveMcpIdentity(call({ toolName: "a_server_run" }), {
    mcpList: { data: names.map((name) => server(name)) },
  });
  const reverse = resolveMcpIdentity(call({ toolName: "a_server_run" }), {
    mcpList: { data: [...names].reverse().map((name) => server(name)) },
  });
  assert.deepEqual(forward.candidates, ["a.server", "a:server", "a_server"]);
  assert.deepEqual(forward.candidates, reverse.candidates);
  assert.equal(forward.identityKey, reverse.identityKey);
  assert.equal(forward.collision, true);
});

test("unique namespace disambiguates a colliding prefix", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "my_server" }), {
    mcpList: { data: COLLISION_SERVERS },
  });
  assert.equal(identity.collision, true);
});

test("effective-id entries sharing a bare name keep both tools; collision has no winner", () => {
  const identity = resolveMcpIdentity(call({ toolName: "ping", namespaceRaw: "my.server" }), {
    mcpList: { data: COLLISION_SERVERS },
    toolList: [
      { name: "ping", id: "my.server_ping", options: { namespace: "my.server" } },
      { name: "ping", id: "my_server_ping", options: { namespace: "my_server" } },
    ],
  });
  assert.equal(identity.collision, true);
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.serverKey, null);
  assert.deepEqual(identity.candidates, ["my.server", "my_server"]);
  assert.ok(!identity.identityKey.endsWith("|ping"), "no winner from normalized or effective names");
});

test("two forms of one server are not a collision", () => {
  const identity = resolveMcpIdentity(call(), {
    mcpList: { data: [server("my.server")] },
  });
  assert.equal(identity.sourceClass, "mcp_inferred");
  assert.equal(identity.collision, false);
  assert.deepEqual(identity.candidates, []);
  assert.equal(identity.serverKey, "my.server");
});

function resolvedIdentity(serverName: string, tool: string, confidence: "high" | "medium" | "low"): McpIdentity {
  return {
    identityKey: `${serverName}|${tool}`,
    sourceClass: confidence === "low" ? "mcp_inferred" : confidence === "medium" ? "mcp_probable" : "mcp_resolved",
    serverKey: serverName,
    rawServerName: serverName,
    normalizedTool: tool,
    resolution: confidence === "low" ? "inferred" : confidence === "medium" ? "probable" : "resolved",
    confidence,
    evidence: [],
    candidates: [],
    collision: false,
  };
}

function unresolvedIdentity(confidence: "high" | "medium" | "low" | "none"): McpIdentity {
  return {
    identityKey: "mcp_unresolved|run|mcp_collision",
    sourceClass: "mcp_unresolved",
    serverKey: null,
    rawServerName: null,
    normalizedTool: "run",
    resolution: "unresolved",
    confidence,
    evidence: [],
    candidates: ["my.server", "my_server"],
    collision: true,
  };
}

test("rollup: groups by server, counts each call once, sums allocated", () => {
  const inputs: McpRollupInput[] = [
    { identity: resolvedIdentity("github", "create_issue", "high"), allocated: 12, callID: "c1" },
    { identity: resolvedIdentity("github", "edit_issue", "medium"), allocated: 8, callID: "c2" },
    { identity: resolvedIdentity("linear", "create_issue", "high"), allocated: 5, callID: "c3" },
    { identity: unresolvedIdentity("low"), allocated: 7, callID: "c4" },
    { identity: resolvedIdentity("github", "create_issue", "high"), allocated: 99, callID: "c1" },
  ];
  const rollup = rollupMcp(inputs);
  assert.deepEqual(rollup, [
    { serverKey: "github", sourceClass: "mcp_resolved", allocated: 20, calls: 2, minConfidence: "medium", unresolved: false },
    { serverKey: "linear", sourceClass: "mcp_resolved", allocated: 5, calls: 1, minConfidence: "high", unresolved: false },
    { serverKey: null, sourceClass: "mcp_unresolved", allocated: 7, calls: 1, minConfidence: "low", unresolved: true },
  ]);
});

test("rollup: only the mcp_unresolved collision row contributes (nested/native excluded)", () => {
  const collision = resolveMcpIdentity(call(), { mcpList: { data: COLLISION_SERVERS } });
  const rollup = rollupMcp([{ identity: collision, allocated: 4, callID: "a" }]);
  assert.equal(rollup.length, 1);
  assert.deepEqual(rollup[0], {
    serverKey: null,
    sourceClass: "mcp_unresolved",
    allocated: 4,
    calls: 1,
    minConfidence: "none",
    unresolved: true,
  });
});

test("rollup: resolved bucket never absorbs an unresolved call", () => {
  const rollup = rollupMcp([
    { identity: resolvedIdentity("github", "create_issue", "high"), allocated: 1, callID: "a" },
    { identity: unresolvedIdentity("none"), allocated: 1, callID: "b" },
  ]);
  assert.equal(rollup.length, 2);
  assert.equal(rollup[0].serverKey, "github");
  assert.equal(rollup[0].unresolved, false);
  assert.equal(rollup[1].serverKey, null);
  assert.equal(rollup[1].unresolved, true);
});

test("rollup: empty input yields no buckets", () => {
  assert.deepEqual(rollupMcp([]), []);
});

test("rollup: non-finite allocations contribute zero but still count a call", () => {
  const rollup = rollupMcp([
    { identity: resolvedIdentity("github", "create_issue", "high"), allocated: Number.POSITIVE_INFINITY, callID: "a" },
  ]);
  assert.equal(rollup[0].allocated, 0);
  assert.equal(rollup[0].calls, 1);
});

test("rollup: minConfidence is the ordinal minimum across contributors", () => {
  const rollup = rollupMcp([
    { identity: resolvedIdentity("github", "a", "high"), allocated: 1, callID: "a" },
    { identity: resolvedIdentity("github", "b", "low"), allocated: 1, callID: "b" },
    { identity: resolvedIdentity("github", "c", "medium"), allocated: 1, callID: "c" },
  ]);
  assert.equal(rollup[0].minConfidence, "low");
  assert.equal(rollup[0].calls, 3);
  assert.equal(rollup[0].allocated, 3);
});
