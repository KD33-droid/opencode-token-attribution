/**
 * Gate 4C-2 / Agent C — frozen assistant-fallback catalog items.
 *
 * 4C-L-21 and 4C-L-22. Content-free, deterministic and built from the real
 * projector, ledger, fallback tracker, pure snapshot builder and (for the
 * integration case) the production plugin with a mock ctx and temp JSONL logs.
 * No network, credential, global config or production edit is involved.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectAssistantMessage } from "../src/collect/assistant-message.ts";
import { createFallbackAvailability } from "../src/collect/fallback-availability.ts";
import { createLedger, type MeasuredStepView } from "../src/ledger/index.ts";
import {
  buildAttributionSnapshot,
  type AssistantFallbackDiagnostics,
  type SnapshotInput,
  type ToolAttributionRecord,
  type ToolAttributionSnapshot,
} from "../src/report/index.ts";
import plugin from "../plugins/token-attribution-correlator/index.ts";
import { assertSnapshotV2 } from "./phase4c-contract-helper.ts";

const SESSION = "ses_fb";
const MESSAGE = "msg_fallback";
const TRIGGER_MESSAGE = "msg_trigger";
const OUTPUT = 10;
const COMPLETED = 1795598066761;
const TOKENS = { input: 100, output: OUTPUT, reasoning: 0, cache: { read: 0, write: 0 } };
const STEP_KEY = `${SESSION}:${MESSAGE}`;

/** Pinned `SessionMessageAssistant` shape: the ID comes from the call site. */
function pinnedMessage(id: string, completed?: number): Record<string, unknown> {
  return {
    id,
    tokens: TOKENS,
    cost: 0,
    finish: "tool-calls",
    ...(completed === undefined ? { time: {} } : { time: { completed } }),
    model: { providerID: "fake", id: "tool" },
  };
}

function codes(snapshot: ToolAttributionSnapshot): string[] {
  return snapshot.finalityReasons.map((reason) => reason.code);
}

function fixtureInput(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    steps: [],
    calls: [],
    allocationResults: [],
    registry: { toolList: [], mcpList: null },
    collectorStats: {
      emitted: 0, seenDurable: 0, seenEphemeral: 0, duplicateDurable: 0, duplicateEphemeral: 0,
      droppedUnknown: 0, droppedMalformed: 0, gaps: 0, outOfOrder: 0, conflicts: 0, errors: 0,
    },
    toolSnapshot: {
      calls: 0, completed: 0, failed: 0, beforeOnly: 0, corrections: 0, conflicts: 0, expired: 0, evicted: 0,
    },
    ledgerSnapshot: {
      sessions: 0, stepRecords: 0, auxRecords: 0, snapshots: 0, expired: 0, corrections: 0, conflicts: 0,
    },
    reconciliation: [],
    unavailableSteps: [],
    unavailableStepTotal: 0,
    terminalEvidenceSessions: [],
    evictionRecords: [],
    diagnostics: {
      collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural", partialConsumption: false },
      evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
      dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
      reconciliation: {
        verdicts: {
          indeterminate: 0, consistent_diagnostic: 0, negative_residual: 0,
          missing_snapshot: 0, invalid_inputs: 0,
        },
        negativeResidualSessions: [],
        indeterminateSessions: [],
      },
      cleanup: { completed: true, failedStages: [] },
      assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    },
    ...overrides,
  };
}

function attributedStep(messageID = MESSAGE): MeasuredStepView {
  const stepKey = `${SESSION}:${messageID}`;
  return {
    stepKey,
    sessionID: SESSION,
    assistantMessageID: messageID,
    output: OUTPUT,
    tokens: TOKENS,
    costUSD: 0,
    rank: messageID === MESSAGE ? 2 : 1,
  };
}

function attributedFixtures(step: MeasuredStepView): {
  call: ToolAttributionRecord;
  allocation: SnapshotInput["allocationResults"][number];
} {
  const callID = `call_${step.assistantMessageID}`;
  const row = {
    callID,
    allocated: step.output,
    eligible: true,
    weight: 20,
    allocationClass: "estimated" as const,
  };
  return {
    call: {
      callID,
      sessionID: step.sessionID,
      assistantMessageID: step.assistantMessageID,
      stepKey: step.stepKey,
      promptKey: null,
      toolName: "shell",
      lifecycle: "COMPLETED_LIFECYCLE",
      semanticOutcome: "lifecycle_completed_unknown",
      identity: {
        identityKey: "native:shell",
        sourceClass: "native",
        serverKey: null,
        rawServerName: null,
        normalizedTool: "shell",
        resolution: "native",
        confidence: "high",
        evidence: [],
        candidates: [],
        collision: false,
      },
      allocation: { classification: "estimated", row },
      corrections: 0,
    },
    allocation: {
      stepKey: step.stepKey,
      output: step.output,
      rows: [row],
      allocated: step.output,
      unallocated: 0,
      status: "final",
      method: "output_weight_largest_remainder_v1",
      reasons: [],
    },
  };
}

function attributedInput(fallback: AssistantFallbackDiagnostics): SnapshotInput {
  const step = attributedStep();
  const fixtures = attributedFixtures(step);
  return fixtureInput({
    steps: [step],
    calls: [fixtures.call],
    allocationResults: [fixtures.allocation],
    terminalEvidenceSessions: [],
    diagnostics: { ...fixtureInput().diagnostics, assistantFallback: fallback },
  });
}

test("4C-L-21: fallback unavailable for an attributed session is incomplete; other sessions ignored", () => {
  const attributed = buildAttributionSnapshot(attributedInput({
    attempted: true,
    availableSessions: [],
    unavailableSessions: [SESSION, "ses_other"],
  }));
  assertSnapshotV2(attributed);
  assert.equal(attributed.status, "incomplete");
  assert.deepEqual(codes(attributed), ["assistant_fallback_unavailable"]);
  assert.deepEqual(attributed.finalityReasons[0].sessions, [SESSION]);
  assert.deepEqual(attributed.diagnostics.assistantFallback.unavailableSessions, ["ses_other", SESSION].sort());
  assert.equal(attributed.measuredSteps.length, 1);
  assert.equal(
    attributed.measuredSteps[0].conservation.allocated + attributed.measuredSteps[0].conservation.unallocated,
    OUTPUT,
  );

  const unrelatedOnly = buildAttributionSnapshot(attributedInput({
    attempted: true,
    availableSessions: [],
    unavailableSessions: ["ses_other"],
  }));
  assertSnapshotV2(unrelatedOnly);
  assert.equal(unrelatedOnly.status, "final");
  assert.deepEqual(codes(unrelatedOnly), []);
  assert.deepEqual(unrelatedOnly.diagnostics.assistantFallback.unavailableSessions, ["ses_other"]);
});

test("4C-L-22: in-progress message does not burn the key; finalized message yields one rank-2 step", () => {
  const ledger = createLedger();
  const availability = createFallbackAvailability();
  availability.markAttempt(SESSION);
  availability.markUnavailable(SESSION);

  // Call-site order: project first, ingest only finalized usage, burn only after
  // a measured step was accepted by the ledger.
  const inProgress = projectAssistantMessage(pinnedMessage(MESSAGE), SESSION);
  assert.ok(inProgress);
  assert.equal(inProgress!.timeCompleted, undefined);
  assert.equal(inProgress!.sessionID, SESSION);
  assert.equal(availability.hasSeen(SESSION, MESSAGE), false, "in-progress must not burn the key");
  assert.deepEqual(ledger.ingestAssistantMessage(inProgress!), []);
  assert.deepEqual(ledger.listMeasuredSteps(), []);
  assert.equal(availability.seenCount(), 0);

  const finalized = projectAssistantMessage(pinnedMessage(MESSAGE, COMPLETED), SESSION);
  assert.ok(finalized);
  assert.equal(finalized!.timeCompleted, COMPLETED);
  const records = ledger.ingestAssistantMessage(finalized!);
  assert.equal(records.filter((record) => record.kind === "step" && record.label === "measured").length, 1);
  assert.equal(records.find((record) => record.kind === "step")?.status, "fallback");
  availability.markAccepted(finalized!.sessionID, finalized!.assistantMessageID);

  const measured = ledger.listMeasuredSteps();
  assert.equal(measured.length, 1, "exactly one rank-2 measured step");
  assert.equal(measured[0].rank, 2);
  assert.equal(measured[0].stepKey, STEP_KEY);
  assert.equal(measured[0].output, OUTPUT);
  assert.equal(availability.hasSeen(SESSION, MESSAGE), true);
  assert.equal(availability.seenCount(), 1);
  const fallback = availability.snapshot();
  assert.deepEqual(fallback.availableSessions, [SESSION]);
  assert.deepEqual(fallback.unavailableSessions, []);

  // A later finalized observation is deduped at both layers: the plugin skips
  // a seen key, and the ledger's strict key set rejects a repeated step.
  const replay = projectAssistantMessage(pinnedMessage(MESSAGE, COMPLETED + 1), SESSION);
  assert.ok(replay);
  if (!availability.hasSeen(replay!.sessionID, replay!.assistantMessageID)) {
    ledger.ingestAssistantMessage(replay!);
  }
  assert.deepEqual(ledger.ingestAssistantMessage(finalized!), []);
  assert.equal(ledger.listMeasuredSteps().length, 1);
  assert.equal(availability.seenCount(), 1);

  const step = measured[0];
  const fixtures = attributedFixtures(step);
  const snapshot = buildAttributionSnapshot(fixtureInput({
    steps: [step],
    calls: [fixtures.call],
    allocationResults: [fixtures.allocation],
    diagnostics: { ...fixtureInput().diagnostics, assistantFallback: fallback },
  }));
  assertSnapshotV2(snapshot);
  assert.equal(snapshot.status, "final");
  assert.deepEqual(codes(snapshot), []);
  assert.equal(snapshot.measuredSteps.length, 1);
  assert.equal(snapshot.measuredSteps[0].measuredOutput, OUTPUT);
  assert.equal(snapshot.measuredSteps[0].conservation.equalsOutput, true);
});

interface PluginFixture {
  snapshot: ToolAttributionSnapshot;
  ledgerRows: Array<Record<string, unknown>>;
  attributionRows: Array<Record<string, unknown>>;
  contextCalls: number;
}

/** Production plugin with a mock ctx; no host, network or credential is touched. */
async function runPluginFixture(): Promise<PluginFixture> {
  const directory = mkdtempSync(join(tmpdir(), "opencode-4c2-fallback-"));
  const paths = {
    correlation: join(directory, "correlator.jsonl"),
    ledger: join(directory, "ledger.jsonl"),
    attribution: join(directory, "attribution.jsonl"),
  };
  const envKeys = {
    correlation: "OPENCODE_TOKEN_ATTRIBUTION_CORRELATOR_LOG",
    ledger: "OPENCODE_TOKEN_ATTRIBUTION_LEDGER_LOG",
    attribution: "OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG",
  } as const;
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(envKeys) as Array<keyof typeof envKeys>) {
    const name = envKeys[key];
    saved.set(name, process.env[name]);
    process.env[name] = paths[key];
  }
  try {
    const hooks = new Map<string, (payload: unknown) => Promise<unknown> | unknown>();
    let contextCalls = 0;
    const registration = { dispose: async (): Promise<void> => undefined };
    const ctx = {
      session: {
        hook: async (name: string, callback: (payload: unknown) => unknown) => {
          hooks.set(`session:${name}`, callback);
          return registration;
        },
        context: async () => {
          contextCalls += 1;
          // First inspection sees an in-progress message; the cleanup
          // inspection sees the same identity finalized. Forbidden fields are
          // deliberately present to prove the projector drops them.
          return [{
            ...pinnedMessage(MESSAGE, contextCalls === 1 ? undefined : COMPLETED),
            prompt: "SENTINEL_PROMPT",
            text: "SENTINEL_TEXT",
            error: { message: "SENTINEL_ERROR_MESSAGE" },
            path: "/tmp/SENTINEL_PATH",
            apiKey: "SENTINEL_CREDENTIAL",
          }];
        },
      },
      tool: {
        hook: async (name: string, callback: (payload: unknown) => unknown) => {
          hooks.set(`tool:${name}`, callback);
          return registration;
        },
        list: async () => [],
      },
      mcp: { list: async () => ({ data: [] }) },
      event: {
        subscribe: () => (async function* () {
          yield {
            type: "session.step.ended",
            created: 1000,
            data: {
              sessionID: SESSION,
              assistantMessageID: TRIGGER_MESSAGE,
              finish: "stop",
              tokens: TOKENS,
              cost: 0,
            },
          };
          yield { type: "session.idle", created: 1100, data: { sessionID: SESSION } };
        })(),
      },
    } as unknown as Parameters<typeof plugin.setup>[0];

    const cleanup = await plugin.setup(ctx);
    for (const messageID of [TRIGGER_MESSAGE, MESSAGE]) {
      const payload = {
        sessionID: SESSION,
        messageID,
        id: `call_${messageID}`,
        tool: "shell",
        codemode: false,
      };
      await hooks.get("tool:execute.before")!(payload);
      await hooks.get("tool:execute.after")!({ ...payload, status: "completed" });
    }
    await cleanup?.();

    function readRows(path: string): Array<Record<string, unknown>> {
      const raw = readFileSync(path, "utf8").trim();
      if (raw.length === 0) return [];
      return raw.split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    }
    const ledgerRows = readRows(paths.ledger);
    const attributionRows = readRows(paths.attribution);
    const snap = attributionRows.find((row) => row.kind === "attribution_snapshot") as
      | ToolAttributionSnapshot
      | undefined;
    assert.ok(snap, "plugin must emit a schema-v2 attribution snapshot");
    return { snapshot: snap, ledgerRows, attributionRows, contextCalls };
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

test("4C-L-22-I: mock-ctx plugin resolves fallback availability without duplicate ingestion", async () => {
  const { snapshot, ledgerRows, attributionRows, contextCalls } = await runPluginFixture();
  assert.equal(contextCalls, 2, "one in-progress inspection and one finalized cleanup inspection");

  const fallbackSteps = ledgerRows.filter((row) =>
    row.kind === "step" && row.assistantMessageID === MESSAGE && row.label === "measured");
  assert.equal(fallbackSteps.length, 1, "exactly one rank-2 fallback step is ingested");
  assert.equal(fallbackSteps[0].status, "fallback");
  assert.equal(attributionRows.filter((row) => row.kind === "unavailable_step").length, 0);

  assertSnapshotV2(snapshot);
  assert.deepEqual(snapshot.diagnostics.assistantFallback.availableSessions, [SESSION]);
  assert.deepEqual(snapshot.diagnostics.assistantFallback.unavailableSessions, []);
  assert.equal(codes(snapshot).includes("assistant_fallback_unavailable"), false);
  const fallbackStep = snapshot.measuredSteps.find((step) => step.assistantMessageID === MESSAGE);
  assert.ok(fallbackStep, "rank-2 fallback step reaches the snapshot");
  assert.equal(fallbackStep!.measuredOutput, OUTPUT);
  assert.equal(fallbackStep!.conservation.equalsOutput, true);
  assert.equal(snapshot.measuredSteps.filter((step) => step.assistantMessageID === MESSAGE).length, 1);

  // Content-free: projection drops every forbidden field from the mock message.
  const serialized = JSON.stringify({ ledgerRows, attributionRows });
  for (const forbidden of [
    "SENTINEL", "/tmp/", "apiKey", "SENTINEL_PROMPT", "SENTINEL_TEXT",
    "SENTINEL_ERROR_MESSAGE", "SENTINEL_CREDENTIAL",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `leaked ${forbidden}`);
  }
});
