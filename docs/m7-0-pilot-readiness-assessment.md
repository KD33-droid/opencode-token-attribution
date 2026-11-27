# M7-0 — Pilot Readiness Assessment

**Project:** `<project>`
**Mode:** Build — documentation-only persistence of the completed Plan-mode assessment.
**Status:** assessment complete; no remediation or pilot execution authorized by this document.

## Executive summary

The correlator is a well-engineered, honest, local-only instrumented alpha with strong automated verification and disciplined accounting/privacy design.

It is not self-serve or release-ready: setup is manual and partly contradictory, real-provider/live-workload evidence is thin, and the most visible user surface (`/ta-stats`) depends on cleanup-only snapshots and an unverified dismissal key.

A small, guided, instrumented pilot is appropriate and is the fastest way to retire those unknowns.

**Verdict: READY FOR PILOT WITH CONDITIONS.**

## Current product capabilities

- Correlates prompts, events, tool hooks, assistant usage; immutable measured output; exact-conserving estimated tool allocation.
- Quarantines conflicting/malformed usage as unavailable; schema v2 snapshots with closed 20-code finality reasons.
- MCP rollups are derived, run-wide, estimated, explicitly non-additive.
- Read-only CLI report (`npm run report`) and native TUI command `/ta-stats` via dialog; no model turn or synthetic message.
- Local-only JSONL sinks; no telemetry/network; content-free boundary projections.

## Readiness by workstream

### A — Installation & onboarding

No P0.

P1 findings:
- No uninstall/rollback procedure.
- Docs still say "expect v2.4.1" while runtime is 2.4.2.
- `AGENTS.md` forbids global config edits but the integration report documents one.
- TUI restart requirement is buried.
- Log-path divergence is undocumented.

Evidence:
- `quickstart.md`: 22, 79, 176–177.
- `AGENTS.md`: 42.
- `actual-opencode-integration-report.md`: 8–38.
- `opencode-2.4.2-compatibility-verification.md`: 77.

### B — Reliability

Strong fixture/replay evidence, weak live evidence.

Gaps:
- No real-provider end-to-end run.
- No live compaction, interruption, long-running, or SIGKILL cleanup.
- MCP evidence is one local tool/call.
- Multi-session evidence is short and sequential.

Evidence:
- `phase-5-isolated-validation-report.md`: 95–101.
- `phase-3e-report.md`: 38–42, 96.
- `phase-4c-3-contract.md`: 91.

### C — Privacy

No P0.

P1 findings:
- Raw `error.name` written to sinks without the documented allowlist (`index.ts`: 239–243, 340–343; observer: 157).
- No retention/rotation/deletion policy.
- Artifact file modes rely on umask.

Positive findings:
- No egress code.
- Strong allowlist projectors.
- Bounded serializer.
- Clean scans.

Evidence:
- `src/collect/allowlist.ts`: 35–69.
- `src/allocation/serializer.ts`: 17–56.
- `output-guide.md`: 33.

### D — UX/docs

No P0.

P1 findings:
- First-run usually shows "no data for this session" beside run-wide numbers with no "not this session" label.
- Output N (measured) reads like total usage.
- Two unallocated figures.
- Status without reason.
- TUI restart is buried.
- Docs claim the TUI reads the same log as `npm run report` although resolution order can diverge.
- Stale test counts (624 vs 635).

Evidence:
- `format-snapshot.ts`: 394–399, 479–535.
- `quickstart.md`: 158, 173–177, 136–141.
- TUI fix report: 37.

### E — Independent review

- No evidenced critical blocker.
- Maturity is high for an instrumented alpha, operational maturity is low.
- 2–3 users is appropriate; start with two.

## Critical blockers

None evidenced as product defects.

The B-agent "P0s" are better treated as pre-pilot conditions below, not reasons to stop.

## High-priority risks and non-blocking limitations

High-priority risks:
- Setup ambiguity and global-config contradiction.
- No rollback.
- Version drift.
- Cleanup-only snapshots in normal sessions.
- Escape dismissal unverified.
- Real MCP/concurrency/compaction/interruption gaps.
- Privacy `error.name` and retention.
- TUI log-path divergence.
- Comprehension of labels.

Non-blocking limitations:
- Estimated-only tool/MCP values.
- No input/reasoning/cache/cost.
- No timeline/per-run ID.
- Bounded eviction drops (disclosed).
- No packaging/commits/LICENSE/CI.
- Terminal/theme and long-summary stress untested.
- SDK pinned 2.4.1 vs runtime 2.4.2.
- Built-in `/stats` not re-opened in 2.4.2 probe.

## Installation readiness

Guided pilot only.

Conditions:
- One canonical setup doc.
- Explicit backup/hash procedure.
- Environment override for both consumers.
- TUI restart explicitly stipulated.
- Lock artifact and versions.

## Privacy readiness

Fundamentally safe for ordinary development workloads if users self-scan artifacts and delete `.smoke/` after the pilot.

No credentials in repo/logs.

## Real-world testing gaps

Must be expected and collected, not assumed away:
- Real provider.
- Compaction.
- Interruptions.
- MCP-heavy sessions.
- Multi-session concurrency.
- Long sessions.
- Failure and recovery.

## Proposed pilot protocol (2–3 users)

1. Freeze one checkout, record hashes, Node ≥22, one OpenCode version, pinned SDK.
2. Sanction exactly two setup paths:
   - Isolated HOME + fixture (safe, low realism).
   - Supervised real-config edit with consent, backup, hash.

   Provide or supervise a real-credential-under-isolated-HOME run.
3. Each user runs:
   - Short session reaching cleanup.
   - MCP session.
   - Subagent/parallel session.
   - Longer interactive session observing the "no snapshot yet" state.
4. TUI checks:
   - Autocomplete exactly one `/ta-stats`.
   - Dialog title/body/labels.
   - Dismissal key actually observed.
   - Built-in `/stats` still works.
   - Inbox/synthetic count 0.
   - Message count unchanged by command.
5. Privacy:
   - Users scan shared artifacts.
   - Share only allowlisted JSONL/report text.
   - Delete artifacts after.

## Success criteria and feedback

### Must-pass safety gates

Any failure pauses the pilot:

- Plugin loads.
- No unauthorized global config change.
- Schema v2 snapshots.
- No invented/inflated measured values.
- No final snapshot with conservation violation.
- MCP never added to totals.
- No prompt/argument/result/credential/path leak.
- No UI crash.
- No extra model turn.
- Built-in `/stats` unaffected.

### Learning targets

- At least 2/3 users produce one clean snapshot from their own session readable via both CLI and TUI.
- Dismissal behavior documented.
- At least one MCP and one subagent session yield interpretable reason codes.
- Users correctly classify measured vs estimated vs unavailable.

### Feedback collection

Structured debrief:
- Expected vs observed.
- Trust.
- Ability to state figure classes.
- Prioritized issues.
- Terminal size/theme.
- Exact setup steps that failed.

## Prioritized backlog

### P0 — Must fix before pilot (conditions)

- One canonical setup/verification/rollback doc; mark old integration report historical.
- One supervised real-provider end-to-end run (snapshot → report → `/ta-stats`).
- Freeze versions/artifact; set environment override for both consumers; document TUI restart.
- Set explicit expectation that snapshots appear only after cleanup.
- Privacy mitigations: artifact deletion step, no credentials in artifacts, self-scan protocol.

### P1 — Should fix soon

- Escape verification.
- Reconcile raw `error.name` allowlist.
- Retention/rotation policy.
- Align docs (v2.4.2, test counts, stale plan banner, troubleshooting, terminology glossary).
- Unify log-path guidance.
- Live MCP/concurrency probes.

### P2 — Can wait

- Packaging/installable artifact.
- Node 22 fresh-clone matrix.
- File modes.
- Fixture "test-only" banners.
- Long-summary/theme stress.
- Built-in `/stats` recheck.
- SDK pin bump after authorization.

## Final verdict

**READY FOR PILOT WITH CONDITIONS.**

No engineering blocker justifies postponing a 2–3 user guided pilot; the conditions above are what make the evidence credible and the experience safe.

Do not package, publish, or expand scope.
