/**
 * Milestone 6 corrective fix — native TUI `/ta-stats` command.
 *
 * The server-side command and `session.synthetic` were removed because the
 * TUI renders synthetic input only as a short notice and never displays its
 * text. This TUI plugin uses the pinned KeymapCommand slash API and displays
 * the already-pure attribution summary through `ui.dialog.alert`. It performs
 * no writes, no model turn, no synthetic session input and no network access.
 */
// Type-only import: `Plugin.define` is an identity function in 2.4.1
// (node_modules/@opencode/plugin/dist/tui/plugin.js). Avoiding the runtime
// barrel also avoids an undeclared `solid-js` dependency in plain Node tests.
import type { Definition } from "@opencode/plugin/tui/plugin";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStatsText } from "../../../src/report/stats-command.ts";

const COMMAND_ID = "ta-stats.summary";
const COMMAND_NAME = "ta-stats";
const DIALOG_TITLE = "Token Attribution — /ta-stats";
const NO_SESSION = "Token Attribution — no active session is available in this TUI.";

/**
 * Resolve the attribution JSONL without hardcoding a checkout path.
 * Priority: plugin option -> env override (same convention as the server
 * plugin) -> cwd default -> user-home default (the server's actual location
 * when launched from HOME) -> path relative to this plugin entrypoint.
 */
function resolveAttributionPath(option: unknown): string {
  if (typeof option === "string" && option.length > 0) return resolve(process.cwd(), option);
  const override = process.env.OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG;
  if (typeof override === "string" && override.length > 0) return resolve(process.cwd(), override);

  const cwdPath = resolve(process.cwd(), ".smoke/attribution.jsonl");
  const homePath = resolve(homedir(), ".smoke/attribution.jsonl");
  const pluginPath = fileURLToPath(new URL("../../../.smoke/attribution.jsonl", import.meta.url));
  for (const candidate of [cwdPath, homePath, pluginPath]) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      // A missing/unreadable candidate is not evidence; try the next one.
    }
  }
  // The server plugin's canonical default is HOME-relative in this install.
  return homePath;
}

const definition: Definition = {
  id: "token-attribution-correlator-tui-stats",
  setup(ctx) {
    const attributionPath = resolveAttributionPath(ctx.options?.attributionLog);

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
            const result = buildStatsText(
              { attributionPath, readFile: (path) => readFileSync(path, "utf8") },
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
