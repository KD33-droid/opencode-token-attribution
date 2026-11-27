/**
 * Milestone 6 — Build tests for the read-only `/ta-stats` command.
 *
 * Frozen catalog IDs covered: M6-01, M6-02, M6-19, M6-20, M6-21, M6-22,
 * M6-23, plus one supplementary delivery-failure case. Every assertion runs
 * against the production API in `src/report/stats-command.ts` with injected
 * readers and deliver stubs. No network, credentials, engine mutation,
 * global config changes or commits.
 */
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CommandDefinition, CommandInvocation } from "@opencode/plugin/promise/command";
import {
  STATS_COMMAND_DESCRIPTION,
  STATS_COMMAND_NAME,
  createStatsCommandDefinition,
  handleStatsCommand,
  registerStatsCommand,
  type StatsCommandContext,
  type StatsCommandDeps,
  type StatsSyntheticInput,
} from "../src/report/stats-command.ts";

const SESSION_CURRENT = "ses_cur_7f3a";
const SESSION_OTHER = "ses_other_91c2";
const DESCRIPTION_LITERAL = "token-attribution stats";

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function jsonl(records: unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

async function withTempFile(
  content: string,
  body: (file: string) => Promise<void> | void,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "m6-command-stats-"));
  try {
    const file = join(dir, "attribution.jsonl");
    writeFileSync(file, content, "utf8");
    await body(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function diagnostics() {
  return {
    collection: {
      errors: 0,
      errorKinds: [],
      abort: false,
      consumerTermination: "natural",
    },
    evictions: {
      collectorEphemeral: 0,
      toolCalls: 0,
      ledgerSteps: 0,
      overlappingAttribution: false,
    },
    dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
    reconciliation: {
      verdicts: { consistent_diagnostic: 1 },
      negativeResidualSessions: [],
      indeterminateSessions: [],
    },
    cleanup: { completed: true, failedStages: [] },
    assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    unavailableSteps: { total: 0, emitted: 0, truncated: false },
  };
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [],
    diagnostics: diagnostics(),
    measuredSteps: [],
    unavailableSteps: [],
    unattributedOutput: 0,
    mcpRollups: [],
    correctionCount: 0,
    conflictCount: 0,
    expiryCount: 0,
    evictionCount: 0,
    limitations: [
      "Tool/MCP token values are estimated, never measured",
      "input, reasoning and cache buckets remain unattributed at tool level",
    ],
    ...overrides,
  };
}

function step(
  sessionID: string,
  stepKey: string,
  output: number,
  allocated: number,
  unallocated: number,
) {
  return {
    stepKey,
    sessionID,
    assistantMessageID: `${stepKey}_msg`,
    measuredOutput: output,
    allocation: {
      stepKey,
      output,
      allocated,
      unallocated,
      status: "incomplete",
      reasons: [],
    },
    toolCalls: [],
    conservation: {
      allocated,
      unallocated,
      equalsOutput: allocated + unallocated === output,
      status: "incomplete",
    },
  };
}

test("M6-01: registration adds exactly one ta-stats definition and disposes safely", async () => {
  const added: CommandDefinition[] = [];
  let transformCalls = 0;
  let disposeCalls = 0;
  let readCalls = 0;
  let deliverCalls = 0;
  const deps: StatsCommandDeps = {
    attributionPath: "/unexposed/attribution.jsonl",
    readFile: () => {
      readCalls += 1;
      return "";
    },
    deliver: () => {
      deliverCalls += 1;
    },
  };
  const ctx: StatsCommandContext = {
    command: {
      transform(callback) {
        transformCalls += 1;
        callback({
          add(definition: CommandDefinition) {
            added.push(definition);
          },
        });
        return Promise.resolve({
          dispose: async () => {
            disposeCalls += 1;
          },
        });
      },
    },
  };
  const ctxKeys = Object.keys(ctx);
  const commandKeys = Object.keys(ctx.command);

  const registration = await registerStatsCommand(ctx, deps);

  assert.equal(transformCalls, 1, "command.transform must be called exactly once");
  assert.equal(added.length, 1, "exactly one command definition must be added");
  const definition = added[0]!;
  assert.equal(definition.name, STATS_COMMAND_NAME);
  assert.equal(definition.name, "ta-stats");
  assert.notEqual(definition.name, "stats", "the built-in /stats name must not be claimed");
  assert.equal(definition.description, STATS_COMMAND_DESCRIPTION);
  assert.ok((definition.description ?? "").length > 0, "description must be non-empty");
  assert.equal(typeof definition.execute, "function");

  // No engine/state mutation: registration alone reads nothing, delivers
  // nothing, and leaves the stub context shape untouched.
  assert.equal(readCalls, 0);
  assert.equal(deliverCalls, 0);
  assert.deepEqual(Object.keys(ctx), ctxKeys);
  assert.deepEqual(Object.keys(ctx.command), commandKeys);

  await registration.dispose();
  assert.equal(disposeCalls, 1);

  // A legacy mock without the command domain is a safe no-op that disposes
  // cleanly and never reaches any dependency.
  const legacy = await registerStatsCommand({} as unknown as StatsCommandContext, {
    attributionPath: "unused",
    deliver: () => {
      throw new Error("legacy context must not deliver");
    },
  });
  await legacy.dispose();
  assert.equal(deliverCalls, 0, "no-op registration must not invoke delivery");
});

test("M6-02: execute uses the exact sessionID and ignores prompt arguments", async () => {
  const delivered: StatsSyntheticInput[] = [];
  const deps: StatsCommandDeps = {
    attributionPath: "/unexposed/attribution.jsonl",
    readFile: () => "",
    deliver: (input) => {
      delivered.push(input);
    },
  };
  const definition = createStatsCommandDefinition(deps);
  assert.equal(definition.name, STATS_COMMAND_NAME);
  assert.equal(definition.description, STATS_COMMAND_DESCRIPTION);

  await definition.execute({
    sessionID: SESSION_CURRENT,
    prompt: { text: "SECRET_ARG" },
    delivery: "steer",
  } as unknown as CommandInvocation);

  assert.equal(delivered.length, 1, "deliver must be called exactly once");
  const input = delivered[0]!;
  assert.equal(input.sessionID, SESSION_CURRENT, "sessionID must be used verbatim");
  assert.ok(!input.text.includes("SECRET_ARG"), "prompt argument leaked into synthetic text");
  assert.equal(input.resume, false);
  assert.equal(input.description, DESCRIPTION_LITERAL);
});

test("M6-19: empty JSONL and a missing file yield no_snapshot without fabricated data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m6-19-"));
  try {
    const empty = join(dir, "empty.jsonl");
    writeFileSync(empty, "\n\n", "utf8");
    const missing = join(dir, "missing.jsonl");
    for (const path of [empty, missing]) {
      const delivered: StatsSyntheticInput[] = [];
      const result = await handleStatsCommand(
        {
          attributionPath: path,
          deliver: (input) => {
            delivered.push(input);
          },
        },
        { sessionID: SESSION_CURRENT },
      );
      assert.equal(result.outcome, "no_snapshot");
      assert.equal(result.sessionID, SESSION_CURRENT);
      assert.equal(delivered.length, 1);
      const text = delivered[0]!.text;
      assert.equal(text, result.text);
      assert.match(text, /no completed snapshot available yet/);
      assert.doesNotMatch(text, /\d/, "missing snapshot must not fabricate numbers");
      assert.ok(!text.includes(path), "attribution path leaked into text");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M6-20: snapshot without current-session data shows run-wide summary only", async () => {
  await withTempFile(
    jsonl([{
      kind: "attribution_snapshot",
      ...snapshot({
        status: "incomplete",
        finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION_OTHER] }],
        measuredSteps: [step(SESSION_OTHER, "step_other_1", 50, 30, 20)],
        unattributedOutput: 10,
      }),
    }]),
    async (file) => {
      const delivered: StatsSyntheticInput[] = [];
      const result = await handleStatsCommand(
        {
          attributionPath: file,
          deliver: (input) => {
            delivered.push(input);
          },
        },
        { sessionID: SESSION_CURRENT },
      );
      assert.equal(result.outcome, "delivered");
      assert.equal(delivered.length, 1);
      const text = delivered[0]!.text;
      assert.match(text, /No completed prompts for this session yet/);
      assert.ok(!text.includes(SESSION_OTHER), "other session ID leaked into text");
      assert.ok(!text.includes(SESSION_CURRENT), "session IDs must not be displayed");
      assert.ok(!text.includes("10"), "run-wide figures must not be displayed");
    },
  );
});

test("M6-21: command is read-only, reads once, and exposes no model-turn path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m6-21-"));
  try {
    const file = join(dir, "attribution.jsonl");
    const content = jsonl([{
      kind: "attribution_snapshot",
      ...snapshot({
        status: "final",
        finalityReasons: [],
        measuredSteps: [step(SESSION_CURRENT, "step_cur_1", 100, 60, 40)],
      }),
    }]);
    writeFileSync(file, content, "utf8");

    let reads = 0;
    const delivered: StatsSyntheticInput[] = [];
    const deps = Object.freeze({
      attributionPath: file,
      readFile: (path: string) => {
        reads += 1;
        assert.equal(path, file);
        return content;
      },
      deliver: (input: StatsSyntheticInput) => {
        delivered.push(input);
      },
    });
    const keysBefore = Object.keys(deps).slice();
    const beforeMtime = statSync(file).mtimeMs;

    const result = await handleStatsCommand(deps, { sessionID: SESSION_CURRENT });

    assert.equal(result.outcome, "delivered");
    assert.equal(reads, 1, "the file must be read exactly once");
    assert.ok(reads <= 1, "the file must be read at most once");
    assert.equal(delivered.length, 1);
    assert.deepEqual(Object.keys(deps), keysBefore, "deps object must not be mutated");
    assert.equal(readFileSync(file, "utf8"), content, "attribution file must not be rewritten");
    assert.equal(statSync(file).mtimeMs, beforeMtime, "attribution file mtime must not change");
    assert.deepEqual(readdirSync(dir), ["attribution.jsonl"], "no new files created");
    assert.ok(!("prompt" in deps), "no session.prompt capability available through deps");
    assert.ok(!("writeFile" in deps), "no write capability available through deps");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M6-22: malformed lines and an incomplete snapshot never crash or leak raw data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m6-22-"));
  try {
    const file = join(dir, "attribution.jsonl");
    const sentinel = "M6_PRIVACY_SENTINEL_9f3c";
    const credential = "sk-secret-token-value";
    writeFileSync(file, [
      "{not json",
      JSON.stringify({ kind: "setup", prompt: sentinel, apiKey: credential }),
      "not-a-record",
      JSON.stringify({ kind: "attribution_snapshot", schemaVersion: 2, status: "incomplete" }),
    ].join("\n") + "\n", "utf8");

    const delivered: StatsSyntheticInput[] = [];
    const result = await handleStatsCommand(
      {
        attributionPath: file,
        deliver: (input) => {
          delivered.push(input);
        },
      },
      { sessionID: SESSION_CURRENT },
    );
    assert.equal(result.outcome, "delivered");
    assert.equal(delivered.length, 1);
    const text = delivered[0]!.text;
    assert.match(text, /No completed prompts for this session yet/);
    for (const leak of [sentinel, credential, file, "{not json", "not-a-record", '"kind"', SESSION_CURRENT]) {
      assert.ok(!text.includes(leak), `raw data leaked: ${leak}`);
    }
    assert.doesNotMatch(text, /\{\s*"/, "no raw JSON object dump");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M6-23: two-session snapshot keeps each invocation isolated to its current block", async () => {
  await withTempFile(
    jsonl([{
      kind: "attribution_snapshot",
      ...snapshot({
        status: "final",
        finalityReasons: [],
        measuredSteps: [
          step(SESSION_CURRENT, "step_cur_1", 100, 60, 40),
          step(SESSION_OTHER, "step_other_1", 50, 30, 20),
        ],
      }),
    }]),
    async (file) => {
      for (const sessionID of [SESSION_CURRENT, SESSION_OTHER]) {
        const other = sessionID === SESSION_CURRENT ? SESSION_OTHER : SESSION_CURRENT;
        const delivered: StatsSyntheticInput[] = [];
        const result = await handleStatsCommand(
          {
            attributionPath: file,
            deliver: (input) => {
              delivered.push(input);
            },
          },
          { sessionID },
        );
        assert.equal(result.outcome, "delivered");
        assert.equal(result.sessionID, sessionID);
        assert.equal(delivered.length, 1);
        const text = delivered[0]!.text;
        assert.match(text, /Prompt 1 — token usage unavailable/);
        assert.equal(occurrences(text, "Prompt "), 1, "only the current session's prompt is shown");
        assert.ok(!text.includes(other), `${other} leaked into ${sessionID} output`);
        assert.ok(!text.includes(sessionID), "session IDs must not be displayed");
      }
    },
  );
});

test("delivery-failure: a throwing deliver yields delivery_failed with one attempt and no success claim", async () => {
  await withTempFile(
    jsonl([{
      kind: "attribution_snapshot",
      ...snapshot({ status: "final", finalityReasons: [] }),
    }]),
    async (file) => {
      let attempts = 0;
      const result = await handleStatsCommand(
        {
          attributionPath: file,
          deliver: () => {
            attempts += 1;
            throw new Error("synthetic route unavailable");
          },
        },
        { sessionID: SESSION_CURRENT },
      );
      assert.equal(attempts, 1, "deliver must be attempted exactly once");
      assert.equal(result.outcome, "delivery_failed");
      assert.equal(result.sessionID, SESSION_CURRENT);
      assert.ok(result.text.length > 0, "snapshot text is still produced for diagnostics");
      assert.doesNotMatch(result.text, /\bdelivered\b|\bsuccess\b/i, "no success claim");
    },
  );
});
