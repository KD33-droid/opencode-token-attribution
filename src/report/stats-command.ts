/**
 * Read-only `/ta-stats` command text builder.
 *
 * Accepts either a finalized snapshot selected from JSONL, or a live snapshot
 * assembled from the correlator's active-session records. No writes, model
 * turns, synthetic session input, network calls or content inspection.
 */
import { readFileSync } from "node:fs";
import type { CommandDefinition } from "@opencode/plugin/promise/command";
import type { Registration } from "@opencode/plugin/promise/registration";
import { safeScalar } from "../privacy/scalars.ts";
import { formatStats } from "./format-snapshot.ts";
import { selectLatestSnapshotForSession } from "./select-snapshot.ts";

export const STATS_COMMAND_NAME = "ta-stats";
export const STATS_COMMAND_DESCRIPTION = "Show the latest token-attribution snapshot (measured/estimated/unallocated)";

export interface StatsSyntheticInput {
  readonly sessionID: string;
  readonly text: string;
  readonly description?: string;
  readonly resume?: boolean;
}

export interface StatsCommandDeps {
  /** Configured attribution JSONL path; never exposed in output. */
  readonly attributionPath: string;
  /** Injectable for tests; defaults to the real read-only fs reader. */
  readonly readFile?: (path: string) => string;
  /** Preferred live snapshot for the invoking session, when available. */
  readonly liveSnapshot?: unknown;
  /** Injectable for tests; the legacy server command used synthetic delivery. */
  readonly deliver: (input: StatsSyntheticInput) => Promise<unknown> | void;
}

export interface StatsInvocation {
  readonly sessionID: unknown;
  readonly prompt?: unknown;
  readonly delivery?: unknown;
}

export type StatsOutcome =
  | "delivered"
  | "no_snapshot"
  | "invalid_session"
  | "format_error"
  | "delivery_failed";

export interface StatsResult {
  readonly outcome: StatsOutcome;
  readonly sessionID: string;
  readonly text: string;
}

const NO_SNAPSHOT = "Token Attribution — no completed snapshot available yet."
  + " Snapshots are written when the plugin cleans up.";
const BAD_SNAPSHOT = "Token Attribution — snapshot is incomplete; no figures shown."
  + " Full details: npm run report";

export interface StatsTextDeps {
  readonly attributionPath: string;
  readonly readFile?: (path: string) => string;
  readonly liveSnapshot?: unknown;
}

/** Build compact usage text from a live snapshot or the latest finalized one. */
export function buildStatsText(deps: StatsTextDeps, input: StatsInvocation): StatsResult {
  const rawSessionID = safeScalar(input.sessionID);
  if (typeof rawSessionID !== "string" || rawSessionID.length === 0) {
    return { outcome: "invalid_session", sessionID: "unknown", text: "" };
  }

  let snapshot: unknown;
  if (deps.liveSnapshot !== undefined) {
    snapshot = deps.liveSnapshot;
  } else {
    let raw: string;
    try {
      raw = (deps.readFile ?? ((path: string) => readFileSync(path, "utf8")))(deps.attributionPath);
    } catch {
      raw = "";
    }
    snapshot = selectLatestSnapshotForSession(raw, rawSessionID);
  }

  if (snapshot === undefined) {
    return { outcome: "no_snapshot", sessionID: rawSessionID, text: NO_SNAPSHOT };
  }
  try {
    return { outcome: "delivered", sessionID: rawSessionID, text: formatStats(snapshot, rawSessionID) };
  } catch {
    return { outcome: "format_error", sessionID: rawSessionID, text: BAD_SNAPSHOT };
  }
}

/**
 * Legacy server-command handler, retained for the existing M6 unit suite.
 * It is not registered by the correlator plugin.
 */
export async function handleStatsCommand(
  deps: StatsCommandDeps,
  input: StatsInvocation,
): Promise<StatsResult> {
  const result = buildStatsText(
    { attributionPath: deps.attributionPath, readFile: deps.readFile, liveSnapshot: deps.liveSnapshot },
    input,
  );
  if (result.outcome === "invalid_session") return result;
  try {
    await deps.deliver({
      sessionID: result.sessionID,
      text: result.text,
      description: "token-attribution stats",
      resume: false,
    });
  } catch {
    return { ...result, outcome: "delivery_failed" };
  }
  return result;
}

/** Pure definition factory; safe to construct with stub dependencies in tests. */
export function createStatsCommandDefinition(deps: StatsCommandDeps): CommandDefinition {
  return {
    name: STATS_COMMAND_NAME,
    description: STATS_COMMAND_DESCRIPTION,
    execute: async (input) => {
      await handleStatsCommand(deps, {
        sessionID: input.sessionID,
        prompt: input.prompt,
        delivery: input.delivery,
      });
    },
  };
}

export interface StatsCommandContext {
  readonly command: {
    transform(
      callback: (editor: { add(definition: CommandDefinition): void }) => void,
    ): Promise<Registration>;
  };
}

/** Register through the verified V2 `ctx.command.transform` API. */
export function registerStatsCommand(
  ctx: StatsCommandContext,
  deps: StatsCommandDeps,
): Promise<Registration> {
  if (!ctx || typeof ctx.command?.transform !== "function") {
    return Promise.resolve({ dispose: async () => undefined });
  }
  return ctx.command.transform((editor) => {
    editor.add(createStatsCommandDefinition(deps));
  });
}
