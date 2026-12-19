import { groupStepsByPrompt } from "./prompt-group.ts";
import type { StepAttributionRecord } from "./types.ts";

type Confidence = "high" | "medium" | "low";

/**
 * Closed correlator basis codes that mean "no prompt owner was established".
 * A low-confidence identity with a prompt key (for example `degraded_ordering`)
 * is deliberately absent: it stays identified and is labelled low confidence.
 */
export const UNATTRIBUTED_BASES = new Set([
  "multiple_active_prompts",
  "explicit_owner_not_admitted",
  "late_step_after_closed_turn",
  "no_admitted_prompt_in_turn",
  "retry_without_step_binding",
  "delivery_changed_no_retroactive_rekey",
  "degraded_widened_candidates",
  "degraded_widened_candidates_truncated",
]);

function unattributedBasis(step: StepAttributionRecord): string | undefined {
  const own = step.promptBasis;
  if (own !== undefined && UNATTRIBUTED_BASES.has(own)) return own;
  for (const call of step.toolCalls ?? []) {
    if (call.promptBasis !== undefined && UNATTRIBUTED_BASES.has(call.promptBasis)) return call.promptBasis;
  }
  return undefined;
}

export interface PromptAttributionRecord {
  sessionID: string;
  promptKey?: string | null;
  /** True when every step in the group carried an explicit null owner. */
  unattributed: boolean;
  stepKeys: string[];
  measuredOutput: number;
  nativeUsage?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } };
  tools: Record<string, number>;
  mcp: Record<string, number>;
  callIDs: string[];
  /** Weakest observed binding confidence; absent when no binding was carried. */
  confidence?: Confidence;
  basis?: string;
}

const CONFIDENCE_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

function weaker(left: Confidence | undefined, right: Confidence | undefined): Confidence | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return CONFIDENCE_RANK[right] < CONFIDENCE_RANK[left] ? right : left;
}

function bindingOf(step: StepAttributionRecord): { confidence?: Confidence; basis?: string } {
  if (step.promptConfidence !== undefined || step.promptBasis !== undefined) {
    return { confidence: step.promptConfidence, basis: step.promptBasis };
  }
  for (const call of step.toolCalls ?? []) {
    if (call.promptConfidence !== undefined || call.promptBasis !== undefined) {
      return { confidence: call.promptConfidence, basis: call.promptBasis };
    }
  }
  return {};
}

export function aggregateAttributionByPrompt(steps: readonly StepAttributionRecord[]): PromptAttributionRecord[] {
  const grouped = groupStepsByPrompt(steps.map((s) => ({
    sessionID: s.sessionID,
    assistantMessageID: s.assistantMessageID,
    stepKey: s.stepKey,
    promptKey: s.promptKey,
    unattributed: unattributedBasis(s) !== undefined,
  })));
  const byKey = new Map(steps.map((s) => [s.stepKey, s]));
  const out: PromptAttributionRecord[] = [];
  for (const g of grouped) {
    const recs = g.steps.map((s) => byKey.get(s.stepKey)).filter((s): s is StepAttributionRecord => s !== undefined);
    const tools: Record<string, number> = {};
    const mcp: Record<string, number> = {};
    const callIDs: string[] = [];
    const seen = new Set<string>();
    let measuredOutput = 0;
    let input = 0, output = 0, reasoning = 0, cacheRead = 0, cacheWrite = 0;
    let hasNative = false;
    let confidence: Confidence | undefined;
    let basis: string | undefined;
    for (const r of recs) {
      measuredOutput += r.measuredOutput;
      if (r.nativeUsage) {
        hasNative = true;
        input += r.nativeUsage.input;
        output += r.nativeUsage.output;
        reasoning += r.nativeUsage.reasoning;
        cacheRead += r.nativeUsage.cache.read;
        cacheWrite += r.nativeUsage.cache.write;
      }
      const binding = bindingOf(r);
      confidence = weaker(confidence, binding.confidence);
      if (binding.confidence === "low" && binding.basis !== undefined) basis = binding.basis;
      else if (basis === undefined && binding.basis !== undefined) basis = binding.basis;
      const calls = Array.isArray(r.toolCalls) ? r.toolCalls : [];
      const deduped: typeof calls = [];
      const seenIds = new Set<string>();
      for (let i = calls.length - 1; i >= 0; i--) {
        const c = calls[i];
        const id = c.sessionID + "|" + c.callID;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        deduped.unshift(c);
      }
      for (const c of deduped) {
        const id = c.sessionID + "|" + c.callID;
        if (seen.has(id)) continue;
        seen.add(id);
        callIDs.push(c.callID);
        const fp = c.footprint;
        const toolName = c.toolName;
        const isMcp = c.identity && typeof c.identity === "object" && "serverKey" in c.identity && typeof (c.identity as { serverKey?: unknown }).serverKey === "string";
        if (toolName && !isMcp) {
          const v = fp?.combinedTokens ?? 0;
          tools[toolName] = (tools[toolName] ?? 0) + v;
        }
        if (c.identity && typeof c.identity === "object" && "serverKey" in c.identity) {
          const server = (c.identity as { serverKey?: string }).serverKey;
          if (typeof server === "string") {
            const v = fp?.combinedTokens ?? 0;
            mcp[server] = (mcp[server] ?? 0) + v;
          }
        }
      }
    }
    const record: PromptAttributionRecord = {
      sessionID: g.sessionID,
      promptKey: g.promptKey,
      unattributed: g.unattributed,
      stepKeys: recs.map((r) => r.stepKey),
      measuredOutput,
      tools,
      mcp,
      callIDs,
    };
    if (hasNative) record.nativeUsage = { input, output, reasoning, cache: { read: cacheRead, write: cacheWrite } };
    if (confidence !== undefined) record.confidence = confidence;
    if (basis !== undefined) record.basis = basis;
    out.push(record);
  }
  return out;
}
