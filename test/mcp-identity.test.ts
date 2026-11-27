/**
 * Phase 3D Stage 3D-B — MCP identity ladder / classification tests.
 *
 * Unit only; deterministic fixtures. No deps, no config, no runtime claims.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  normalize,
  resolveMcpIdentity,
  type McpCallContext,
  type McpIdentity,
  type McpResolverOptions,
} from "../src/mcp/index.ts";

const SENTINEL = "SENTINEL_mcp_secret_7b2c";

function call(overrides: Partial<McpCallContext> = {}): McpCallContext {
  return { toolName: "github_create_issue", codemode: false, ...overrides };
}

function toolEntry(name: string, namespace?: string): Record<string, unknown> {
  return namespace === undefined ? { name, description: SENTINEL } : { name, options: { namespace }, description: SENTINEL };
}

function server(name: string, status = "connected"): Record<string, unknown> {
  return { name, status, title: SENTINEL, error: SENTINEL };
}

function assertNoSentinel(identity: McpIdentity, label: string): void {
  const text = JSON.stringify(identity);
  assert.ok(!text.includes(SENTINEL), `${label}: sentinel retained: ${text}`);
}

test("normalization replaces all non [A-Za-z0-9_-] chars including dots", () => {
  assert.equal(normalize("my.server/v2"), "my_server_v2");
  assert.equal(normalize("github"), "github");
  assert.equal(normalize("a b.c:d"), "a_b_c_d");
});

test("L0 resolved: namespace + unique server + unique tool-list entry", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "github_create_issue", namespaceRaw: "github" }),
    {
      mcpList: { data: [server("github")] },
      toolList: [toolEntry("github_create_issue", "github")],
    },
  );
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.resolution, "resolved");
  assert.equal(identity.confidence, "high");
  assert.equal(identity.serverKey, "github");
  assert.equal(identity.rawServerName, "github");
  assert.equal(identity.normalizedTool, "create_issue");
  assert.equal(identity.identityKey, "github|create_issue");
  assert.deepEqual(identity.candidates, []);
  assert.equal(identity.collision, false);
  assert.ok(identity.evidence.includes("namespace_match"));
  assert.ok(identity.evidence.includes("tool_list_unique"));
  assertNoSentinel(identity, "L0");
});

test("L0 keeps BOTH effective (normalized) and exposed (raw) server forms", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "my_server_run", namespaceRaw: "my.server" }),
    {
      mcpList: { data: [server("my.server")] },
      toolList: [toolEntry("my_server_run", "my.server")],
    },
  );
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.rawServerName, "my.server");
  assert.equal(identity.normalizedTool, "run");
  assert.equal(identity.identityKey, "my.server|run");
  assert.equal(identity.confidence, "high");
  assertNoSentinel(identity, "raw form");
});

test("bare-name tool-list entry still confirms L0 unchanged", () => {
  const identity = resolveMcpIdentity(call({ toolName: "linear_list_issues", namespaceRaw: "linear" }), {
    mcpList: { data: [server("linear")] },
    toolList: [toolEntry("linear_list_issues", "linear")],
  });
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.serverKey, "linear");
  assert.equal(identity.normalizedTool, "list_issues");
  assert.equal(identity.identityKey, "linear|list_issues");
});

test("effective-id tool-list entry matches a bare-name hook (L0)", () => {
  const identity = resolveMcpIdentity(call({ toolName: "ping", namespaceRaw: "alpha" }), {
    mcpList: { data: [server("alpha")] },
    toolList: [{ name: "ping", id: "alpha_ping", options: { namespace: "alpha" }, description: SENTINEL }],
  });
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.resolution, "resolved");
  assert.equal(identity.confidence, "high");
  assert.equal(identity.serverKey, "alpha");
  assert.equal(identity.normalizedTool, "ping");
  assert.equal(identity.identityKey, "alpha|ping");
  assert.ok(identity.evidence.includes("tool_list_unique"));
  assertNoSentinel(identity, "effective-id bare-name hook");
});

test("effective-id tool-list entry matches an effective-name hook (L0)", () => {
  const identity = resolveMcpIdentity(call({ toolName: "alpha_ping", namespaceRaw: "alpha" }), {
    mcpList: { data: [server("alpha")] },
    toolList: [{ name: "ping", id: "alpha_ping", options: { namespace: "alpha" } }],
  });
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.serverKey, "alpha");
  assert.equal(identity.normalizedTool, "ping");
  assert.equal(identity.identityKey, "alpha|ping");
  // The effective id is a match alias only, never a canonical server identity.
  assert.ok(!JSON.stringify(identity).includes("alpha_ping"));
});

test("id-only tool-list entry is a valid match alias", () => {
  const identity = resolveMcpIdentity(call({ toolName: "alpha_ping", namespaceRaw: "alpha" }), {
    mcpList: { data: [server("alpha")] },
    toolList: [{ id: "alpha_ping", options: { namespace: "alpha" } }],
  });
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.serverKey, "alpha");
  assert.equal(identity.normalizedTool, "ping");
});

test("effective-id tool-list entry confirms L2 prefix recompute", () => {
  const identity = resolveMcpIdentity(call({ toolName: "alpha_ping" }), {
    mcpList: { data: [server("alpha"), server("beta")] },
    toolList: [{ name: "ping", id: "alpha_ping", options: { namespace: "alpha" } }],
  });
  assert.equal(identity.sourceClass, "mcp_inferred");
  assert.equal(identity.confidence, "medium");
  assert.equal(identity.serverKey, "alpha");
  assert.equal(identity.normalizedTool, "ping");
  assert.ok(identity.evidence.includes("tool_list_unique"));
});

test("effective id prevents unknown_tool_failed for a known before-only tool", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "alpha_ping", status: "error", lifecycle: "BEFORE_ONLY" }),
    { toolList: [{ name: "ping", id: "alpha_ping", options: { namespace: "alpha" } }] },
  );
  assert.notEqual(identity.sourceClass, "unknown_tool_failed");
});

test("L1 probable: unique namespace→server without tool confirmation", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "github" }), {
    mcpList: { data: [server("github"), server("linear")] },
  });
  assert.equal(identity.sourceClass, "mcp_probable");
  assert.equal(identity.resolution, "probable");
  assert.equal(identity.confidence, "medium");
  assert.equal(identity.serverKey, "github");
  assert.equal(identity.normalizedTool, "create_issue");
  assert.equal(identity.reason, "no_tool_list_confirmation");
  assert.ok(identity.evidence.includes("mcp_server_unique"));
});

test("L1 probable: ambiguous tool list does not become L0 and does not winner-pick", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "github" }), {
    mcpList: { data: [server("github")] },
    toolList: [toolEntry("github_create_issue", "github"), toolEntry("github.create_issue", "github")],
  });
  assert.equal(identity.sourceClass, "mcp_probable");
  assert.equal(identity.reason, "tool_list_ambiguous");
  assert.equal(identity.confidence, "medium");
});

test("L2 inferred: prefix recompute unique, no namespace", () => {
  const identity = resolveMcpIdentity(call(), {
    mcpList: { data: [server("github"), server("linear")] },
  });
  assert.equal(identity.sourceClass, "mcp_inferred");
  assert.equal(identity.resolution, "inferred");
  assert.equal(identity.confidence, "low");
  assert.equal(identity.serverKey, "github");
  assert.equal(identity.normalizedTool, "create_issue");
  assert.equal(identity.identityKey, "github|create_issue");
  assert.ok(identity.evidence.includes("prefix_recompute"));
});

test("L2 inferred: unique tool-list match raises confidence to medium", () => {
  const identity = resolveMcpIdentity(call(), {
    mcpList: { data: [server("github")] },
    toolList: [toolEntry("github_create_issue", "github")],
  });
  assert.equal(identity.sourceClass, "mcp_inferred");
  assert.equal(identity.confidence, "medium");
  assert.ok(identity.evidence.includes("tool_list_unique"));
});

test("L3 unresolved: namespace with zero server candidates", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "internal" }), {
    mcpList: { data: [server("github")] },
  });
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.resolution, "unresolved");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.rawServerName, null);
  assert.equal(identity.reason, "namespace_no_mcp_match");
  assert.deepEqual(identity.candidates, []);
  assert.equal(identity.collision, false);
});

test("L3 unresolved: MCP-like name with empty mcp list yields zero candidates", () => {
  const identity = resolveMcpIdentity(call(), { mcpList: { data: [] } });
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.reason, "no_mcp_candidates");
  assert.equal(identity.collision, false);
});

test("L4 unknown: mcp list failure (null) is never 'no MCP tools'", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "github" }), { mcpList: null });
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.confidence, "none");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.reason, "mcp_list_unavailable");
  assert.equal(identity.collision, false);
});

test("L4 unknown: malformed mcp list snapshot is a failure, not an empty list", () => {
  const identity = resolveMcpIdentity(call(), { mcpList: {} });
  assert.equal(identity.reason, "mcp_list_unavailable");
  assert.equal(identity.confidence, "none");
});

test("L4 unknown: missing tool name", () => {
  const identity = resolveMcpIdentity(call({ toolName: null }), {});
  assert.equal(identity.sourceClass, "unresolved");
  assert.equal(identity.confidence, "none");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.normalizedTool, null);
  assert.equal(identity.reason, "missing_tool_name");
});

test("L4 unknown: unsafe tool name is dropped, sentinel never retained", () => {
  const unsafe = `bad ${SENTINEL} name!`;
  const identity = resolveMcpIdentity(call({ toolName: unsafe, namespaceRaw: "github" }), {
    mcpList: { data: [server("github")] },
  });
  assert.equal(identity.sourceClass, "unresolved");
  assert.equal(identity.reason, "unsafe_tool_name");
  assert.equal(identity.rawServerName, null);
  assert.equal(identity.normalizedTool, null);
  assert.equal(identity.serverKey, null);
  assertNoSentinel(identity, "unsafe name");
});

test("L4 unknown: unsafe namespace is dropped and never used as evidence", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: `bad ${SENTINEL}` }), {
    mcpList: { data: [server("github")] },
  });
  assert.equal(identity.sourceClass, "unresolved");
  assert.equal(identity.reason, "unsafe_namespace");
  assert.equal(identity.serverKey, null);
  assertNoSentinel(identity, "unsafe namespace");
});

test("native shell stays non-MCP even when mcp servers exist", () => {
  const identity = resolveMcpIdentity(call({ toolName: "shell", codemode: false }), {
    mcpList: { data: [server("shell"), server("github")] },
    toolList: [toolEntry("shell")],
  });
  assert.equal(identity.sourceClass, "native");
  assert.equal(identity.resolution, "native");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.normalizedTool, "shell");
  assert.equal(identity.identityKey, "native|shell");
  assert.ok(identity.evidence.includes("tool_list_native_match"));
});

test("M8.1: bare no-namespace tool entry does not hide a native MCP call (namespace evidence)", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "semgrep_get_supported_languages", namespaceRaw: "semgrep" }),
    {
      mcpList: { data: [server("semgrep")] },
      toolList: [toolEntry("semgrep_get_supported_languages")],
    },
  );
  assert.equal(identity.sourceClass, "mcp_resolved");
  assert.equal(identity.serverKey, "semgrep");
  assert.equal(identity.normalizedTool, "get_supported_languages");
  assert.equal(identity.evidence.includes("tool_list_native_match"), false);
  assertNoSentinel(identity, "M8.1 namespace evidence");
});

test("M8.1: bare no-namespace tool entry does not hide a native MCP call (prefix evidence)", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "semgrep_get_supported_languages" }),
    {
      mcpList: { data: [server("semgrep")] },
      toolList: [toolEntry("semgrep_get_supported_languages")],
    },
  );
  assert.equal(identity.sourceClass, "mcp_inferred");
  assert.equal(identity.serverKey, "semgrep");
  assert.equal(identity.normalizedTool, "get_supported_languages");
  assertNoSentinel(identity, "M8.1 prefix evidence");
});

test("M8.1: MCP collision stays conservatively unresolved, never native", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "shared_run", namespaceRaw: "shared" }),
    {
      mcpList: {
        data: [
          { name: "alpha", integrationID: "shared", status: "connected" },
          { name: "beta", integrationID: "shared", status: "connected" },
        ],
      },
      toolList: [toolEntry("shared_run")],
    },
  );
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.collision, true);
  assertNoSentinel(identity, "M8.1 collision");
});

test("custom namespaced tool stays non-MCP when namespace is not an MCP server", () => {
  const identity = resolveMcpIdentity(call({ toolName: "internal_run", namespaceRaw: "internal" }), {
    mcpList: { data: [server("github")] },
    toolList: [toolEntry("internal_run", "internal")],
  });
  assert.equal(identity.sourceClass, "custom_namespaced");
  assert.equal(identity.resolution, "native");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.confidence, "medium");
  assert.equal(identity.identityKey, "custom_namespaced|internal_run|custom_namespace_no_mcp_server");
});

test("codemode outer execute is a container (codemode:false)", () => {
  const identity = resolveMcpIdentity(call({ toolName: "execute", codemode: false }), {
    mcpList: { data: [server("execute")] },
  });
  assert.equal(identity.sourceClass, "codemode_container");
  assert.equal(identity.serverKey, null);
  assert.ok(identity.evidence.includes("native_name_execute"));
});

test("codemode true nested: tool identity only, no parent linkage fabricated", () => {
  const identity = resolveMcpIdentity(call({ toolName: "github_create_issue", codemode: true }), {
    mcpList: { data: [server("github")] },
    toolList: [toolEntry("github_create_issue", "github")],
  });
  assert.equal(identity.sourceClass, "nested");
  assert.equal(identity.resolution, "unresolved");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.normalizedTool, "github_create_issue");
  assert.equal(identity.reason, "nested_codemode_tool_identity_only");
  assert.ok(!JSON.stringify(identity).includes("parent"));
});

test("subagent tool is a native call in the parent domain", () => {
  const identity = resolveMcpIdentity(call({ toolName: "subagent", codemode: false }), {});
  assert.equal(identity.sourceClass, "native_subagent");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.resolution, "native");
});

test("before-only failed unknown tool is classified unknown_tool_failed", () => {
  const identity = resolveMcpIdentity(
    call({
      toolName: "definitely_not_a_tool",
      codemode: false,
      status: "error",
      lifecycle: "BEFORE_ONLY",
    }),
    {},
  );
  assert.equal(identity.sourceClass, "unknown_tool_failed");
  assert.equal(identity.confidence, "none");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.reason, "before_only_failed_unknown");
});

test("before-only completed known tool is not unknown_tool_failed", () => {
  const identity = resolveMcpIdentity(
    call({ toolName: "shell", status: "completed", lifecycle: "BEFORE_ONLY" }),
    { toolList: [toolEntry("shell")] },
  );
  assert.equal(identity.sourceClass, "native");
});

test("server status is availability, not identity: all statuses resolve identically", () => {
  const statuses = ["connected", "pending", "disabled", "failed", "needs_auth"];
  const identities = statuses.map((status) =>
    resolveMcpIdentity(call({ namespaceRaw: "github" }), {
      mcpList: { data: [server("github", status)] },
      toolList: [toolEntry("github_create_issue", "github")],
    }),
  );
  for (const identity of identities) {
    assert.deepEqual(identity, identities[0]);
    const text = JSON.stringify(identity);
    for (const status of statuses) assert.ok(!text.includes(status), `status ${status} leaked`);
  }
  assert.equal(identities[0].sourceClass, "mcp_resolved");
});

test("status/lifecycle sentinels never enter retained fields", () => {
  const identity = resolveMcpIdentity(
    call({
      namespaceRaw: "github",
      status: `error ${SENTINEL}`,
      lifecycle: `BEFORE_ONLY ${SENTINEL}`,
    }),
    {
      mcpList: { data: [{ name: "github", status: "failed", error: SENTINEL, title: SENTINEL }] },
      toolList: [{ name: "github_create_issue", options: { namespace: "github" }, description: SENTINEL }],
    },
  );
  assertNoSentinel(identity, "status/lifecycle");
  assert.equal(identity.sourceClass, "mcp_resolved");
});

test("integrationID is a match alias only and is never retained", () => {
  const identity = resolveMcpIdentity(call({ namespaceRaw: "ext-github" }), {
    mcpList: { data: [{ name: "github", integrationID: "ext-github" }] },
  });
  assert.equal(identity.sourceClass, "mcp_probable");
  assert.equal(identity.rawServerName, "github");
  assert.ok(!JSON.stringify(identity).includes("ext-github"));
});

test("identity key is the (rawServerName, normalizedTool) tuple, not a normalized name alone", () => {
  const identity = resolveMcpIdentity(call({ toolName: "my_server_run", namespaceRaw: "my.server" }), {
    mcpList: { data: [server("my.server")] },
    toolList: [toolEntry("my_server_run", "my.server")],
  });
  assert.equal(identity.identityKey, "my.server|run");
  assert.notEqual(identity.identityKey, "my_server_run");
  assert.notEqual(identity.identityKey, "my_server|run");
});

test("McpResolverOptions may be empty; no crash and explicit unresolved", () => {
  const options: McpResolverOptions = {};
  const identity = resolveMcpIdentity(call({ toolName: "unknownthing" }), options);
  assert.equal(identity.sourceClass, "mcp_unresolved");
  assert.equal(identity.serverKey, null);
  assert.equal(identity.collision, false);
  assert.deepEqual(identity.candidates, []);
});
