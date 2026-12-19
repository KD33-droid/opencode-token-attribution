/** Focused regressions for explicit prompt ownership and honest /ta-stats presentation. */
import assert from "node:assert/strict";
import test from "node:test";
import { projectEvent } from "../src/collect/index.ts";
import { createCorrelator } from "../src/correlation/index.ts";
import type { CorrelationInput } from "../src/correlation/types.ts";
import { formatStats } from "../src/report/format-snapshot.ts";
import { aggregateAttributionByPrompt } from "../src/report/prompt-aggregation.ts";
import type { StepAttributionRecord } from "../src/report/types.ts";

const SESSION = "ses_prompt_ownership";

function prompt(messageID: string, created: number, delivery: "steer" | "queue" = "steer"): CorrelationInput {
  return { source: "prompt", admission: { sessionID: SESSION, messageID, delivery, created } };
}

function event(type: string, created: number, data: Record<string, unknown> = {}): CorrelationInput {
  return {
    source: "event",
    event: {
      eventType: type,
      eventID: null,
      created,
      sessionID: SESSION,
      data: { sessionID: SESSION, ...data },
    },
  };
}

function bindings(inputs: CorrelationInput[]) {
  const correlator = createCorrelator();
  const records = inputs.flatMap((input) => correlator.ingest(input));
  return records.filter((record) => record.kind === "binding");
}

function binding(inputs: CorrelationInput[]) {
  const found = bindings(inputs);
  assert.ok(found.length > 0, "expected at least one binding record");
  return found[found.length - 1];
}

function step(
  stepKey: string,
  promptKey: string | null | undefined,
  input: number,
  extra: Record<string, unknown> = {},
): StepAttributionRecord {
  return {
    stepKey,
    sessionID: SESSION,
    assistantMessageID: stepKey.split(":")[1]!,
    promptKey,
    measuredOutput: input,
    allocation: { status: "final", rows: [], totalAllocated: 0, allocated: 0, unallocated: 0 } as never,
    toolCalls: [],
    conservation: { allocated: 0, unallocated: 0, equalsOutput: true, status: "final" },
    nativeUsage: { input, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    ...extra,
  } as StepAttributionRecord;
}

test("sequential prompts without session.idle still bind after confirmed completion", () => {
  const records = bindings([
    prompt("p1", 1),
    event("session.step.started", 2, { assistantMessageID: "m1" }),
    event("session.execution.succeeded", 3),
    prompt("p2", 4),
    event("session.step.started", 5, { assistantMessageID: "m2" }),
  ]);
  assert.equal(records.length, 2);
  assert.equal(records[0].status, "bound");
  assert.equal(records[0].promptKey, `${SESSION}:p1`);
  assert.equal(records[0].basis, "singleton_active_in_turn");
  assert.equal(records[1].status, "bound");
  assert.equal(records[1].promptKey, `${SESSION}:p2`);
  assert.equal(records[1].basis, "singleton_active_in_turn");
});

test("genuine steering overlap stays ambiguous with no forced pick", () => {
  const records = bindings([
    prompt("p1", 1),
    event("session.step.started", 2, { assistantMessageID: "m1" }),
    prompt("p2", 3),
    event("session.step.started", 4, { assistantMessageID: "m2" }),
  ]);
  assert.equal(records.length, 2);
  assert.equal(records[0].promptKey, `${SESSION}:p1`);
  const result = records[1];
  assert.equal(result.status, "ambiguous");
  assert.equal(result.confidence, "low");
  assert.equal(result.promptKey, null);
  assert.equal(result.basis, "multiple_active_prompts");
  assert.deepEqual(result.candidates, [`${SESSION}:p1`, `${SESSION}:p2`]);
});

test("explicit owner message ID binds the exact prompt even with overlapping candidates", () => {
  const projected = projectEvent({
    id: "ev_owner",
    created: 4,
    type: "session.step.started",
    data: { sessionID: SESSION, assistantMessageID: "m2", ownerMessageID: "p2", agent: "main", started: 1 },
  });
  assert.equal(projected?.data.ownerMessageID, "p2", "internal owner field must survive the allowlist");

  const result = binding([
    prompt("p1", 1),
    prompt("p2", 2),
    event("session.step.started", 4, { assistantMessageID: "m2", ownerMessageID: "p2" }),
  ]);
  assert.equal(result.status, "bound");
  assert.equal(result.confidence, "high");
  assert.equal(result.promptKey, `${SESSION}:p2`);
  assert.equal(result.basis, "explicit_owner_message_id");
  assert.deepEqual(result.candidates, [`${SESSION}:p2`]);
});

test("explicit ownership is not downgraded by ordering-degradation signals", () => {
  const correlator = createCorrelator();
  correlator.ingest(prompt("p1", 1));
  correlator.ingest(prompt("p2", 2));
  const bound = correlator.ingest(event("session.step.started", 3, {
    assistantMessageID: "m2",
    ownerMessageID: "p2",
  }));
  assert.equal(bound.find((record) => record.kind === "binding")?.confidence, "high");

  correlator.ingest(event("collector.gap", 4));
  const retry = correlator.ingest(event("session.retry.scheduled", 5, { assistantMessageID: "m2" }));
  assert.equal(retry[0].confidence, "high");
  assert.equal(retry[0].status, "bound");
  assert.equal(retry[0].promptKey, `${SESSION}:p2`);
});

test("explicit but unmatched ownership never falls back to ordering or the latest prompt", () => {
  const result = binding([
    prompt("p1", 1),
    prompt("p2", 2),
    event("session.step.started", 3, { assistantMessageID: "m2", ownerMessageID: "missing" }),
  ]);
  assert.equal(result.status, "ambiguous");
  assert.equal(result.confidence, "low");
  assert.equal(result.promptKey, null);
  assert.equal(result.basis, "explicit_owner_not_admitted");
  assert.deepEqual(result.candidates, []);
});

test("low-confidence degraded identities remain bound but display without labels", () => {
  const correlator = createCorrelator();
  correlator.ingest(prompt("p1", 1));
  correlator.ingest(event("collector.gap", 2));
  const result = correlator.ingest(event("session.step.started", 3, { assistantMessageID: "m1" }));
  const record = result.find((item) => item.kind === "binding")!;
  assert.equal(record.status, "ambiguous");
  assert.equal(record.confidence, "low");
  assert.equal(record.basis, "degraded_ordering");
  assert.equal(record.promptKey, `${SESSION}:p1`);

  const snapshot = {
    schemaVersion: 2,
    measuredSteps: [step(`${SESSION}:m1`, `${SESSION}:p1`, 100, {
      promptConfidence: "low",
      promptBasis: "degraded_ordering",
    })],
  };
  const text = formatStats(snapshot, SESSION);
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.doesNotMatch(text, /low confidence/);
  assert.doesNotMatch(text, /Unattributed steps/);
});

function call(callID: string, server: string, tokens: number) {
  return {
    callID,
    sessionID: SESSION,
    assistantMessageID: "m1",
    stepKey: `${SESSION}:m1`,
    promptKey: null,
    toolName: `${server}_tool`,
    lifecycle: "completed",
    semanticOutcome: "success",
    identity: { sourceClass: "mcp_resolved", serverKey: server, resolution: "resolved" },
    allocation: { classification: "estimated", row: null },
    corrections: 0,
    footprint: { classification: "estimated", method: "fixture", combinedTokens: tokens },
  };
}

test("explicitly unattributed steps are labelled separately without changing ownership records", () => {
  const unbound = step(`${SESSION}:m1`, null, 50, {
    promptBasis: "multiple_active_prompts",
    toolCalls: [call("c1", "glab", 7), call("c2", "glab", 11)],
  });
  const identified = step(`${SESSION}:m2`, `${SESSION}:p1`, 100);
  const groups = aggregateAttributionByPrompt([unbound, identified]);

  assert.equal(groups.length, 2);
  const unboundGroup = groups.find((group) => group.unattributed)!;
  assert.equal(unboundGroup.promptKey, null);
  assert.equal(unboundGroup.nativeUsage?.input, 50);
  assert.equal(unboundGroup.mcp.glab, 18, "independent MCP call IDs must not collapse");
  assert.deepEqual(unboundGroup.callIDs, ["c1", "c2"]);

  const text = formatStats({ schemaVersion: 2, measuredSteps: [unbound, identified] }, SESSION);
  assert.match(text, /Unattributed steps — 50 tokens/);
  assert.match(text, /MCP: glab ~18/);
  assert.match(text, /Prompt 1 — 100 tokens/);
  assert.equal((text.match(/Prompt \d+ —/g) ?? []).length, 1);
});

test("independent MCP calls and native totals survive multiple unattributed steps", () => {
  const first = step(`${SESSION}:m1`, null, 50, {
    promptBasis: "multiple_active_prompts",
    toolCalls: [call("c1", "orbit-local", 12)],
  });
  const second = step(`${SESSION}:m2`, null, 70, {
    promptBasis: "explicit_owner_not_admitted",
    toolCalls: [call("c2", "orbit-local", 20)],
  });
  const groups = aggregateAttributionByPrompt([first, second]);

  assert.equal(groups.length, 2, "each genuinely unbound step remains its own entry");
  assert.equal(groups.reduce((sum, group) => sum + (group.nativeUsage?.input ?? 0), 0), 120);
  assert.deepEqual(groups.flatMap((group) => group.callIDs), ["c1", "c2"]);
  assert.equal(groups.reduce((sum, group) => sum + (group.mcp["orbit-local"] ?? 0), 0), 32);
});

test("legacy null prompt keys without an unbound basis keep historical numbering", () => {
  const legacy = step(`${SESSION}:m1`, null, 50);
  const text = formatStats({ schemaVersion: 2, measuredSteps: [legacy] }, SESSION);

  assert.match(text, /Prompt 1 — 50 tokens/);
  assert.doesNotMatch(text, /Unattributed steps/);
});
