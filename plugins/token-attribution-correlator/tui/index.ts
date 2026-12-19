/**
 * Native TUI `/ta-stats` command with live-session support.
 *
 * The correlator writes JSONL relative to its own process cwd, so the TUI
 * selects the candidate pair that actually contains the invoking session's
 * records before building a live snapshot. Falls back to a finalized snapshot
 * only when no live steps for that session exist.
 */
// Type-only import: `Plugin.define` is an identity function in 2.4.1.
import type { Definition } from "@opencode/plugin/tui/plugin";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLiveSnapshot } from "../../../src/report/live-snapshot.ts";
import { buildStatsText } from "../../../src/report/stats-command.ts";
import {
  selectLiveSource,
  type LiveSourceCandidate,
} from "../../../src/report/live-source.ts";

interface RegistrySnapshot {
  toolList: readonly unknown[];
  mcpList: { data?: readonly unknown[] } | null;
  refreshedAt: number;
}

function loadRegistry(attributionPath: string): RegistrySnapshot | null {
  const registryPath = resolve(dirname(attributionPath), "registry.json");
  try {
    const raw = readFileSync(registryPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.toolList) && (parsed.mcpList === null || (typeof parsed.mcpList === "object" && Array.isArray(parsed.mcpList.data)))) {
      return { toolList: parsed.toolList, mcpList: parsed.mcpList, refreshedAt: parsed.refreshedAt ?? 0 };
    }
  } catch {
    // Fall through to fallback
  }
  return null;
}

const COMMAND_ID = "ta-stats.summary";
const COMMAND_NAME = "ta-stats";
const DIALOG_TITLE = "Token Attribution — /ta-stats";
const NO_SESSION = "Token Attribution — no active session is available in this TUI.";

interface SourcePaths {
  attributionPath: string;
  ledgerPath: string;
}

function optionString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function sourcePaths(option: unknown, optionLedger: unknown): SourcePaths[] {
  const cwd = process.cwd();
  const explicitAttribution = optionString(option)
    ?? optionString(process.env.OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG);
  const explicitLedger = optionString(optionLedger)
    ?? optionString(process.env.OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG);
  const out: SourcePaths[] = [];
  const seen = new Set<string>();

  const add = (attributionPath: string, ledgerPath: string): void => {
    if (seen.has(attributionPath)) return;
    seen.add(attributionPath);
    out.push({ attributionPath, ledgerPath });
  };

  if (explicitAttribution !== undefined) {
    const attributionPath = resolve(cwd, explicitAttribution);
    add(attributionPath, explicitLedger !== undefined
      ? resolve(cwd, explicitLedger)
      : resolve(dirname(attributionPath), "ledger.jsonl"));
  }

  const candidates = [
    resolve(cwd, ".smoke/attribution.jsonl"),
    resolve(homedir(), ".smoke/attribution.jsonl"),
    fileURLToPath(new URL("../../../.smoke/attribution.jsonl", import.meta.url)),
  ];
  for (const attributionPath of candidates) {
    add(attributionPath, explicitLedger !== undefined
      ? resolve(cwd, explicitLedger)
      : resolve(dirname(attributionPath), "ledger.jsonl"));
  }
  return out;
}

function parseRecords(path: string): unknown[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

const definition: Definition = {
  id: "token-attribution-correlator-tui-stats",
  setup(ctx) {
    const candidates = sourcePaths(ctx.options?.attributionLog, ctx.options?.ledgerLog);

    // Load registry from the persisted file (created by server plugin)
    let registry: RegistrySnapshot | null = null;
    for (const candidate of candidates) {
      const loaded = loadRegistry(candidate.attributionPath);
      if (loaded !== null) {
        registry = loaded;
        break;
      }
    }
    if (registry === null) {
      // Fallback: try to get MCP list from TUI context
      let mcpData: readonly unknown[] | null = null;
      try {
        mcpData = ctx.data.location.mcp.server.list() ?? null;
      } catch {
        // Keep null so identity resolution reports an unavailable MCP catalog.
      }
      registry = { toolList: [], mcpList: mcpData === null ? null : { data: mcpData }, refreshedAt: 0 };
    }

    const dispose = ctx.ui.slot({
      append: "app",
      render: () => ctx.keymap.layer(() => ({
        mode: "global",
        commands: [{
          id: COMMAND_ID,
          title: "Token Attribution",
          description: "Show the latest token-attribution snapshot in a dialog",
          slash: { name: COMMAND_NAME },
          palette: true,
          run: () => {
            let sessionID = "";
            try {
              const route = ctx.ui.router.current();
              if (route.type === "session") sessionID = route.sessionID;
            } catch {
              // No active session route: show a readable message, never invent an ID.
            }
            if (sessionID.length === 0) {
              void ctx.ui.dialog.alert({ title: DIALOG_TITLE, message: NO_SESSION });
              return;
            }

            const loaded: LiveSourceCandidate[] = candidates.map((paths) => ({
              ...paths,
              attributionRecords: parseRecords(paths.attributionPath),
              ledgerRecords: parseRecords(paths.ledgerPath),
            }));
            const selected = selectLiveSource(loaded, sessionID) ?? loaded[0];
            const liveSnapshot = buildLiveSnapshot(
              selected.ledgerRecords,
              selected.attributionRecords,
              registry,
              sessionID,
            );
            const result = buildStatsText(
              { attributionPath: selected.attributionPath, liveSnapshot },
              { sessionID },
            );
            const message = result.text.length > 0 ? result.text : NO_SESSION;
            void ctx.ui.dialog.alert({ title: DIALOG_TITLE, message });
          },
        }],
      })),
    });

    return () => dispose();
  },
};

export default definition;
