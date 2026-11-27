/**
 * Phase 3E Gate 0 — lazy registry snapshot helper.
 *
 * The MCP resolver needs structural tool/server entries, but plugin setup may
 * run before servers connect. This helper keeps an initial (possibly empty)
 * snapshot and exposes an explicit `refresh()` that the integration calls
 * lazily at the first MCP-like hook and again before finalization.
 *
 * Privacy boundary: loader output is projected through a strict field
 * allowlist. Titles, descriptions, prompts, arguments, results, error bodies,
 * config commands, URLs, headers, environment and location metadata are
 * discarded here and never enter a snapshot. `refreshedAt` is a derived
 * ordinal counter, never a clock reading.
 */
import { safeScalar } from "../privacy/scalars.ts";

export interface RegistrySnapshot {
  toolList: readonly unknown[];
  mcpList: { data?: readonly unknown[] } | null;
  refreshedAt: number;
}

function safeName(value: unknown): string | null {
  const scalar = safeScalar(value);
  return typeof scalar === "string" && scalar.length > 0 ? scalar : null;
}

/** Project one `ctx.tool.list()` entry to identity-only fields. */
function projectToolEntry(value: unknown): unknown | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const name = safeName(record.name);
  const id = safeName(record.id);
  if (name === null && id === null) return null;
  const projected: Record<string, unknown> = {};
  if (name !== null) projected.name = name;
  if (id !== null) projected.id = id;
  const rawOptions = record.options;
  if (rawOptions !== null && typeof rawOptions === "object") {
    const namespace = safeName((rawOptions as Record<string, unknown>).namespace);
    if (namespace !== null) projected.options = Object.freeze({ namespace });
  }
  return Object.freeze(projected);
}

/** Project one `ctx.mcp.list().data[]` entry to identity/availability fields. */
function projectMcpEntry(value: unknown): unknown | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const name = safeName(record.name);
  if (name === null) return null;
  const projected: Record<string, unknown> = { name };
  const integrationID = safeName(record.integrationID);
  if (integrationID !== null) projected.integrationID = integrationID;
  // Availability enum only; status is never identity and never success.
  const status = safeName(record.status);
  if (status !== null) projected.status = status;
  return Object.freeze(projected);
}

function projectToolList(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const projected: unknown[] = [];
  for (const item of value) {
    const entry = projectToolEntry(item);
    if (entry !== null) projected.push(entry);
  }
  return Object.freeze(projected);
}

/** Malformed or failed list results become null (unavailable), not empty. */
function projectMcpList(value: unknown): { data?: readonly unknown[] } | null {
  if (value === null || typeof value !== "object") return null;
  const data = (value as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  const projected: unknown[] = [];
  for (const item of data) {
    const entry = projectMcpEntry(item);
    if (entry !== null) projected.push(entry);
  }
  return Object.freeze({ data: Object.freeze(projected) });
}

function makeSnapshot(
  toolList: readonly unknown[],
  mcpList: { data?: readonly unknown[] } | null,
  refreshedAt: number,
): RegistrySnapshot {
  return Object.freeze({
    toolList,
    mcpList: mcpList === null ? null : Object.freeze({ data: mcpList.data ?? Object.freeze([]) }),
    refreshedAt,
  });
}

export function createRegistrySnapshot(loaders: {
  toolList: () => Promise<readonly unknown[]>;
  mcpList: () => Promise<{ data?: readonly unknown[] } | null>;
}): {
  snapshot(): RegistrySnapshot;
  refresh(): Promise<RegistrySnapshot>;
  setInitial(snapshot: RegistrySnapshot): void;
} {
  let current: RegistrySnapshot = makeSnapshot(Object.freeze([]), null, 0);
  let ordinal = 0;

  function snapshot(): RegistrySnapshot {
    return current;
  }

  /** Replace the setup-time snapshot; unsafe fields are projected away. */
  function setInitial(snapshot: RegistrySnapshot): void {
    const given =
      typeof snapshot === "object" && snapshot !== null && Number.isFinite(snapshot.refreshedAt)
        ? Math.max(0, Math.trunc(snapshot.refreshedAt))
        : 0;
    ordinal = Math.max(ordinal, given);
    const toolList = projectToolList(snapshot?.toolList);
    const mcpList = projectMcpList(snapshot?.mcpList);
    current = makeSnapshot(toolList, mcpList, given);
  }

  /** Lazily load and project both registries; ordinal increases monotonically. */
  async function refresh(): Promise<RegistrySnapshot> {
    // Both loaders are best-effort: a failure is an unavailable registry,
    // never a reason to abort finalization or to leak an error body.
    let rawToolList: unknown = [];
    let rawMcpList: unknown = null;
    try {
      rawToolList = await loaders.toolList();
    } catch {
      rawToolList = [];
    }
    try {
      rawMcpList = await loaders.mcpList();
    } catch {
      rawMcpList = null;
    }
    const toolList = projectToolList(rawToolList);
    const mcpList = projectMcpList(rawMcpList);
    ordinal += 1;
    current = makeSnapshot(toolList, mcpList, ordinal);
    return current;
  }

  return { snapshot, refresh, setInitial };
}
