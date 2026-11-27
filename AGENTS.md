# Agent instructions — granular token attribution project

Scope for all agents working in this repository.

## Model and agent workflow

- `opencode/hy4-flash-free` is the primary orchestrator and implementation model.
- `opencode/nemotron-3.5-lightning-free` is the secondary reviewer/worker.
- Use subagents for meaningful parallel work. Each agent must have a defined scope and deliverable.
- Avoid overlapping file ownership. The main agent owns all project files and owns integration and final verification.
- Before every major task, identify the model, agent assignments, and Plan/Build mode.

## Technical constraints

- OpenCode V2 only. Target OpenCode CLI 2.4.1 initially.
- Use `@opencode/plugin@2.4.x`. Never use `@opencode-ai/plugin@1.x`.
- Do not implement V1 compatibility. Do not use V1 config keys, events, or hook names.
- Verify API claims against pinned sources (installed declarations / exact version tag). Record them in `docs/api-verification.md`.
- Avoid undocumented or assumed APIs.

## Attribution discipline

- Never fabricate measured token data.
- Every attribution value must carry a classification: `measured`, `estimated`, or `unavailable`.
- Per-tool and per-MCP token numbers must not be called `measured` when the runtime does not provide the measurement.
- Never add cumulative usage to per-request usage; avoid double-counting.
- Treat subagent, compaction, and retry attribution explicitly.

## Privacy

- Local-only. No external telemetry.
- Never log raw prompts, tool arguments, tool outputs, credentials, or unnecessary absolute paths.
- Redact at collection boundaries.

## Testing

- Run actual tests and report results honestly. No fabricated test results.
- Prefer deterministic fixtures. No unnecessary external tokenizer or network dependencies.

## Config safety

- Never modify the user's global OpenCode config (`~/.config/opencode/opencode.jsonc`).
- Use only the isolated project-local development configuration for smoke tests.

## Current phase

Phase 5 Build: truthful top-level documentation and a read-only snapshot report reader. Baseline: Phase 4C-3 CONDITIONALLY ACCEPTED (implementation complete and verified; independent review waived by configuration, not performed), typecheck PASS, 590/590 tests PASS, 11 credential-free runtime scripts PASS, schema v2, no commits (see `docs/phase-4c-3-report.md`). Reporting UI, dashboards, pricing, tokenization-based estimation, cost figures and telemetry remain out of scope.
