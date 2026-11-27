/**
 * Phase 4B Gate 4B-1 — F4A-P0-02 Rollup Classification Integrity.
 *
 * Frozen contract: only `mcp_resolved|mcp_probable|mcp_inferred|
 * mcp_unresolved` may contribute to an MCP rollup. The class filter runs
 * before dedupe, sourceClass is preserved verbatim, `unresolved` is a class
 * predicate (never a server-key predicate), and mcp_unresolved buckets are
 * capped at "low". Deterministic fixtures only; no content, no config, no
 * network and no dependencies.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  MCP_IDENTITY_CLASSES,
  isMcpIdentityClass,
  resolveMcpIdentity,
  rollupMcp,
  rollupMcpScoped,
  type Confidence,
  type IdentityClass,
  type McpIdentity,
  type McpRollupInput,
  type ScopedRollupInput,
} from "../src/mcp/index.ts";

const SENTINEL = "SENTINEL_p0_02_c3b7";

/** Structural identity fixture; no raw content is retained in rollups. */
function identity(
  sourceClass: IdentityClass,
  confidence: Confidence,
  serverKey: string | null = null,
): McpIdentity {
  return {
    identityKey: `${sourceClass}|${serverKey ?? "null"}|tool`,
    sourceClass,
    serverKey,
    rawServerName: serverKey,
    normalizedTool: "tool",
    resolution:
      sourceClass === "mcp_resolved"
        ? "resolved"
        : sourceClass === "mcp_unresolved"
          ? "unresolved"
          : "native",
    confidence,
    evidence: [SENTINEL],
    candidates: [],
    collision: false,
    reason: SENTINEL,
  };
}

function scoped(
  sessionID: string,
  callID: string,
  sourceClass: IdentityClass,
  allocated: number,
  confidence: Confidence = "high",
  serverKey: string | null = null,
): ScopedRollupInput {
  return {
    sessionID,
    callID,
    identity: identity(sourceClass, confidence, serverKey),
    allocated,
    eligible: true,
  };
}

function legacy(callID: string, sourceClass: IdentityClass, allocated: number, confidence: Confidence = "high", serverKey: string | null = null): McpRollupInput {
  return { callID, identity: identity(sourceClass, confidence, serverKey), allocated };
}

const NON_MCP_CLASSES = [
  "native",
  "native_subagent",
  "codemode_container",
  "custom_namespaced",
  "nested",
  "unknown_tool_failed",
  "unresolved",
] as const satisfies readonly IdentityClass[];

test("MCP_IDENTITY_CLASSES / isMcpIdentityClass expose exactly the four MCP classes", () => {
  assert.deepEqual([...MCP_IDENTITY_CLASSES], [
    "mcp_resolved",
    "mcp_probable",
    "mcp_inferred",
    "mcp_unresolved",
  ]);
  for (const value of MCP_IDENTITY_CLASSES) assert.equal(isMcpIdentityClass(value), true);
  for (const value of [...NON_MCP_CLASSES, "", "MCP_RESOLVED", null, undefined, 1]) {
    assert.equal(isMcpIdentityClass(value), false);
  }
});

test("F4A-P0-02-1 (original repro): native/high identity cannot become unresolved/high allocated:20", () => {
  const native = resolveMcpIdentity(
    { toolName: "shell", codemode: false },
    { toolList: [{ name: "shell" }] },
  );
  assert.equal(native.sourceClass, "native");
  assert.equal(native.confidence, "high");
  const rollup = rollupMcpScoped([
    { sessionID: "s", callID: "c", identity: native, allocated: 20, eligible: true },
  ]);
  assert.deepEqual(rollup, []);
});

test("F4A-P0-02-2: every non-MCP class is omitted by both rollups", () => {
  for (const sourceClass of NON_MCP_CLASSES) {
    assert.deepEqual(
      rollupMcpScoped([scoped("s", `c-${sourceClass}`, sourceClass, 20)]),
      [],
      `${sourceClass} must not contribute to the scoped rollup`,
    );
    assert.deepEqual(
      rollupMcp([legacy(`c-${sourceClass}`, sourceClass, 20)]),
      [],
      `${sourceClass} must not contribute to the legacy rollup`,
    );
  }
});

test("F4A-P0-02-3: mixed input yields exactly two MCP buckets, native absent", () => {
  const rollup = rollupMcpScoped([
    scoped("s", "native", "native", 20),
    scoped("s", "unresolved", "mcp_unresolved", 4, "low"),
    scoped("s", "resolved", "mcp_resolved", 12, "high", "github"),
  ]);
  assert.equal(rollup.length, 2);
  assert.deepEqual(rollup[0], {
    serverKey: "github",
    sourceClass: "mcp_resolved",
    allocated: 12,
    calls: 1,
    minConfidence: "high",
    unresolved: false,
  });
  assert.deepEqual(rollup[1], {
    serverKey: null,
    sourceClass: "mcp_unresolved",
    allocated: 4,
    calls: 1,
    minConfidence: "low",
    unresolved: true,
  });
  assert.ok(rollup.every((bucket) => isMcpIdentityClass(bucket.sourceClass)));
  assert.ok(rollup.every((bucket) => bucket.unresolved === (bucket.sourceClass === "mcp_unresolved")));
});

test("F4A-P0-02-4: a non-MCP row cannot consume a dedupe slot", () => {
  const scopedRollup = rollupMcpScoped([
    scoped("s", "shared", "native", 20),
    scoped("s", "shared", "mcp_resolved", 12, "high", "github"),
  ]);
  assert.deepEqual(scopedRollup, [
    {
      serverKey: "github",
      sourceClass: "mcp_resolved",
      allocated: 12,
      calls: 1,
      minConfidence: "high",
      unresolved: false,
    },
  ]);
  const legacyRollup = rollupMcp([
    legacy("shared", "native", 20),
    legacy("shared", "mcp_resolved", 12, "high", "github"),
  ]);
  assert.deepEqual(legacyRollup, [
    {
      serverKey: "github",
      sourceClass: "mcp_resolved",
      allocated: 12,
      calls: 1,
      minConfidence: "high",
      unresolved: false,
    },
  ]);
});

test("F4A-P0-02-5: mcp_unresolved confidence is capped at low (unresolved/high impossible)", () => {
  for (const confidence of ["high", "medium", "low"] as const) {
    const scopedRollup = rollupMcpScoped([scoped("s", `u-${confidence}`, "mcp_unresolved", 4, confidence)]);
    assert.equal(scopedRollup[0].minConfidence, "low", `${confidence} must cap to low`);
    assert.ok(!scopedRollup.some((bucket) => bucket.unresolved && bucket.minConfidence === "high"));
    const legacyRollup = rollupMcp([legacy(`u-${confidence}`, "mcp_unresolved", 4, confidence)]);
    assert.equal(legacyRollup[0].minConfidence, "low", `legacy ${confidence} must cap to low`);
    assert.ok(!legacyRollup.some((bucket) => bucket.unresolved && bucket.minConfidence === "high"));
  }
  // A "none" contributor stays at the ordinal minimum, below the cap.
  assert.equal(
    rollupMcpScoped([scoped("s", "u-none", "mcp_unresolved", 4, "none")])[0].minConfidence,
    "none",
  );
});

test("F4A-P0-02-6: malformed identities fail closed", () => {
  const malformed = [
    { ...scoped("s", "null-identity", "mcp_resolved", 20), identity: null },
    { ...scoped("s", "no-class", "mcp_resolved", 20), identity: { ...identity("mcp_resolved", "high", "github"), sourceClass: undefined } },
    scoped("s", "resolved-no-server", "mcp_resolved", 20, "high", null),
  ] as unknown as ScopedRollupInput[];
  assert.deepEqual(rollupMcpScoped(malformed), []);

  const legacyMalformed = [
    { ...legacy("null-identity", "mcp_resolved", 20), identity: null },
    { ...legacy("no-class", "mcp_resolved", 20), identity: { ...identity("mcp_resolved", "high", "github"), sourceClass: undefined } },
    legacy("resolved-no-server", "mcp_resolved", 20, "high", null),
  ] as unknown as McpRollupInput[];
  assert.deepEqual(rollupMcp(legacyMalformed), []);
});

test("F4A-P0-02-7: reversed inputs produce byte-identical rollups", () => {
  const inputs: ScopedRollupInput[] = [
    scoped("s", "native", "native", 20),
    scoped("s", "u1", "mcp_unresolved", 4, "low"),
    scoped("s", "r1", "mcp_resolved", 12, "high", "github"),
    scoped("s2", "u2", "mcp_unresolved", 2, "medium"),
    scoped("s2", "r2", "mcp_probable", 3, "medium", "linear"),
    scoped("s2", "r3", "mcp_inferred", 1, "low", "atlas"),
  ];
  const forward = rollupMcpScoped(inputs);
  const reversed = rollupMcpScoped([...inputs].reverse());
  assert.deepEqual(forward, reversed);
  assert.equal(JSON.stringify(forward), JSON.stringify(reversed));

  const legacyInputs: McpRollupInput[] = inputs.map((row) => ({
    callID: row.callID,
    identity: row.identity,
    allocated: row.allocated,
  }));
  const legacyForward = rollupMcp(legacyInputs);
  const legacyReversed = rollupMcp([...legacyInputs].reverse());
  assert.deepEqual(legacyForward, legacyReversed);
  assert.equal(JSON.stringify(legacyForward), JSON.stringify(legacyReversed));
});

test("F4A-P0-02-8: rollup output contains no content sentinel", () => {
  const rollup = rollupMcpScoped([
    scoped("s", "u", "mcp_unresolved", 4, "low"),
    scoped("s", "r", "mcp_resolved", 12, "high", "github"),
  ]);
  assert.ok(!JSON.stringify(rollup).includes(SENTINEL));
});
