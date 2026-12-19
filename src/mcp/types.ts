/**
 * Phase 3D Stage 3D-B — MCP identity resolution types.
 *
 * Privacy boundary: every retained raw name in `McpIdentity` is SAFE_SCALAR
 * gated. `evidence`, `candidates` and `reason` contain only closed-form tokens
 * or sorted safe server names — never titles, errors, paths, config commands,
 * URLs, headers, arguments or results.
 */

/** Tool/MCP classification bands (plan §7). */
export type IdentityClass =
  | "native"
  | "custom_namespaced"
  | "mcp_resolved"
  | "mcp_probable"
  | "mcp_inferred"
  | "mcp_unresolved"
  | "codemode_container"
  | "nested"
  | "native_subagent"
  | "unknown_tool_failed"
  | "unresolved";

/**
 * The only four source classes allowed to contribute to MCP rollups (Phase 4B
 * Gate 4B-1 / F4A-P0-02). Generic `"unresolved"` is deliberately excluded: it
 * is a non-MCP class and must never surface as a rollup bucket.
 */
export const MCP_IDENTITY_CLASSES = [
  "mcp_resolved",
  "mcp_probable",
  "mcp_inferred",
  "mcp_unresolved",
] as const;

/** Union of the four rollup-eligible MCP source classes. */
export type McpIdentityClass = (typeof MCP_IDENTITY_CLASSES)[number];

/** True only for the four MCP classes; false for every other class or value. */
export function isMcpIdentityClass(value: unknown): value is McpIdentityClass {
  return typeof value === "string" && (MCP_IDENTITY_CLASSES as readonly string[]).includes(value);
}

/** Ordinal confidence bands; not probability multipliers (plan §6). */
export type Confidence = "high" | "medium" | "low" | "none";

/** Which rung of the evidence ladder produced the identity. */
export type Resolution = "resolved" | "probable" | "inferred" | "native" | "unresolved";

export interface McpIdentity {
  /**
   * Canonical key. For MCP identities this is exactly
   * `${rawServerName}|${normalizedTool}` — the `(rawServerName,
   * normalizedTool)` tuple from plan §6. Non-MCP identities use a
   * class/reason-scoped fallback key that contains no unsafe content.
   */
  identityKey: string;
  sourceClass: IdentityClass;
  /** Raw (SAFE_SCALAR-gated) server name; null unless server identity is asserted. */
  serverKey: string | null;
  /** Exposed raw server name from `ctx.mcp.list().data[].name`. */
  rawServerName: string | null;
  /** Normalized tool part (server prefix removed where possible). */
  normalizedTool: string | null;
  resolution: Resolution;
  confidence: Confidence;
  evidence: string[];
  /** Sorted server candidates; stable output only, never winner-picking. */
  candidates: string[];
  collision: boolean;
  reason?: string;
}

/** Immutable snapshots supplied by the integration layer. */
export interface McpResolverOptions {
  /** `ctx.tool.list()` snapshot entries (`Info & { id }`). */
  toolList?: readonly unknown[];
  /** `ctx.mcp.list()` snapshot; `{ data: Mcp.Server[] }`. Null means list failure. */
  mcpList?: { data?: readonly unknown[] } | null;
}

/** Structural (content-free) call inputs from the hook projector. */
export interface McpCallContext {
  toolName: string | null;
  /** `info.options.namespace`, raw form. */
  namespaceRaw?: string;
  codemode: boolean;
  /** True only when a structurally valid hook supplied boolean `codemode`. */
  codemodeConfirmed?: boolean;
  /** Hook `status` — lifecycle only, never identity or success. */
  status?: string;
  /** Lifecycle state token — never identity or success. */
  lifecycle?: string;
}

export interface McpRollupInput {
  identity: McpIdentity;
  allocated: number;
  callID: string;
}

export interface McpRollup {
  /** Null is the first-class unresolved bucket; never a fabricated server. */
  serverKey: string | null;
  sourceClass: IdentityClass;
  allocated: number;
  calls: number;
  minConfidence: Confidence;
  unresolved: boolean;
}
