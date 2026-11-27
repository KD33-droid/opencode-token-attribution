# `/ta-stats` interactive TUI output diagnosis

**Status:** diagnosis only. No source, test, config, dependency or global-config change. No fix implemented.
**Conclusion:** the typed command **does reach the handler**; the failure is that `session.synthetic` is an input/context delivery mechanism, and the TUI renders synthetic messages only as a short notice using `description`, never the `text` containing the attribution summary. The server-command API has no direct text-return channel. The correct native fix is a small **TUI plugin** command using the pinned TUI `ui.dialog.alert` / `ui.toast` surface, not another server command.

## 1. Actual TUI invocation evidence

Observed in the live environment (read-only API and local logs):

- The user's session `<session-id>` has an inbox item with the exact handler-generated text:
  `Token Attribution — no completed snapshot available yet. Snapshots are written when the plugin cleans up.`
  - It is `type:"synthetic"`, `description:"token-attribution stats"`, `delivery:"steer"`, `sessionID` equals the session ID, created at `1795692551125`.
  - This text is produced only by `src/report/stats-command.ts`; the prior headless test session was a different ID and was deleted. This is strong evidence that typed `/ta-stats` invoked our handler.
- The correlator log for that same session contains three `session.inbox.enqueued` events and no user message entries; `/api/session/{id}/message` is empty. A slash command does not create a user message, which matches the observed shape.
- Binary evidence (installed v2.4.1, offsets in `<opencode-binary>`):
  - `@173856697`: TUI submit for a slash command calls `session.command({ sessionID, name: Qt.name, text: Qt.arguments, ..., delivery })`.
  - `@170813210`: endpoint summary is "Execute a slash command callback immediately".
  - `@179668512`, `@179669534`: server `Command.execute` looks up the registered definition and calls its `execute` with `{ sessionID: session.id, prompt: {text,...}, delivery: delivery ?? "steer" }`.
- Therefore **failure stage A (typed command never invokes handler) is ruled out**. There is no dedicated handler marker, but the unique synthetic text is sufficient evidence.

Pinned API: `CommandDefinition.execute: (input) => Promise<void>` (`node_modules/@opencode/plugin/dist/promise/command.d.ts:6-15`); the adapter discards the return value (`adapter.js:244-252`). A server command cannot return text directly.

## 2. Handler execution and delivery behavior

- The handler received the correct `sessionID` (the inbox item's `sessionID` matches the session) and delivered exactly one synthetic item. `delivery:"steer"` and `resume:false` were applied.
- No model turn was generated: message list remained empty before/after, consistent with the Milestone 6 headless result.
- `ctx.session.synthetic` is documented in the binary at `@170814174` as: **"Durably admit synthetic session input and schedule execution unless resume is false."** This is session *input*, not a user-facing output primitive.
- `session.synthetic` is a durable event (`@170319247`, `@179529008`) and is appended to client session state as a message of type `synthetic` (`@171280534`, `@179529008`). So delivery is consumed by the TUI state layer — failure stage B (delivery not consumed) is not the issue.
- Failure is at stage **C**: the TUI does not render the synthetic `text` as conversation content.

## 3. Why the text is invisible — TUI renderer evidence

Binary evidence from the installed v2.4.1 TUI bundle:

- `@174038742`: message type dispatch routes `system`, `synthetic` and `skill` to the same renderer (`vd`).
- `@174043229`: in `vd`, for `synthetic`, the displayed title is `r.message.description ?? ""`; special metadata `source` values (`subagent`, `shell`, `codemode`) produce compact one-line rows using that title/state.
- `@173707103`: the fallback `Notice` component renders `children` (here the description) with an icon — it never reads `message.text`.
- `@178814672`: for model context, synthetic messages become `[Synthetic context]: <text>`.
- `@179655561`: for agent input, `case "synthetic"` becomes a **user-role** message with `content: e.text`.

Together these prove synthetic text is treated as **context/input**. The only user-visible representation is a short notice built from `description` (ours is `"token-attribution stats"`), not the attribution summary. If the user did not notice that small line, the command appears to produce nothing.

No metadata flag was found that makes the TUI render arbitrary synthetic text as a normal message. Putting the summary into `description` would be an undocumented workaround (and likely one-line/truncated), not a supported output channel.

## 4. Mechanism comparison (verified against v2.4.1 only)

| Mechanism | Verified behavior | Suitable for `/ta-stats`? |
|---|---|---|
| Server plugin command `ctx.command.transform` + return text | `execute` returns `Promise<void>`; result discarded (`command.d.ts:6-15`, `adapter.js:244-252`, binary `@179668512`) | **No direct output.** Current situation. |
| `ctx.session.synthetic({sessionID,text})` | Admits input; inbox + event + TUI state message; renderer shows description only (`@170814174`, `@174043229`) | **No** — input/notice, not visible summary. |
| `ctx.session.prompt(...)` | Schedules agent-loop execution (`@170813210`; endpoint summary) | No — causes an unnecessary model turn and risks fabrication. |
| Custom command file (prompt template) | Commands are prompt-driven and enter the agent loop | No — same model-turn problem. |
| TUI plugin `KeymapCommand` with `slash` + `ui.dialog.alert` / `ui.toast.show` | Pinned: `node_modules/@opencode/plugin/dist/tui/context.d.ts:343-369` (`slash`, `run`), `:289-343` (`dialog.alert`, `toast.show`), `:425-431` (`router.current()`) | **Yes — closest supported native mechanism.** Runtime check still required. |
| TUI plugin `ui.panel` contribution | Pinned `:432-441`, slot API `:141-176` | Possible for a richer persistent panel, but larger change. |

## 5. Root cause

**Primary:** stage **C** — the synthetic message is delivered and consumed, but the TUI renders only its `description` notice, not `text`.

**Contributing architectural cause:** stage **D** — a server command registered through `ctx.command.transform` is the wrong category for a command whose purpose is direct user-facing text. The verified server-command contract is "run a callback immediately" with a `void` result; built-in commands that need visible output inject prompts into the agent loop. Our command used the only adjacent API (`session.synthetic`) that admits session input, which the TUI deliberately treats as context.

Not the cause: plugin loading, command discovery, session ID, handler invocation, argument handling, or delivery failure.

## 6. Smallest recommended fix

1. Add a TUI plugin entrypoint inside the existing local plugin directory: `plugins/token-attribution-correlator/tui/index.ts`, exporting a `@opencode/plugin/tui` `define` plugin. Verified resolver evidence: binary `@170682516` maps local plugin `tui` to `<plugin-dir>/tui` (`t(["tui"])`); `@180636295` sets `features.tui` and `@173581388` loads active plugins with that feature. The existing global config entry should not need another plugin line.
2. Register a `KeymapCommand` with `slash: { name: "ta-stats" }` and a `run()` that:
   - obtains the current session ID from `ctx.ui.router.current()` when `type === "session"` (pinned `:116-127`, `:429-431`);
   - reads the attribution JSONL with the same pure `selectLatestSnapshot` and `formatStats` helpers (no new engine logic);
   - displays the result with `ctx.ui.dialog.alert({ title: "Token Attribution", message: text })` (pinned `DialogAlertOptions` at `:288-291`), or `ui.toast.show` for very short notices.
3. Remove the server-side `ta-stats` command registration (or rename it to a non-slash API name) to avoid two competing slash entries. Keep the handler/formatter pure code reused by the TUI plugin.
4. Keep it read-only, no model turn, no engine/accounting change, no new dependency.
5. Validate in the real interactive TUI: confirm autocomplete, actual visible multi-line text, no model turn, and that built-in `/stats` is unchanged.

A persistent `ui.panel` contribution is a viable richer alternative but is not the smallest fix.

## 7. Remaining uncertainties

- Whether `ui.dialog.alert` renders the complete multi-line summary without truncation in this exact build — pinned API, **runtime unverified**.
- Whether adding `tui/index.ts` to the existing local plugin path is detected without a config edit — strong binary resolver evidence, **runtime unverified**.
- How the TUI process resolves the attribution log path (env override vs cwd default) needs an explicit, deterministic choice before implementation.
- Whether retaining a renamed server command is useful for headless API consumers; current tests cover the server command and would need deliberate updates if it is removed.
- TUI hot-reload behavior for a newly added TUI entrypoint was not exercised.

## 8. Can implementation proceed safely?

**Yes, as a small, separately authorized fix** — it reuses existing pure logic, has pinned APIs for every step, and requires one runtime TUI check. It must not be folded into this diagnosis task. No implementation is authorized by this document.

## 9. Confirmation of no changes

- Project source, tests, fixtures, package metadata and docs other than this report were not modified.
- Global config hash remained `6ce8b00ea288b142e8ff3815d17968c127b5a63277c94e4fee00656e5df78933` throughout diagnosis.
- No credentials, prompts, tool arguments or tool results were copied into this report or sent anywhere; no commits or publishing.
