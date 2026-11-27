# Tools/MCP `None` cross-system fix — investigation and implementation report

**Status:** a concrete, reproducible failure mechanism was established from source and controlled records; target-system confirmation is still required. Fix implemented and verified. No engine accounting redesign, config, dependency or commit change.

## 1. Root cause mechanism

The correlator merges tool-hook and durable-event records by the native triple `(sessionID, assistantMessageID, callID)` (`src/tools/correlator.ts`). `docs/api-verification.md:124` explicitly records that hook `messageID` equalling durable `assistantMessageID` was **runtime-observed in the development fixture but is not pinned as a general OpenCode guarantee**.

On a system where those identifiers differ:

1. The hook record is created with the hook `messageID`, has valid `codemodeConfirmed`, weight and MCP namespace facts, but is not associated with the measured step.
2. The durable-event record is created with the event `assistantMessageID`, is associated with the measured step, but defaults `codemodeConfirmed: false`.
3. Finalization filters calls by `sessionID + assistantMessageID` (`plugins/token-attribution-correlator/index.ts`; `src/report/snapshot.ts`), so only the durable record attaches to the step.
4. A durable-first call with `codemodeConfirmed: false` is not allocation-eligible; its allocation row is absent/unavailable and its MCP namespace facts are absent.
5. The compact formatter omits unavailable estimates, so `/ta-stats` shows `Tools: None` and `MCP: None` despite real activity.

This is a correlation-boundary defect, not a formatter defect. The intern's own system was not inspected, so alternative causes on that machine are not excluded. Confirmation requires its content-free attribution JSONL showing two `assistantMessageID` values for one `callID`. The fix addresses this proven mechanism without assuming it is the only possible cause of `None`.

## 2. Fix implemented

- Added `src/tools/cross-channel.ts` with pure `reconcileCrossChannelCalls()`.
- Called it once at finalization before allocation and snapshot record generation in `plugins/token-attribution-correlator/index.ts`.
- The helper groups by `(sessionID, callID)` and, only for an unambiguous group with exactly one durable-bearing record and exactly one hook-confirmed record with a different `assistantMessageID`, promotes the hook's identity/eligibility facts onto the durable record:
  - `codemode`, `codemodeConfirmed`, `weight`, `toolName`, `agent`, `namespaceRaw`, `registeredID`.
- The durable record remains the identity, lifecycle, terminal and usage authority. No terminal, lifecycle, measured output or allocation value is overwritten. The duplicate hook record is dropped so no call is counted twice.
- Ambiguous groups are left unchanged: multiple durable records, multiple hook-confirmed records, or an already-confirmed record for the anchor identity. No identity is guessed.
- No raw prompts, arguments, results, paths or credentials are introduced. The promoted record carries the content-free evidence code `cross_channel_identity_reconciled`, so the audit trail discloses the reconciliation.

The CLI snapshot schema and accounting invariants are unchanged: conservation remains `allocated + unallocated == measured output`, MCP rollups stay derived/non-additive, and estimated tool/MCP values remain estimates.

## 3. Files modified / added

- Added: `src/tools/cross-channel.ts`, `test/cross-channel-attribution.test.ts`, this report.
- Modified: `plugins/token-attribution-correlator/index.ts`.
- No other source, config, dependency, SDK or schema files changed.

## 4. Regression tests

`test/cross-channel-attribution.test.ts` proves:

- CC-01: hook facts are promoted onto the durable record; the duplicate is removed.
- CC-02: matching `assistantMessageID` values are left unchanged.
- CC-03: ambiguous groups are not guessed.
- CC-04: reconciled local-tool attribution survives snapshot finalization and displays as `Tools: … ~…`.
- CC-05: reconciled MCP identity survives finalization and displays as `MCP: … ~…`.
- CC-06: native tool and MCP calls coexist, attach to the correct prompt and do not double-count.
- CC-07: missing attribution remains honestly unavailable.
- CC-08: native prompt input figures/deltas are unaffected.
- CC-09: an already-confirmed anchor is not overwritten by a stray hook.
- CC-10: plugin-equivalent eligibility proves the unreconciled record is `unavailable` and the reconciled record becomes an estimated MCP allocation displayed in `/ta-stats`.
- CC-11: the correlator finalization call-site uses the helper.

## 5. Verification

- `npm run typecheck`: PASS
- `npm test`: **661/661 PASS, 0 fail** (650 baseline + 11 regression tests)
- Credential-free runtime scripts: **11/11 exit 0**
- Real isolated OpenCode multi-tool workload after the fix produced:
  - `Tools: edit ~7 · glob ~7 · grep ~6`
  - `MCP: None` (no MCP configured in that workload)
  - prompt input/delta lines unchanged in format
- No interactive TUI session was driven in this task; the formatter unit and TUI-payload tests cover the display path, and prior runtime work verified the dialog mechanism.
- Global config hash unchanged; no commit, push, tag or publish.

## 6. Remaining limitations

- The intern's actual system was not available; this is a proven mechanism, not confirmed root cause on that machine.
- If both channels use different `assistantMessageID` and multiple hook-confirmed records exist per call, the helper deliberately leaves the group unresolved; attribution remains honestly unavailable.
- The fix assumes callID equality across channels, which is also not pinned; differing callIDs remain unfixable here. MCP identity still depends on registry/namespace resolution; a genuinely unresolved MCP tool may remain unavailable.
- Snapshot finalization still occurs only at cleanup; no live in-progress tool/MCP display is introduced.

Stop here.
