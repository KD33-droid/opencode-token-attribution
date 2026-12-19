/** End-to-end prompt identity through the live snapshot builder and formatter. */
import assert from "node:assert/strict";
import test from "node:test";
import { buildLiveSnapshot } from "../src/report/live-snapshot.ts";
import { aggregateAttributionByPrompt } from "../src/report/prompt-aggregation.ts";
import { formatStats } from "../src/report/format-snapshot.ts";

const SESSION = "ses_e2e";
const PROMPT_A = `${SESSION}:msg_prompt_a`;
const PROMPT_B = `${SESSION}:msg_prompt_b`;
const TOKENS = { input: 100, output: 10, reasoning: 2, cache: { read: 50, write: 0 } };

function step(
  stepKey: string,
  assistantMessageID: string,
  promptKey: string | null,
  status: string,
  at: number,
): Record<string, unknown> {
  return {
    kind: "step",
    sessionID: SESSION,
    status,
    at,
    stepKey: `${SESSION}:${stepKey}`,
    assistantMessageID,
    ...(promptKey === null ? {} : { promptKey }),
    confidence: "high",
    basis: "singleton_active_in_turn",
    label: "measured",
    tokens: TOKENS,
    costUSD: 0,
  };
}

test("E2E-01: equal-timestamp fallback duplicates do not erase a bound promptKey", () => {
  const ledger = [
    step("s1", "msg_a", PROMPT_A, "bound", 1000),
    // Same assistant message, same timestamp, no promptKey: the fallback must
    // not overwrite the bound record during byMessage deduplication.
    step("s1", "msg_a", null, "fallback", 1000),
    step("s2", "msg_b", PROMPT_A, "bound", 2000),
    step("s3", "msg_c", PROMPT_B, "bound", 3000),
  ];
  const snapshot = buildLiveSnapshot(
    ledger,
    [],
    { toolList: [], mcpList: null },
    SESSION,
  );
  assert.ok(snapshot);
  const measured = snapshot.measuredSteps as Array<Record<string, unknown>>;
  assert.equal(measured.length, 3);
  assert.deepEqual(
    measured.map((s) => s.promptKey),
    [PROMPT_A, PROMPT_A, PROMPT_B],
  );

  const groups = aggregateAttributionByPrompt(measured as never);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.promptKey).sort(), [PROMPT_A, PROMPT_B].sort());

  const text = formatStats(snapshot, SESSION);
  // Both PROMPT_A steps now render as one owned prompt; native input is summed
  // from the same measured steps and the delta remains native-only.
  assert.match(text, /Prompt 1 — 200 tokens/);
  assert.match(text, /Prompt 2 — 100 tokens \(-100\)/);
  assert.equal((text.match(/Prompt \d+ —/g) ?? []).length, 2);
});
