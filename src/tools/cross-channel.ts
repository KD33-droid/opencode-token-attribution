/**
 * Cross-channel call reconciliation at the finalization boundary.
 *
 * Tool hooks and durable events are merged inside the correlator by
 * `(sessionID, assistantMessageID, callID)`. That equality was observed in the
 * development fixture but is not pinned as a general OpenCode guarantee. On a
 * system where the hook `messageID` differs from the durable event's
 * `assistantMessageID`, the hook record (allocation-eligible, MCP namespace
 * known) and the durable record (associated with the measured step) remain
 * separate. Finalization then attaches only the durable record, which lacks
 * `codemodeConfirmed`, so the call becomes ineligible and `/ta-stats` shows
 * Tools: None / MCP: None despite real activity.
 *
 * This helper reconciles that specific case conservatively: the durable record
 * stays the identity/terminal authority, and identity/eligibility facts from a
 * single hook-confirmed record with the same `(sessionID, callID)` are promoted
 * onto it. No lifecycle, terminal or usage value is overwritten, no record is
 * fabricated, and ambiguous groups are left untouched.
 */
import type { ToolCallRecord } from "./types.ts";

function groupKey(call: ToolCallRecord): string {
  return `${call.sessionID}\u0000${call.callID}`;
}

function copyFacts(target: ToolCallRecord, source: ToolCallRecord): ToolCallRecord {
  return {
    ...target,
    ...(target.toolName === null && source.toolName !== null ? { toolName: source.toolName } : {}),
    ...(source.agent !== undefined ? { agent: source.agent } : {}),
    ...(source.weight !== undefined ? { weight: source.weight } : {}),
    ...(source.namespaceRaw !== undefined ? { namespaceRaw: source.namespaceRaw } : {}),
    ...(source.registeredID !== undefined ? { registeredID: source.registeredID } : {}),
    codemode: source.codemode,
    codemodeConfirmed: true,
    // Disclose the reconciliation in the retained content-free evidence set.
    evidence: [...new Set([...target.evidence, "cross_channel_identity_reconciled"])].slice(0, 32),
  };
}

/**
 * Return call records with unambiguous cross-channel duplicates reconciled.
 * Input order is otherwise preserved; ambiguous groups are returned as-is.
 */
export function reconcileCrossChannelCalls(calls: readonly ToolCallRecord[]): ToolCallRecord[] {
  const groups = new Map<string, ToolCallRecord[]>();
  for (const call of calls) {
    const key = groupKey(call);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [call]);
    else group.push(call);
  }

  const dropped = new Set<ToolCallRecord>();
  const replacements = new Map<ToolCallRecord, ToolCallRecord>();
  for (const group of groups.values()) {
    const messageIDs = new Set(group.map((item) => item.assistantMessageID));
    if (messageIDs.size <= 1) continue;
    const anchors = group.filter((item) => item.durable !== undefined);
    if (anchors.length !== 1) continue;
    const anchor = anchors[0];
    const confirmed = group.filter((item) => item.codemodeConfirmed === true);
    const hooks = confirmed.filter((item) => item.assistantMessageID !== anchor.assistantMessageID);
    // An already-confirmed record for the anchor's own identity means the
    // channels are not in the unambiguous mismatch case; do not guess.
    if (confirmed.length !== 1 || hooks.length !== 1) continue;
    replacements.set(anchor, copyFacts(anchor, hooks[0]));
    dropped.add(hooks[0]);
  }
  return calls
    .filter((call) => !dropped.has(call))
    .map((call) => replacements.get(call) ?? call);
}
