/** Phase 3D Stage 3D-B — public MCP identity resolver API. */
export * from "./types.ts";
export { normalize, resolveMcpIdentity } from "./resolver.ts";
/**
 * @deprecated Prefer `rollupMcpScoped()` from `./rollup-scoped.ts`: the legacy
 * rollup dedupes by bare `callID` and can collapse calls from distinct sessions.
 */
export { rollupMcp } from "./resolver.ts";
/** Phase 3E Gate 0 — session-scoped MCP rollup (preferred rollup entry point). */
export { rollupMcpScoped } from "./rollup-scoped.ts";
/** M8.2 — MCP-only payload normalization for footprint estimation. */
export { normalizeMcpPayload } from "./payload-normalizer.ts";
export type { ScopedRollupInput } from "./rollup-scoped.ts";
/** Phase 3E Gate 0 — lazy registry snapshot helper. */
export { createRegistrySnapshot } from "./registry.ts";
export type { RegistrySnapshot } from "./registry.ts";
