# Milestone 6 — Gate M6-0 runtime feasibility probe report

**Status:** probe complete. No attribution command, engine change, formatter change, dependency, config change, commit or publication. The frozen plan and test catalog were not modified.
**Scope:** resolve the three runtime uncertainties blocking Milestone 6 Build authorization: plugin command dispatch, command-name conflict, and synthetic output delivery.

## Gate decision

**READY WITH COMMAND-NAME RESTRICTION.**

Dispatch and output delivery are verified at runtime. The plugin command name `stats` is occupied by a built-in OpenCode TUI command; typed-input precedence could not be observed in a headless probe. Build may proceed with `/ta-stats` as the authoritative command name; do not claim reliable native `/stats` behavior.

---

## 1. Runtime environment

- Project: `<project>` (local checkout, no commits, files untracked).
- OpenCode CLI: `v2.4.1`; `@opencode/plugin@2.4.1`; local SDK declarations inspected for `command.d.ts`, `plugin.d.ts`, `adapter.js`, `registration.d.ts`, and generated client types.
- Probe config: temporary credential-free config in the isolated HOME, registering only `/tmp/.../project/plugins/m6-probe`.
- Synthetic provider: the existing local OpenAI-compatible fixture on `127.0.0.1:8765` with `apiKey:"fake"`; no external network, no real credentials.
- Server: `opencode serve --hostname 127.0.0.1 --port 877x`; commands dispatched with `opencode api --server http://127.0.0.1:877x` using the server-issued password.
- Probe plugin: temporary `plugins/m6-probe/index.ts` inside the isolated project copy; registered via `ctx.command.transform(editor => editor.add(...))`, wrote append-only JSONL markers to `$SMOKE/logs/m6-probe.jsonl`, and called `ctx.session.synthetic({ sessionID, text, description, resume:false })`.

## 2. Isolation verification (observed)

- `SMOKE="$(mktemp -d <smoke-dir>)"`; isolated `HOME="$SMOKE/home"`.
- `opencode debug paths` showed:
  - `home <smoke-dir>/home`
  - `data <smoke-dir>/home/.local/share/opencode`
  - `config <smoke-dir>/home/.config/opencode`
  - `state <smoke-dir>/home/.local/state/opencode`
  - `cache <smoke-dir>/home/.cache/opencode`
  - `log <smoke-dir>/home/.local/share/opencode/log`
  - `db <smoke-dir>/home/.local/share/opencode/opencode.db`
- `opencode debug config --standalone` listed the probe config document and the absolute path to the probe plugin; no global config.
- Global config mtime/hash unchanged throughout (see §8).

## 3. Registration results (observed)

Lifecycle markers, in order:

```
{"event":"module_load"}
{"event":"setup_enter"}
{"event":"setup_ok"}
```

Notes:

- The plugin module was loaded at server startup, but `setup()` ran only after the first real session prompt. Registration therefore occurred on first session activity, not at server boot. This is a runtime observation, not an API assumption.
- `GET /api/command` after setup returned built-ins `init`, `review`, `goal`, `automation`, plus both probe commands:

```
{"name":"stats","description":"M6-0 runtime feasibility probe"}
{"name":"ta-stats","description":"M6-0 runtime feasibility probe"}
```

- Both definitions appeared with their descriptions, confirming `editor.add` registration and command discovery through the server catalog.
- `POST /api/session/{sessionID}/command` with either name produced no HTTP error; the server accepted both dispatch requests.

## 4. `/stats` dispatch results (observed)

Handler marker from `POST /api/session/{sid}/command` with `{"name":"stats","text":""}`:

```
{"event":"execute","name":"stats","sessionID":"<session-id>","prompt":{"text":""},"delivery":"steer"}
{"event":"synthetic_ok","name":"stats","sessionID":"<session-id>"}
```

- Handler reached; `sessionID` was the exact dispatched session ID.
- Invocation context shape matched the pinned declaration: `prompt` object with `text`, and `delivery:"steer"` when not supplied.
- `synthetic_ok` shows `ctx.session.synthetic` resolved without throwing.
- With `{"name":"stats","text":"payload-xyz"}` the handler recorded `"prompt":{"text":"payload-xyz"}`, confirming raw argument delivery via `prompt.text`.
- **Name conflict:** the API catalog entry for `stats` carried the probe description, so at the server registry level there was no collision with the built-in TUI command. However, the installed binary contains a built-in TUI command `opencode.stats` with slash name `stats`. Typed-input precedence in the TUI was **not** observed, so `/stats` cannot be certified reliable.

## 5. `/ta-stats` dispatch results (observed)

Handler marker from `POST /api/session/{sid}/command` with `{"name":"ta-stats","text":"payload-xyz"}`:

```
{"event":"execute","name":"ta-stats","sessionID":"<session-id>","prompt":{"text":"payload-xyz"},"delivery":"steer"}
{"event":"synthetic_ok","name":"ta-stats","sessionID":"<session-id>"}
```

- Reached reliably in repeated fresh sessions.
- Correct session ID, raw argument text, and `delivery:"steer"`.
- Synthetic call resolved successfully.
- No built-in `ta-stats` command was found in the catalog, so `/ta-stats` is the safe name.

## 6. Synthetic output visibility evidence (observed)

After dispatching `ta-stats`, `GET /api/session/{sid}/inbox` returned exactly one entry:

```
{"data":[{
  "id":"msg_21786a821001GqHxyT8XfszrUo",
  "sessionID":"<session-id>",
  "time":{"created":1795691030561},
  "type":"synthetic",
  "payload":{
    "text":"M6-0 VISIBILITY PROBE (ta-stats) — synthetic output successfully delivered",
    "description":"m6-0 probe"
  },
  "delivery":"steer"
}]}
```

- Exact synthetic text present in the correct session, once (no duplication).
- `grep -c "M6-0 VISIBILITY"` on the inbox response = **1**.
- No error marker; no `synthetic_error` event in any run.
- `GET /api/session/{sid}/message` did **not** contain the synthetic text. Its lone "M6-0" occurrence was the user's setup prompt. Synthetic output lands in the **inbox**, not the message history. This is an important implementation constraint for Build.
- Pinned SDK evidence: `SessionSynthetic` is a durable event (`node_modules/@opencode/client/dist/promise/generated/types.d.ts:1951-1969`) with `data.text`, and `session.synthetic` is a subscribable event type. The inbox entry plus durable event are the delivery route; TUI consumption of that route was not directly observed in this headless probe.
- A typed-slash headless check (`opencode run --standalone -m fake/tool "M6-0 typed slash: /stats"` and the `/ta-stats` variant) produced only normal model turns and **no** handler markers. Headless prompts do not parse slash commands; this does not disprove TUI dispatch, but it means TUI typed-input behavior remains unverified.

## 7. API behavior actually observed vs assumed

| Question | Observed | Not observed / assumption |
|---|---|---|
| Registration via `ctx.command.transform` | Yes, both names added, descriptions listed | — |
| Setup timing | On first session prompt, not server startup | — |
| Dispatch via API `POST /api/session/{id}/command` | Yes, both names | TUI typed-slash dispatch |
| sessionID in invocation | Exact dispatched ID, every run | — |
| Arg text | Raw string in `prompt.text` | — |
| `delivery` | `"steer"` when omitted | `"queue"` path |
| Synthetic delivery | Inbox entry with exact text, correct session, once, no error | Visible TUI rendering; duplication under concurrent delivery |
| Message history | Synthetic absent from `/message` | — |
| Built-in `/stats` conflict | Server registry had no conflict | TUI typed-input precedence |
| Cleanup `registration.dispose()` | Code path present in probe plugin; not observed to run | Actual cleanup invocation |

## 8. Limitations

- No TUI was available in this headless environment; **literal on-screen visibility was not observed**. Delivery into the session inbox and the pinned durable `session.synthetic` event are the strongest available evidence.
- Typed-slash precedence between the built-in TUI `stats` command and the plugin `stats` server command is unverified; restrict implementation to `/ta-stats`.
- Headless prompts do not dispatch slash commands; the typed-slash checks were negative but inconclusive for TUI behavior.
- Setup ran only on first session prompt; command registration is not available before any session activity.
- `delivery:"queue"`, multi-location visibility, TUI error surfacing, concurrent duplicate dispatch, and cleanup disposal were not exercised.
- The probe used a harmless fixed marker string, not attribution metrics. No engine, formatter, CLI, or tests were touched.

## 9. Cleanup confirmation

- Only probe-created paths under `<smoke-dir>` were removed, including the isolated HOME, project copy, logs and temp config. `temp_removed=yes`; the pointer file `<smoke-dir>` was removed.
- No files in the project checkout were created, modified or deleted by the probe; only this report was added afterward.
- Global config unchanged:
  - mtime `2026-11-25 12:52:34.052654926 +0530`
  - sha256 `7403df735c4a05dba92e5042f3009d0fedebb0f0c1bd1880e63e9c554712e3d9`
- Git status: `master`, no commits; project files untracked. No publishing.

## 10. Gate decision and Build implications

**READY WITH COMMAND-NAME RESTRICTION.**

- Dispatch verdict: **verified** (API `session.command` path, both commands).
- Output-delivery verdict: **verified at session state level** (inbox, exact text, correct session, no duplication/error); TUI pixel-level visibility remains unverified and must be stated as a limitation in any later Build report.
- Name verdict: use **`/ta-stats`** as the reliable command name. Do not implement or document `/stats` as reliable without a future in-TUI precedence check.
- Build must emit output via `ctx.session.synthetic({ sessionID, text })` and must not expect the text to appear in the message history.
- Stop here. Await explicit authorization to implement the actual attribution command.
