/**
 * Phase 3D Stage 3D-B — deterministic MCP identity resolver.
 *
 * Evidence ladder (plan §6):
 *   L0 resolved   HIGH    namespace→unique server + unique tool-list match
 *   L1 probable   MEDIUM  namespace→unique server, no tool confirmation
 *   L2 inferred   LOW/MED  prefix recompute unique, no namespace
 *   L3 unresolved LOW/NONE 0 or >1 candidates (collision when >1)
 *   L4 unknown    NONE    no info / list failure / unsafe name
 *
 * Server status (`connected`/`pending`/`disabled`/`failed`/`needs_auth`) is
 * availability only. Titles, errors, config commands, URLs, headers, paths and
 * arguments are never read. Candidate sets are sorted for stable output and
 * never used to pick a winner.
 */
import { safeScalar } from "../privacy/scalars.ts";
import { isMcpIdentityClass } from "./types.ts";
import type {
  Confidence,
  IdentityClass,
  McpCallContext,
  McpIdentity,
  McpResolverOptions,
  McpRollup,
  McpRollupInput,
  Resolution,
} from "./types.ts";

/** Binary/exposed normalization: `[^A-Za-z0-9_-]` → `_` (dots become underscores). */
export function normalize(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

function safeString(value: unknown): string | null {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : null;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

interface ToolEntry {
  /** Bare `Info.name` (SAFE_SCALAR-gated). */
  name: string;
  /** Stable de-dupe key: effective `id` when present, otherwise bare name. */
  key: string;
  /**
   * Match aliases. Pinned `ctx.tool.list()` returns `Info & { id }` keyed by
   * effective name, so the hook's `tool` may be either the bare `name` or the
   * effective `id`. Both are accepted; neither is a canonical server identity.
   */
  aliases: readonly string[];
  namespace: string | null;
}

interface McpServer {
  /** Raw, safe name — the canonical server identity component. */
  name: string;
  /** Raw name + normalized name (+ safe integrationID) as match aliases. */
  aliases: Set<string>;
}

interface ServerSnapshot {
  servers: McpServer[];
  available: boolean;
}

/** True when a tool-list entry's bare name OR effective id matches the hook form. */
function entryMatches(entry: ToolEntry, form: string, normalizedForm: string): boolean {
  return entry.aliases.some((alias) => alias === form || normalize(alias) === normalizedForm);
}

function readToolEntries(options: McpResolverOptions): ToolEntry[] {
  const list = options.toolList;
  if (!Array.isArray(list)) return [];
  const entries: ToolEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const rawName = safeString(record.name);
    const id = safeString(record.id);
    if (rawName === null && id === null) continue;
    // Pinned entries always carry `name`; tolerate id-only snapshots too.
    const name = rawName ?? id!;
    // Effective id is the stable key: distinct effective tools may share a
    // bare name (e.g. two MCP servers both exposing `ping`).
    const key = id ?? name;
    if (seen.has(key)) continue;
    const rawOptions = record.options;
    const namespace =
      rawOptions !== null && typeof rawOptions === "object"
        ? safeString((rawOptions as Record<string, unknown>).namespace)
        : null;
    seen.add(key);
    entries.push({ name, key, aliases: sortedUnique(id === null ? [name] : [name, id]), namespace });
  }
  return entries;
}

function readMcpServers(options: McpResolverOptions): ServerSnapshot {
  const snapshot = options.mcpList;
  if (snapshot === null || typeof snapshot !== "object") {
    return { servers: [], available: false };
  }
  const data = (snapshot as { data?: unknown }).data;
  if (!Array.isArray(data)) return { servers: [], available: false };

  const byName = new Map<string, McpServer>();
  for (const item of data) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const name = safeString(record.name);
    if (name === null || byName.has(name)) continue;
    const aliases = new Set<string>([name, normalize(name)]);
    // integrationID is a match alias only; it is never retained or exposed.
    const integrationID = safeString(record.integrationID);
    if (integrationID !== null) aliases.add(integrationID);
    byName.set(name, { name, aliases });
  }
  return { servers: [...byName.values()], available: true };
}

function classFor(resolution: Exclude<Resolution, "native">): IdentityClass {
  if (resolution === "resolved") return "mcp_resolved";
  if (resolution === "probable") return "mcp_probable";
  if (resolution === "inferred") return "mcp_inferred";
  return "mcp_unresolved";
}

function mcpIdentity(
  server: McpServer,
  normalizedTool: string,
  resolution: Exclude<Resolution, "native">,
  confidence: Confidence,
  evidence: string[],
  reason?: string,
): McpIdentity {
  return {
    identityKey: `${server.name}|${normalizedTool}`,
    sourceClass: classFor(resolution),
    serverKey: server.name,
    rawServerName: server.name,
    normalizedTool,
    resolution,
    confidence,
    evidence,
    candidates: [],
    collision: false,
    ...(reason === undefined ? {} : { reason }),
  };
}

/** Fallback keys are content-free: class + normalized tool + closed reason. */
function fallbackKey(
  sourceClass: IdentityClass,
  normalizedTool: string | null,
  reason?: string,
  candidates: readonly string[] = [],
): string {
  const parts = [sourceClass, normalizedTool ?? "unknown"];
  if (reason !== undefined) parts.push(reason);
  if (candidates.length > 1) parts.push(sortedUnique(candidates).join(","));
  return parts.join("|");
}

function nonMcpIdentity(
  sourceClass: IdentityClass,
  normalizedTool: string | null,
  confidence: Confidence,
  reason: string | undefined,
  evidence: string[] = [],
  candidates: readonly string[] = [],
  collision = false,
): McpIdentity {
  const sorted = sortedUnique(candidates);
  const resolution: Resolution =
    sourceClass === "native" ||
    sourceClass === "custom_namespaced" ||
    sourceClass === "codemode_container" ||
    sourceClass === "native_subagent"
      ? "native"
      : "unresolved";
  return {
    identityKey: fallbackKey(sourceClass, normalizedTool, reason, sorted),
    sourceClass,
    serverKey: null,
    rawServerName: null,
    normalizedTool,
    resolution,
    confidence,
    evidence,
    candidates: sorted,
    collision,
    ...(reason === undefined ? {} : { reason }),
  };
}

function unresolvedMcp(
  normalizedTool: string | null,
  confidence: Confidence,
  reason: string,
  candidates: readonly string[] = [],
  collision = false,
  evidence: string[] = [],
): McpIdentity {
  const sorted = sortedUnique(candidates);
  return nonMcpIdentity("mcp_unresolved", normalizedTool, confidence, reason, evidence, sorted, collision);
}

function namespaceMatches(namespace: string, servers: readonly McpServer[]): McpServer[] {
  const forms = [namespace, normalize(namespace)];
  return servers.filter((server) => forms.some((form) => server.aliases.has(form)));
}

function prefixCandidates(
  toolName: string,
  servers: readonly McpServer[],
): Array<{ server: McpServer; suffix: string }> {
  const results: Array<{ server: McpServer; suffix: string }> = [];
  for (const server of servers) {
    const prefixes = sortedUnique([...server.aliases].map((alias) => `${alias}_`));
    prefixes.sort((left, right) => right.length - left.length || (left < right ? -1 : left > right ? 1 : 0));
    for (const prefix of prefixes) {
      if (toolName.startsWith(prefix) && toolName.length > prefix.length) {
        results.push({ server, suffix: toolName.slice(prefix.length) });
        break;
      }
    }
  }
  return results;
}

function stripPrefix(toolName: string, server: McpServer, namespace: string | null): string | null {
  const prefixes = new Set<string>([...server.aliases].map((alias) => `${alias}_`));
  if (namespace !== null) {
    prefixes.add(`${namespace}_`);
    prefixes.add(`${normalize(namespace)}_`);
  }
  const ordered = [...prefixes].sort((left, right) => right.length - left.length || (left < right ? -1 : left > right ? 1 : 0));
  for (const prefix of ordered) {
    if (toolName.startsWith(prefix) && toolName.length > prefix.length) {
      return toolName.slice(prefix.length);
    }
  }
  return null;
}

function toolForms(server: McpServer, suffix: string | null, toolName: string): Set<string> {
  const forms = new Set<string>([toolName, normalize(toolName)]);
  if (suffix !== null) {
    forms.add(`${server.name}_${suffix}`);
    forms.add(`${normalize(server.name)}_${normalize(suffix)}`);
  }
  return forms;
}

/** Unique tool-list confirmation: one entry with a namespace matching the server. */
function confirmTool(
  entries: readonly ToolEntry[],
  forms: ReadonlySet<string>,
  server: McpServer,
): ToolEntry[] {
  const confirmed = entries.filter(
    (entry) =>
      [...forms].some((form) => entryMatches(entry, form, normalize(form))) &&
      // Entry namespace is optional; when present it must agree with the server.
      (entry.namespace === null ||
        server.aliases.has(entry.namespace) ||
        server.aliases.has(normalize(entry.namespace))),
  );
  const unique = new Map<string, ToolEntry>();
  for (const entry of confirmed) unique.set(entry.key, entry);
  return [...unique.values()];
}

function isBeforeOnlyFailed(call: McpCallContext, toolEntries: readonly ToolEntry[]): boolean {
  const lifecycle =
    typeof call.lifecycle === "string"
      ? call.lifecycle.toLowerCase().replace(/[^a-z0-9]+/g, "_")
      : "";
  const status = typeof call.status === "string" ? call.status.toLowerCase() : "";
  if (lifecycle.includes("unknown_tool_failed")) return true;
  const beforeOnly = lifecycle === "before_only" || lifecycle === "before" || lifecycle.includes("before_only");
  const failed = status === "error" || status === "failed" || status === "failure" || lifecycle.includes("failed");
  if (!beforeOnly || !failed) return false;
  // A known, registered tool that failed before execution is not an "unknown"
  // tool. Both bare name and effective id count as known forms.
  const tool = (call.toolName ?? "").toLowerCase();
  return !toolEntries.some((entry) => entry.aliases.some((alias) => alias.toLowerCase() === tool));
}

/**
 * Resolve MCP identity from structural snapshots. No content is read and no
 * server identity is invented from a normalized name alone.
 */
export function resolveMcpIdentity(call: McpCallContext, options: McpResolverOptions): McpIdentity {
  const toolEntries = readToolEntries(options);
  const toolName = safeString(call.toolName);
  const normalizedFull = toolName === null ? null : normalize(toolName);

  // Structural invocation context wins over name-based classification.
  // A verified nested Code Mode call (codemodeConfirmed + trusted namespace)
  // is eligible for MCP resolution below instead of being left unresolved.
  if (call.codemode === true && !(call.codemodeConfirmed === true && call.namespaceRaw !== undefined && call.namespaceRaw !== null)) {
    return nonMcpIdentity(
      "nested",
      normalizedFull,
      "low",
      "nested_codemode_tool_identity_only",
      ["codemode_true"],
    );
  }
  if (toolName !== null && normalizedFull === "execute" && call.codemode === false) {
    return nonMcpIdentity("codemode_container", normalizedFull, "high", undefined, ["native_name_execute"]);
  }
  if (toolName !== null && normalizedFull === "subagent") {
    return nonMcpIdentity("native_subagent", normalizedFull, "high", undefined, ["native_name_subagent"]);
  }
  if (isBeforeOnlyFailed(call, toolEntries)) {
    return nonMcpIdentity(
      "unknown_tool_failed",
      normalizedFull,
      "none",
      "before_only_failed_unknown",
      ["before_only", "failed_lifecycle"],
    );
  }

  if (toolName === null) {
    const reason = typeof call.toolName === "string" ? "unsafe_tool_name" : "missing_tool_name";
    return nonMcpIdentity("unresolved", null, "none", reason, [reason]);
  }

  const namespace = safeString(call.namespaceRaw);
  if (call.namespaceRaw !== undefined && call.namespaceRaw !== null && namespace === null) {
    return nonMcpIdentity("unresolved", normalizedFull, "none", "unsafe_namespace", ["unsafe_namespace"]);
  }

  const { servers, available } = readMcpServers(options);
  // Native MCP tools are registered in `ctx.tool.list()` by their bare
  // `<server>_<tool>` name; the registry projector drops a null namespace. A
  // bare exact-name match alone is therefore NOT proof of a local tool when
  // MCP server evidence is present. Check that evidence first so a genuine
  // native MCP call cannot be misclassified as `native` and lost from the MCP
  // section of `/ta-stats`. Local tools with no MCP server evidence are
  // unaffected.
  const namespaceHits = namespace !== null ? namespaceMatches(namespace, servers) : [];
  const prefixHits = namespace === null ? prefixCandidates(toolName, servers) : [];
  const hasMcpEvidence = available && (namespaceHits.length > 0 || prefixHits.length > 0);

  // A registered tool with no namespace is native, even if its name looks MCP-like,
  // but only when no MCP server evidence identifies it as a native MCP tool.
  // `toolName !== null` above guarantees a normalized form exists.
  const exactEntries = toolEntries.filter((entry) => entryMatches(entry, toolName, normalizedFull!));
  if (exactEntries.length === 1 && exactEntries[0].namespace === null && !hasMcpEvidence) {
    return nonMcpIdentity("native", normalizedFull, "high", undefined, ["tool_list_native_match"]);
  }

  if (!available) {
    return unresolvedMcp(normalizedFull, "none", "mcp_list_unavailable", [], false, ["mcp_list_unavailable"]);
  }

  if (namespace !== null) {
    const matches = namespaceMatches(namespace, servers);
    if (matches.length === 1) {
      const server = matches[0];
      const suffix = stripPrefix(toolName, server, namespace);
      const normalizedTool = suffix === null ? normalizedFull! : normalize(suffix);
      const evidence = ["namespace_match", "mcp_server_unique"];
      const confirmed = confirmTool(toolEntries, toolForms(server, suffix, toolName), server);
      if (confirmed.length === 1) {
        evidence.push("tool_list_unique", "effective_form_match", "exposed_form_match");
        return mcpIdentity(server, normalizedTool, "resolved", "high", evidence, "l0_resolved");
      }
      evidence.push(confirmed.length > 1 ? "tool_list_ambiguous" : "no_tool_list_confirmation");
      return mcpIdentity(
        server,
        normalizedTool,
        "probable",
        "medium",
        evidence,
        confirmed.length > 1 ? "tool_list_ambiguous" : "no_tool_list_confirmation",
      );
    }
    if (matches.length > 1) {
      return unresolvedMcp(
        normalizedFull,
        "none",
        "mcp_collision",
        matches.map((server) => server.name),
        true,
        ["namespace_match", "mcp_collision"],
      );
    }
    // No server matches the namespace: a confirmed custom namespace is native;
    // otherwise this is an unresolved MCP-like call, not a new server inference.
    const custom = exactEntries.some(
      (entry) =>
        entry.namespace !== null &&
        (entry.namespace === namespace || normalize(entry.namespace) === normalize(namespace)),
    );
    if (custom) {
      return nonMcpIdentity(
        "custom_namespaced",
        normalizedFull,
        "medium",
        "custom_namespace_no_mcp_server",
        ["tool_list_custom_namespace", "namespace_no_mcp_match"],
      );
    }
    return unresolvedMcp(normalizedFull, "low", "namespace_no_mcp_match", [], false, ["namespace_no_mcp_match"]);
  }

  // No namespace (L2): recompute expected effective/exposed forms from the
  // server snapshot and require exactly one candidate across both forms.
  const prefixMatches = prefixCandidates(toolName, servers);
  if (prefixMatches.length === 1) {
    const { server, suffix } = prefixMatches[0];
    const normalizedTool = normalize(suffix);
    const evidence = ["prefix_recompute", "mcp_server_unique"];
    const confirmed = confirmTool(toolEntries, toolForms(server, suffix, toolName), server);
    if (confirmed.length === 1) {
      evidence.push("tool_list_unique");
      return mcpIdentity(server, normalizedTool, "inferred", "medium", evidence, "l2_prefix_unique_tool_confirmed");
    }
    evidence.push(confirmed.length > 1 ? "tool_list_ambiguous" : "no_tool_list_confirmation");
    return mcpIdentity(server, normalizedTool, "inferred", "low", evidence, "l2_prefix_unique");
  }
  if (prefixMatches.length > 1) {
    return unresolvedMcp(
      normalizedFull,
      "none",
      "mcp_collision",
      prefixMatches.map((match) => match.server.name),
      true,
      ["prefix_recompute", "mcp_collision"],
    );
  }
  if (toolName.includes("_")) {
    return unresolvedMcp(normalizedFull, "low", "no_mcp_candidates", [], false, ["prefix_recompute"]);
  }
  if (exactEntries.length > 0) {
    return nonMcpIdentity("unresolved", normalizedFull, "none", "tool_list_ambiguous", ["tool_list_ambiguous"]);
  }
  return nonMcpIdentity("unresolved", normalizedFull, "none", "no_resolution_evidence", []);
}

const CONFIDENCE_RANK: Record<Confidence, number> = { none: 0, low: 1, medium: 2, high: 3 };

interface RollupAccumulator {
  serverKey: string | null;
  sourceClass: IdentityClass;
  allocated: number;
  calls: number;
  minConfidence: Confidence;
}

/**
 * @deprecated Prefer `rollupMcpScoped()` from `./rollup-scoped.ts`: this legacy
 * helper dedupes by bare `callID` (not `(sessionID, callID)`), so distinct
 * sessions that reuse a callID can be collapsed into one bucket. Kept for
 * backwards compatibility only; no new call sites should use it.
 *
 * Group resolved identities by server; only null-server `mcp_unresolved`
 * calls form the unresolved bucket.
 */
export function rollupMcp(inputs: readonly McpRollupInput[]): McpRollup[] {
  const seenCallIDs = new Set<string>();
  const groups = new Map<string, RollupAccumulator>();

  for (const input of inputs) {
    if (input === null || typeof input !== "object") continue;

    const identity = input.identity;
    const identityObject =
      identity !== null && typeof identity === "object"
        ? (identity as unknown as Record<string, unknown>)
        : null;
    // F4A-P0-02: class filter precedes dedupe so non-MCP rows cannot burn a
    // dedupe slot. Fail closed on missing/malformed identity.
    if (identityObject === null || !isMcpIdentityClass(identityObject.sourceClass)) continue;
    const sourceClass = identityObject.sourceClass;

    const rawServerKey = identityObject.serverKey;
    const serverKey = typeof rawServerKey === "string" && rawServerKey.length > 0 ? rawServerKey : null;
    // Only `mcp_unresolved` may occupy the null-server bucket; a resolved MCP
    // class without a server is malformed and must be skipped (fail closed).
    if (serverKey === null && sourceClass !== "mcp_unresolved") continue;

    if (seenCallIDs.has(input.callID)) continue;
    seenCallIDs.add(input.callID);

    const groupKey = serverKey === null ? "\u0000unresolved" : `s\u0000${serverKey}`;
    let acc = groups.get(groupKey);
    if (acc === undefined) {
      acc = {
        serverKey,
        // Preserve the authoritative MCP class verbatim; never synthesize
        // the generic "unresolved" class.
        sourceClass,
        allocated: 0,
        calls: 0,
        minConfidence: "high",
      };
      groups.set(groupKey, acc);
    }
    const allocated = Number.isFinite(input.allocated) ? input.allocated : 0;
    acc.allocated += allocated;
    acc.calls += 1;
    const rawConfidence = identityObject.confidence;
    const confidence =
      typeof rawConfidence === "string" && Object.hasOwn(CONFIDENCE_RANK, rawConfidence)
        ? (rawConfidence as Confidence)
        : "none";
    if (CONFIDENCE_RANK[confidence] < CONFIDENCE_RANK[acc.minConfidence]) {
      acc.minConfidence = confidence;
    }
  }

  const result: McpRollup[] = [];
  for (const acc of groups.values()) {
    // `unresolved` is a class predicate, not a server-key predicate. An
    // mcp_unresolved bucket is capped at "low": unresolved/high is impossible.
    const minConfidence =
      acc.sourceClass === "mcp_unresolved" && CONFIDENCE_RANK[acc.minConfidence] > CONFIDENCE_RANK.low
        ? "low"
        : acc.minConfidence;
    result.push({
      serverKey: acc.serverKey,
      sourceClass: acc.sourceClass,
      allocated: acc.allocated,
      calls: acc.calls,
      minConfidence,
      unresolved: acc.sourceClass === "mcp_unresolved",
    });
  }
  result.sort((left, right) => {
    if (left.serverKey === null) return right.serverKey === null ? 0 : 1;
    if (right.serverKey === null) return -1;
    return left.serverKey < right.serverKey ? -1 : left.serverKey > right.serverKey ? 1 : 0;
  });
  return result;
}
