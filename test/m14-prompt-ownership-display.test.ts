/** M14-C — prompt ownership integration into /ta-stats display. */
import assert from "node:assert/strict";
import test from "node:test";
import { formatStats } from "../src/report/format-snapshot.ts";

const SESSION = "ses_m14_ownership";

function step(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stepKey: "step_1",
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    measuredOutput: 20,
    nativeUsage: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    allocation: { allocated: 20, unallocated: 0, status: "final", method: "m", reasons: [] },
    toolCalls: [],
    conservation: { allocated: 20, unallocated: 0, equalsOutput: true, status: "final" },
    promptKey: null,
    ...overrides,
  };
}

function call(callID: string, toolName: string, tokens: number): Record<string, unknown> {
  return {
    callID,
    sessionID: SESSION,
    assistantMessageID: "msg_1",
    stepKey: "step_1",
    toolName,
    lifecycle: "COMPLETED_LIFECYCLE",
    semanticOutcome: "lifecycle_completed_unknown",
    identity: { sourceClass: "native", serverKey: null },
    allocation: { classification: "estimated", row: { allocated: 20, allocationClass: "estimated" } },
    footprint: { method: "fallback_bytes_over_4_v1", classification: "estimated", combinedTokens: tokens },
    corrections: 0,
  };
}

function report(...steps: Record<string, unknown>[]): string {
  return formatStats({ schemaVersion: 2, measuredSteps: steps }, SESSION);
}

test("M14-C1: steps sharing a prompt render as one prompt with merged usage", () => {
  const first = step({
    stepKey: "step_a", assistantMessageID: "msg_a", promptKey: `${SESSION}:p1`,
    nativeUsage: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    toolCalls: [call("c1", "shell", 10)],
  });
  const second = step({
    stepKey: "step_b", assistantMessageID: "msg_b", promptKey: `${SESSION}:p1`,
    nativeUsage: { input: 200, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    toolCalls: [call("c2", "read", 20)],
  });
  const text = report(first, second);
  assert.match(text, /Prompt 1 — 300 tokens/);
  assert.match(text, /Tools: read ~20 \(footprint\) · shell ~10 \(footprint\)/);
  assert.equal((text.match(/Prompt \d+ —/g) ?? []).length, 1);
});

test("M14-C2: explicitly unbound steps get a labelled section, not a prompt number", () => {
  const unbound = step({
    stepKey: "step_u", assistantMessageID: "msg_u", promptBasis: "multiple_active_prompts",
    toolCalls: [call("c3", "write", 12)],
  });
  const owned = step({
    stepKey: "step_o", assistantMessageID: "msg_o", promptKey: `${SESSION}:p2`,
    nativeUsage: { input: 150, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  const text = report(unbound, owned);
  assert.match(text, /Unattributed steps — 100 tokens/);
  assert.match(text, /Tools: write ~12/);
  assert.match(text, /Prompt 1 — 150 tokens/);
  assert.equal((text.match(/Prompt \d+ —/g) ?? []).length, 1);
});

test("M14-C3: legacy bare null prompt keys keep historical numbering", () => {
  const legacy = step({ stepKey: "step_l", assistantMessageID: "msg_l" });
  const text = report(legacy);
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.doesNotMatch(text, /Unattributed steps/);
});

test("M14-C4: native input remains the only delta basis after grouping", () => {
  const first = step({
    stepKey: "step_a", assistantMessageID: "msg_a", promptKey: `${SESSION}:p1`,
    nativeUsage: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  const second = step({
    stepKey: "step_b", assistantMessageID: "msg_b", promptKey: `${SESSION}:p2`,
    nativeUsage: { input: 175, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  const text = report(first, second);
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.match(text, /Prompt 2 — 175 tokens \(\+75\)/);
});
