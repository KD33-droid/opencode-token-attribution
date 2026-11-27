# Milestone 6 `/stats` test catalog (FROZEN planning proposal)

**Status:** planning only. Every row is a proposed Build test; no test has been implemented.
Fields: ID | Contract requirement | Module | Initial state | Stimulus/permutation | Expected behavior | Invariants | Type | Existing coverage | Proposed addition | Runtime assumptions.

| ID | Requirement | Module | Initial state | Stimulus | Expected | Invariants | Type | Existing | Proposed | Runtime deps |
|---|---|---|---|---|---|---|---|---|---|---|
| M6-01 | Verified registration API | plugin index | stub ctx with command.transform | setup() then cleanup() | one `stats`/`ta-stats` definition added; `registration.dispose()` called | no engine mutation; no duplicate registration | unit | none | new stub test | none |
| M6-02 | Invocation context | plugin command | stub invocation | call execute with sessionID + prompt.text | sessionID used verbatim; args parsed defensively or ignored if unspecified | no fabricated session ID | unit | none | new | none |
| M6-03 | Name precedence | plugin + runtime | isolated HOME, fake provider | type `/stats` and `/ta-stats` in probe | record which callback fires; if `/stats` built-in wins, `/ta-stats` is authoritative | no false claim of `/stats` reachability | runtime probe | none | new, conditional | command dispatch reachable in probe |
| M6-04 | Synthetic output visibility | plugin + runtime | isolated session | execute command emitting synthetic text | text visible in session context/conversation | no model turn scheduled | runtime probe | none | new, conditional | synthetic rendering observable |
| M6-05 | Latest valid snapshot | select-snapshot | JSONL with setup, snapshot, cleanup lines | selectLatestSnapshot(text) | last valid snapshot returned | no line-order side effects; malformed ignored | unit | Phase 5 CLI tests | extract + new test | none |
| M6-06 | Mixed v1/v2 | select-snapshot | v1 then v2 snapshot lines | select | v2 selected; schemaVersion displayed | v1 not presented as current | unit | Phase 5 CLI-02 | new | none |
| M6-07 | No/malformed snapshot | select-snapshot | no snapshot lines; malformed JSON | select | undefined returned | no fabricated snapshot | unit | Phase 5 CLI-03 | new | none |
| M6-08 | CLI unchanged | scripts/report.ts | temp JSONL from Phase 5 fixtures | spawn report script | same output/exit codes as baseline | Phase 5 CLI behavior preserved | integration | phase5-report-cli | rerun unchanged | none |
| M6-09 | Current session priority | formatStats | snapshot with current + other session | currentSessionID set | CURRENT block uses matching sessionID | no cross-session token pooling | unit | none | new | none |
| M6-10 | Classification labels | formatStats | measured step + estimated rows + unallocated | format | measured/estimated/unallocated labels explicit | no estimated shown as measured | unit | phase5-format-01 | new | none |
| M6-11 | No measured input | formatStats | snapshot with no input field | format | "not in snapshot — unavailable"; never 0 | no inferred input | unit | none | new | none |
| M6-12 | Unavailable/unallocated | formatStats | unavailable call + conflicted step + unallocated | format | counts and reasons only; no token magnitude for unavailable | no fabricated values | unit | phase5-format-01 | new | none |
| M6-13 | Conservation warning | formatStats | one step equalsOutput false | format | explicit conservation warning only when false | warning not emitted for clean steps | unit | none | new | none |
| M6-14 | MCP non-double-count | formatStats | mcpRollups with allocated; tool allocation present | format | MCP labelled derived/run-wide/not addend; not added to tool total | no double counting | unit | phase5-format-01 | new | none |
| M6-15 | Finality reasons | formatStats | status incomplete with two reasons | format | status/reasons before numbers; closed messages only | no raw detail; deterministic ordering | unit | phase5-format-01 | new | none |
| M6-16 | Historical v1 | formatStats | schemaVersion 1 with unresolved/high rollup | format | historical-only line; no current figures | deprecated values not trusted | unit | phase5-format-02 | new | none |
| M6-17 | Privacy | formatStats | sentinel IDs/names in non-authoritative fields | format + serialize | no sentinel, path, credential in output | safe scalars only | unit | phase5-format-05 | new | none |
| M6-18 | Determinism | formatStats | identical snapshot object, shuffled array order | format twice | byte-identical output | sorted canonical arrays | unit | phase5-format-04 | new | none |
| M6-19 | Missing snapshot | command handler | empty/missing JSONL | execute | one-line "no attribution snapshot available yet" via synthetic | no error thrown to user; no fabricated data | unit | none | new | none |
| M6-20 | In-progress session | command handler | snapshot without current session | execute | "no completed snapshot data yet" + run-wide summary | not presented as current session | unit | none | new | none |
| M6-21 | Read-only, no model turn | command handler | temp JSONL fixture | execute | no writes, no session.prompt, no tool call, no model call | no engine mutation | unit | none | new | none |
| M6-22 | Malformed data | command handler | malformed lines + incomplete snapshot | execute | defensive handling; closed messages; no crash | no raw JSON dump | unit | none | new | none |
| M6-23 | Session isolation | command handler | snapshot with two sessions | execute for each session | only current session block changes | no cross-session leakage | unit | none | new | none |
| M6-24 | Runtime command output | plugin + isolated runtime | fresh HOME, synthetic model, generated attribution log | invoke reachable command; inspect session context | readable stats text; labels preserved; no sensitive strings | no model turn; no global config change | runtime probe | none | new, conditional | command dispatch + synthetic visible |

## Runtime validation approach

1. Fresh temp HOME and project-local config; no global config modification.
2. Credential-free fake model fixture on localhost; no external services.
3. Generate an attribution snapshot first via a short session and cleanup (Phase 5 pattern).
4. Invoke the reachable command via the supported client/API path available headlessly; if slash dispatch is TUI-only, record M6-03/M6-04/M6-24 as NOT TESTED rather than claiming runtime support.
5. Inspect session context/messages for synthetic output; assert no model turn was scheduled.
6. Privacy scan: prompts, args, results, paths, credentials, key headers must not appear.
7. Clean up only temp artifacts; verify global config hash/mtime unchanged.

## Notes

- Unit/integration tests use stub `ctx.command.transform` and temp JSONL; no runtime claims.
- Runtime probes are conditional gates: failure blocks in-conversation `/stats` implementation; do not fall back to `session.prompt` without authorization.
- All 602 existing tests and Phase 5 CLI tests must remain green.
