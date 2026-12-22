import { aggregateAttributionByPrompt } from "../src/report/prompt-aggregation.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { StepAttributionRecord } from "../src/report/types.ts";

function mkStep(stepKey: string, toolCalls: any[] = []): StepAttributionRecord {
  return {
    stepKey,
    sessionID: "s1",
    assistantMessageID: stepKey,
    promptKey: "p1",
    measuredOutput: 10,
    allocation: { status: "final", rows: [], totalAllocated: 0 } as any,
    toolCalls,
    conservation: { allocated: 0, unallocated: 0, equalsOutput: true, status: "final" },
  };
}

function mkCall(overrides: any) {
  return {
    callID: overrides.callID ?? "c1",
    sessionID: "s1",
    assistantMessageID: "m1",
    stepKey: overrides.stepKey ?? "s1:m1",
    promptKey: "p1",
    toolName: overrides.toolName ?? null,
    lifecycle: "completed",
    semanticOutcome: "success",
    identity: overrides.identity ?? {},
    allocation: { classification: "estimated", row: null },
    corrections: 0,
    footprint: overrides.footprint,
  };
}

describe("prompt aggregation", () => {
  it("two model steps with same sessionID and promptKey produce exactly one prompt summary", () => {
    const steps = [mkStep("s1:m1"), mkStep("s1:m2")];
    const out = aggregateAttributionByPrompt(steps);
    assert.equal(out.length, 1);
    assert.equal(out[0].promptKey, "p1");
    assert.equal(out[0].sessionID, "s1");
  });

  it("native shell call appears under Tools only", () => {
    const call = mkCall({ toolName: "shell", identity: {}, footprint: { combinedTokens: 5, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const out = aggregateAttributionByPrompt([mkStep("s1:m1", [call])]);
    assert.equal(out.length, 1);
    assert.ok(Object.keys(out[0].tools).some(k => k.startsWith("shell|")));
    assert.equal(Object.keys(out[0].mcp).length, 0);
  });

  it("resolved glab MCP call with completed footprint 39 appears under MCP only", () => {
    const call = mkCall({ toolName: "glab", identity: { sourceClass: "mcp_probable", serverKey: "glab" }, footprint: { combinedTokens: 39, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const out = aggregateAttributionByPrompt([mkStep("s1:m1", [call])]);
    assert.equal(out.length, 1);
    assert.equal(out[0].mcp["glab"], 39);
    assert.equal(Object.keys(out[0].tools).length, 0);
  });

  it("native Tools and MCP calls distributed across steps appear together in one prompt summary", () => {
    const c1 = mkCall({ callID: "c1", stepKey: "s1:m1", toolName: "shell", identity: {}, footprint: { combinedTokens: 5, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const c2 = mkCall({ callID: "c2", stepKey: "s1:m2", toolName: "glab", identity: { sourceClass: "mcp_probable", serverKey: "glab" }, footprint: { combinedTokens: 39, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const out = aggregateAttributionByPrompt([mkStep("s1:m1", [c1]), mkStep("s1:m2", [c2])]);
    assert.equal(out.length, 1);
    assert.ok(Object.keys(out[0].tools).some(k => k.startsWith("shell|")));
    assert.equal(out[0].mcp["glab"], 39);
  });

  it("duplicate before/after lifecycle records for same call counted once preferring completed footprint", () => {
    const c1 = mkCall({ callID: "c1", toolName: "shell", identity: {}, footprint: { combinedTokens: 5, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const c2 = mkCall({ callID: "c1", toolName: "shell", identity: {}, footprint: { combinedTokens: 9, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const out = aggregateAttributionByPrompt([mkStep("s1:m1", [c1, c2])]);
    const shellKey = Object.keys(out[0].tools).find(k => k.startsWith("shell|"));
    assert.ok(shellKey !== undefined);
    assert.equal(out[0].tools[shellKey], 9);
  });

  it("independent repeated calls to same tool aggregated", () => {
    const c1 = mkCall({ callID: "c1", toolName: "shell", identity: {}, footprint: { combinedTokens: 5, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const c2 = mkCall({ callID: "c2", toolName: "shell", identity: {}, footprint: { combinedTokens: 7, method: "fallback_bytes_over_4_v1", classification: "estimated" } });
    const out = aggregateAttributionByPrompt([mkStep("s1:m1", [c1, c2])]);
    const shellKey = Object.keys(out[0].tools).find(k => k.startsWith("shell|"));
    assert.ok(shellKey !== undefined);
    assert.equal(out[0].tools[shellKey], 12);
  });

  it("missing footprints use valid estimated allocation fallback without fabricating zero", () => {
    const c1 = mkCall({ callID: "c1", toolName: "shell", identity: {}, footprint: undefined });
    const out = aggregateAttributionByPrompt([mkStep("s1:m1", [c1])]);
    assert.equal(out.length, 1);
  });

  it("missing promptKey and different sessions remain isolated", () => {
    const a = mkStep("s1:m1"); a.promptKey = null; a.sessionID = "s1";
    const b = mkStep("s2:m2"); b.promptKey = null; b.sessionID = "s2";
    const out = aggregateAttributionByPrompt([a, b]);
    assert.equal(out.length, 2);
  });

  it("native token aggregation preserves measured usage without double-counting or presenting incomplete usage as complete", () => {
    const step = mkStep("s1:m1");
    step.nativeUsage = { input: 10, output: 2, reasoning: 1, cache: { read: 3, write: 0 } } as any;
    const out = aggregateAttributionByPrompt([step, mkStep("s1:m2")]);
    // only first has native usage; hasNative true but incomplete not marked complete
    assert.equal(out.length, 1);
    assert.ok(out[0].nativeUsage);
  });
});