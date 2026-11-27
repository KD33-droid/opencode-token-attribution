/**
 * Phase 3E Gate 0 — lazy MCP registry snapshot tests.
 *
 * Unit only; injected loaders and deterministic ordinals. No deps, no config,
 * no runtime claims. `refreshedAt` is asserted to be an ordinal, never a clock.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  createRegistrySnapshot,
  resolveMcpIdentity,
  type RegistrySnapshot,
} from "../src/mcp/index.ts";

const SENTINEL = "SENTINEL_registry_secret_9f31";

test("empty initial snapshot: stable, ordinal zero, loaders not called", () => {
  let toolCalls = 0;
  let mcpCalls = 0;
  const registry = createRegistrySnapshot({
    toolList: async () => {
      toolCalls += 1;
      return [];
    },
    mcpList: async () => {
      mcpCalls += 1;
      return null;
    },
  });
  const initial = registry.snapshot();
  assert.deepEqual(initial, { toolList: [], mcpList: null, refreshedAt: 0 });
  assert.equal(toolCalls, 0);
  assert.equal(mcpCalls, 0);
  assert.ok(initial.refreshedAt < 1_000_000, "refreshedAt is an ordinal, not a clock");
  assert.equal(registry.snapshot(), initial, "snapshot() is idempotent");
});

test("setInitial installs a projected setup snapshot; refresh advances the ordinal", async () => {
  const registry = createRegistrySnapshot({
    toolList: async () => [],
    mcpList: async () => null,
  });
  registry.setInitial({
    toolList: [{ id: "alpha_ping", name: "ping", options: { namespace: "alpha", junk: SENTINEL } }],
    mcpList: { data: [{ name: "alpha", status: "pending" }] },
    refreshedAt: 0,
  });
  assert.deepEqual(registry.snapshot(), {
    toolList: [{ id: "alpha_ping", name: "ping", options: { namespace: "alpha" } }],
    mcpList: { data: [{ name: "alpha", status: "pending" }] },
    refreshedAt: 0,
  });
  const next = await registry.refresh();
  assert.equal(next.refreshedAt, 1);
  assert.equal(registry.snapshot(), next);
});

test("setInitial with a nonzero ordinal keeps refresh monotonic", async () => {
  const registry = createRegistrySnapshot({
    toolList: async () => [],
    mcpList: async () => null,
  });
  registry.setInitial({ toolList: [], mcpList: null, refreshedAt: 5 });
  assert.equal(registry.snapshot().refreshedAt, 5);
  assert.equal((await registry.refresh()).refreshedAt, 6);
});

test("refresh after late connect supplies effective-id and server entries end to end", async () => {
  let connected = false;
  const registry = createRegistrySnapshot({
    toolList: async () =>
      connected ? [{ name: "ping", id: "alpha_ping", options: { namespace: "alpha" } }] : [],
    mcpList: async () =>
      connected ? { data: [{ name: "alpha", status: "connected" }] } : null,
  });
  assert.equal(registry.snapshot().toolList.length, 0);
  assert.equal(registry.snapshot().mcpList, null);

  connected = true;
  const first = await registry.refresh();
  assert.equal(first.refreshedAt, 1);
  assert.equal(first.toolList.length, 1);
  assert.equal(first.mcpList?.data?.length, 1);

  const identity = resolveMcpIdentity(
    { toolName: "alpha_ping", namespaceRaw: "alpha", codemode: false },
    { toolList: first.toolList, mcpList: first.mcpList },
  );
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.serverKey, "alpha");
  assert.equal(identity.normalizedTool, "ping");

  // Integration refreshes again before finalization; ordinal grows, data stays.
  const second = await registry.refresh();
  assert.equal(second.refreshedAt, 2);
  assert.equal(second.toolList.length, 1);
  assert.equal(second.mcpList?.data?.length, 1);
  assert.equal(first.refreshedAt, 1, "earlier snapshot is not mutated");
});

test("mcp list failure (rejection) becomes null; tool list still refreshes", async () => {
  const registry = createRegistrySnapshot({
    toolList: async () => [{ name: "shell" }],
    mcpList: async () => {
      throw new Error(SENTINEL);
    },
  });
  const snapshot = await registry.refresh();
  assert.equal(snapshot.mcpList, null);
  assert.deepEqual(snapshot.toolList, [{ name: "shell" }]);
  assert.ok(!JSON.stringify(snapshot).includes(SENTINEL), "error body never retained");
  const identity = resolveMcpIdentity(
    { toolName: "alpha_ping", namespaceRaw: "alpha", codemode: false },
    { toolList: snapshot.toolList, mcpList: snapshot.mcpList },
  );
  assert.equal(identity.reason, "mcp_list_unavailable");
  assert.equal(identity.serverKey, null);
});

test("synchronous loader throws are contained as unavailable registries", async () => {
  const registry = createRegistrySnapshot({
    toolList: () => {
      throw new Error(SENTINEL);
    },
    mcpList: () => {
      throw new Error(SENTINEL);
    },
  });
  const snapshot = await registry.refresh();
  assert.deepEqual(snapshot, { toolList: [], mcpList: null, refreshedAt: 1 });
  assert.ok(!JSON.stringify(snapshot).includes(SENTINEL));
});

test("mcp list without a data array is unavailable, not an empty list", async () => {
  const registry = createRegistrySnapshot({
    toolList: async () => [],
    mcpList: async () => ({}),
  });
  const snapshot = await registry.refresh();
  assert.equal(snapshot.mcpList, null);
  assert.equal(snapshot.refreshedAt, 1);
});

test("no prompt/result/error/config/content fields are retained", async () => {
  const registry = createRegistrySnapshot({
    toolList: async () => [
      {
        name: "ping",
        id: "alpha_ping",
        description: SENTINEL,
        input: { prompt: SENTINEL },
        result: SENTINEL,
        error: { message: SENTINEL },
        options: { namespace: "alpha", prompt: SENTINEL, command: SENTINEL },
      },
    ],
    mcpList: async () => ({
      location: { directory: SENTINEL },
      data: [
        {
          name: "alpha",
          status: "connected",
          title: SENTINEL,
          error: SENTINEL,
          prompt: SENTINEL,
          result: SENTINEL,
          config: {
            command: SENTINEL,
            environment: { KEY: SENTINEL },
            headers: { Authorization: SENTINEL },
          },
        },
      ],
    }),
  });
  const snapshot = await registry.refresh();
  const text = JSON.stringify(snapshot);
  assert.ok(!text.includes(SENTINEL), `content retained: ${text}`);
  for (const key of [
    "description",
    "input",
    "result",
    "error",
    "prompt",
    "title",
    "config",
    "command",
    "environment",
    "headers",
    "location",
    "message",
  ]) {
    assert.ok(!text.includes(`"${key}"`), `content field retained: ${key}`);
  }
  assert.deepEqual(snapshot.toolList, [
    { id: "alpha_ping", name: "ping", options: { namespace: "alpha" } },
  ]);
  assert.deepEqual(snapshot.mcpList, { data: [{ name: "alpha", status: "connected" }] });
});

test("unsafe names and malformed entries are dropped, not propagated", async () => {
  const unsafe = `bad ${SENTINEL} name!`;
  const registry = createRegistrySnapshot({
    toolList: async () => [
      { name: unsafe, id: unsafe },
      { name: "ok" },
      "not-an-entry",
      null,
    ],
    mcpList: async () => ({
      data: [{ name: unsafe }, { name: "alpha" }, "not-an-entry"],
    }),
  });
  const snapshot = await registry.refresh();
  assert.deepEqual(snapshot.toolList, [{ name: "ok" }]);
  assert.deepEqual(snapshot.mcpList, { data: [{ name: "alpha" }] });
  assert.ok(!JSON.stringify(snapshot).includes(SENTINEL));
});

test("snapshots are frozen and earlier snapshots survive a later refresh", async () => {
  const registry = createRegistrySnapshot({
    toolList: async () => [{ name: "shell" }],
    mcpList: async () => ({ data: [] }),
  });
  const first: RegistrySnapshot = registry.snapshot();
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.toolList), true);
  await registry.refresh();
  assert.equal(registry.snapshot(), registry.snapshot());
  assert.equal(first.refreshedAt, 0);
  assert.equal(first.toolList.length, 0);
});
