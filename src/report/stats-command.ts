/**
 * Milestone 6 — read-only `/ta-stats` command handler.
 *
 * This module owns no engine state. It reads the already-written attribution
 * JSONL, selects the latest valid snapshot, formats it with the pure
 * `formatStats` helper, and delivers exactly one synthetic session message via
 * the runtime-verified `ctx.session.synthetic` route. It never writes a file,
 * schedules a model turn, reads a prompt argument, or touches global config.
 */
import { readFileSync } from "node:fs";
import type { CommandDefinition } from "@opencode/plugin/promise/command";
import type { Registration } from "@opencode/plugin/promise/registration";
import { safeScalar } from "../privacy/scalars.ts";
import { formatStats } from "./format-snapshot.ts";
import { selectLatestSnapshot } from "./select-snapshot.ts";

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
  /** Injectable for tests; the plugin supplies `ctx.session.synthetic`. */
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
}

/**
 * Pure shared summary builder: reads the attribution JSONL and returns the
 * exact text to display. It performs no delivery, no model turn and no writes.
 * Both the legacy server handler and the native TUI command reuse this logic.
 */
export function buildStatsText(deps: StatsTextDeps, input: StatsInvocation): StatsResult {
  const rawSessionID = safeScalar(input.sessionID);
  if (typeof rawSessionID !== "string" || rawSessionID.length === 0) {
    return { outcome: "invalid_session", sessionID: "unknown", text: "" };
  }

  let raw: string;
  try {
    raw = (deps.readFile ?? ((path: string) => readFileSync(path, "utf8")))(deps.attributionPath);
  } catch {
    raw = "";
  }

  const snapshot = selectLatestSnapshot(raw);
  let text: string;
  let outcome: StatsOutcome = "delivered";
  if (snapshot === undefined) {
    text = NO_SNAPSHOT;
    outcome = "no_snapshot";
  } else {
    try {
      text = formatStats(snapshot, rawSessionID);
    } catch {
      text = BAD_SNAPSHOT;
      outcome = "format_error";
    }
  }
  return { outcome, sessionID: rawSessionID, text };
}

/**
 * Legacy server-command handler, retained for the existing M6 unit suite.
 * It is no longer registered by the correlator plugin: the TUI command uses
 * `buildStatsText` directly and does not create synthetic session input.
 */
export async function handleStatsCommand(
  deps: StatsCommandDeps,
  input: StatsInvocation,
): Promise<StatsResult> {
  const result = buildStatsText(
    { attributionPath: deps.attributionPath, readFile: deps.readFile },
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
    // Never claim successful rendering when the delivery route failed.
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
  // Test/mock contexts may not expose the command domain. Production V2
  // contexts always do; a no-op registration keeps those legacy fixtures
  // working without weakening the verified production path.
  if (!ctx || typeof ctx.command?.transform !== "function") {
    return Promise.resolve({ dispose: async () => undefined });
  }
  return ctx.command.transform((editor) => {
    editor.add(createStatsCommandDefinition(deps));
  });
}
