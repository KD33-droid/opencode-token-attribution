/**
 * Milestone 6 corrective fix — native TUI `/ta-stats` tests.
 *
 * Uses a stub TUI context (keymap slot + dialog + router). No live OpenCode
 * process, credentials, network, synthetic session input or model turn.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import plugin from "../plugins/token-attribution-correlator/tui/index.ts";

const SESSION = "ses_cur_7f3a";
const OTHER = "ses_other_91c2";

interface Alert {
  title: string;
  message: string;
}

interface Harness {
  ctx: any;
  alerts: Alert[];
  layers: any[];
  claims: any[];
  disposeCount: () => number;
  forbiddenCalls: () => string[];
}

function harness(logPath: string, route: any = { type: "session", sessionID: SESSION }): Harness {
  const alerts: Alert[] = [];
  const layers: any[] = [];
  const claims: any[] = [];
  let disposed = 0;
  const forbidden: string[] = [];
  const ctx: any = {
    options: { attributionLog: logPath },
    keymap: {
      layer(factory: () => any): void {
        layers.push(factory());
      },
    },
    ui: {
      slot(claim: any): () => void {
        claims.push(claim);
        claim.render({});
        return () => {
          disposed += 1;
        };
      },
      router: { current: () => route },
      dialog: {
        alert: (input: Alert): void => {
          alerts.push(input);
        },
      },
      toast: { show: () => undefined },
    },
    client: {
      session: {
        prompt: () => {
          forbidden.push("session.prompt");
        },
        synthetic: () => {
          forbidden.push("session.synthetic");
        },
      },
    },
  };
  return {
    ctx,
    alerts,
    layers,
    claims,
    disposeCount: () => disposed,
    forbiddenCalls: () => forbidden.slice(),
  };
}

function diagnostics(): Record<string, unknown> {
  return {
    collection: { errors: 0, errorKinds: [], abort: false, consumerTermination: "natural" },
    evictions: { collectorEphemeral: 0, toolCalls: 0, ledgerSteps: 0, overlappingAttribution: false },
    dropped: { unknownEvents: 0, malformedEvents: 0, droppedCalls: 0, droppedSteps: 0 },
    reconciliation: { verdicts: { consistent_diagnostic: 1 }, negativeResidualSessions: [], indeterminateSessions: [] },
    cleanup: { completed: true, failedStages: [] },
    assistantFallback: { attempted: false, availableSessions: [], unavailableSessions: [] },
    unavailableSteps: { total: 0, emitted: 0, truncated: false },
    correlation: { sessions: [{ sessionID: SESSION, degraded: false }], gapSignals: 0, sessionsTruncated: false },
  };
}

function step(sessionID: string, output: number, allocated: number, unallocated: number) {
  return {
    stepKey: `step_${sessionID}`,
    sessionID,
    assistantMessageID: `msg_${sessionID}`,
    measuredOutput: output,
    allocation: { allocated, unallocated, status: "final" },
    toolCalls: [{
      callID: `call_${sessionID}`,
      toolName: "shell",
      lifecycle: "COMPLETED_LIFECYCLE",
      semanticOutcome: "lifecycle_completed_unknown",
      allocation: { classification: "estimated", row: { callID: `call_${sessionID}`, allocated, allocationClass: "estimated" } },
    }],
    conservation: { allocated, unallocated, equalsOutput: allocated + unallocated === output, status: "final" },
  };
}

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "attribution_snapshot",
    schemaVersion: 2,
    targetVersion: "2.4.1",
    status: "incomplete",
    finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION] }],
    diagnostics: diagnostics(),
    measuredSteps: [step(SESSION, 340, 210, 130), step(OTHER, 50, 30, 20)],
    unavailableSteps: [{
      stepKey: "quarantined_step",
      sessionID: SESSION,
      assistantMessageID: "msg_quarantined",
      rank: 2,
      reason: "conflict",
      conflictCount: 1,
      candidates: [],
      basis: "conflict",
    }],
    unattributedOutput: 150,
    mcpRollups: [{
      serverKey: "srv_alpha",
      sourceClass: "mcp_resolved",
      allocated: 30,
      calls: 1,
      minConfidence: "high",
    }],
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

function withLog(content: string, body: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "m6-tui-stats-"));
  try {
    const file = join(dir, "attribution.jsonl");
    writeFileSync(file, content, "utf8");
    body(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(h: Harness): any {
  const commands = h.layers.flatMap((layer) => layer.commands ?? []);
  assert.equal(commands.length, 1);
  return commands[0];
}

test("M6-TUI-01: TUI plugin registers exactly one ta-stats slash command and disposes cleanly", () => {
  withLog("", (file) => {
    const h = harness(file);
    const cleanup = (plugin.setup as any)(h.ctx);
    const cmd = command(h);
    assert.equal(cmd.id, "ta-stats.summary");
    assert.equal(cmd.title, "Token Attribution");
    assert.deepEqual(cmd.slash, { name: "ta-stats" });
    assert.equal(cmd.palette, true);
    assert.match(cmd.description, /token-attribution snapshot/);
    assert.equal(h.claims.length, 1);
    assert.equal(h.claims[0].append, "app");
    assert.equal(h.layers[0].mode, "global");
    assert.equal(cmd.slash.name === "stats", false);
    cleanup();
    assert.equal(h.disposeCount(), 1);
  });
});

test("M6-TUI-02: dialog alert shows multi-line formatted summary with honest labels", () => {
  withLog(`${JSON.stringify({ kind: "setup" })}\n${JSON.stringify(snapshot())}\n`, (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    command(h).run();
    assert.equal(h.alerts.length, 1);
    assert.equal(h.alerts[0].title, "Token Attribution — /ta-stats");
    const message: string = h.alerts[0].message;
    assert.ok(message.split("\n").length <= 8, "output must stay compact");
    assert.match(message, /^Token Usage\n\nPrompt 1/);
    assert.match(message, /Tools: shell ~210/);
    assert.equal(message.includes(SESSION), false);
    assert.equal(message.includes(OTHER), false);
    for (const removed of ["CURRENT", "schema", "status", "Why:", "unallocated", "conflict", "cost", "limitation"]) {
      assert.equal(message.toLowerCase().includes(removed.toLowerCase()), false, `removed section: ${removed}`);
    }
    assert.deepEqual(h.forbiddenCalls(), []);
  });
});

test("M6-TUI-03: missing snapshot is a readable alert, not an error", () => {
  withLog("", (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    command(h).run();
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].message, /no completed snapshot available yet/);
    assert.equal(/\d/.test(h.alerts[0].message), false);
    assert.equal(h.alerts[0].message.includes(file), false);
    assert.deepEqual(h.forbiddenCalls(), []);
  });
});

test("M6-TUI-04: malformed and incomplete snapshots never crash or dump raw JSON", () => {
  withLog(`{not json\n${JSON.stringify({ kind: "attribution_snapshot", schemaVersion: 2 })}\n`, (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    assert.doesNotThrow(() => command(h).run());
    assert.equal(h.alerts.length, 1);
    assert.equal(h.alerts[0].message.includes("{not json"), false);
    assert.equal(h.alerts[0].message.includes(file), false);
    assert.ok(h.alerts[0].message.length > 20);
    assert.deepEqual(h.forbiddenCalls(), []);
  });
});

test("M6-TUI-05: no synthetic input and no model turn are triggered", () => {
  withLog(`${JSON.stringify(snapshot())}\n`, (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    command(h).run();
    assert.deepEqual(h.forbiddenCalls(), []);
    assert.equal(Object.keys(h.ctx).some((key) => key === "session"), false);
  });
});

test("M6-TUI-06: privacy sentinels in non-authoritative fields are not displayed", () => {
  const dirty = snapshot({
    finalityReasons: [{ code: "allocation_incomplete", sessions: [SESSION], detail: "RAW_PROMPT_SENTINEL" }],
    limitations: ["Tool/MCP token values are estimated, never measured"],
    extra_raw_field: "BEARER_TOKEN_SENTINEL",
  });
  withLog(`${JSON.stringify(dirty)}\n`, (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    command(h).run();
    const message = h.alerts[0].message;
    assert.equal(message.includes("RAW_PROMPT_SENTINEL"), false);
    assert.equal(message.includes("BEARER_TOKEN_SENTINEL"), false);
    assert.equal(message.includes(file), false);
  });
});

test("M6-TUI-07: MCP rollup is derived/run-wide/non-additive and never measured", () => {
  withLog(`${JSON.stringify(snapshot())}\n`, (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    command(h).run();
    const message = h.alerts[0].message;
    assert.match(message, /^Token Usage\n\nPrompt 1/);
    assert.match(message, /MCP: None/);
    assert.equal(message.includes("srv_alpha"), false);
    assert.equal(message.includes("run-wide"), false);
    assert.equal(message.toLowerCase().includes("measured"), false);
  });
});

test("M6-TUI-08: missing session route produces no fabricated session ID", () => {
  withLog(`${JSON.stringify(snapshot())}\n`, (file) => {
    const h = harness(file, { type: "home" });
    (plugin.setup as any)(h.ctx);
    command(h).run();
    assert.match(h.alerts[0].message, /no active session is available/);
    assert.equal(h.alerts[0].message.includes(SESSION), false);
    assert.deepEqual(h.forbiddenCalls(), []);
  });
});

test("M6-TUI-09: latest valid snapshot wins through the TUI path", () => {
  const older = snapshot({ measuredSteps: [step(SESSION, 111, 111, 0)] });
  const newer = snapshot({ measuredSteps: [step(SESSION, 777, 500, 277)], mcpRollups: [] });
  withLog(`${JSON.stringify({ kind: "setup" })}\n${JSON.stringify(older)}\n${JSON.stringify(newer)}\n`, (file) => {
    const h = harness(file);
    (plugin.setup as any)(h.ctx);
    command(h).run();
    assert.match(h.alerts[0].message, /Tools: shell ~500/);
    assert.equal(h.alerts[0].message.includes("~111"), false);
  });
});

test("M6-TUI-10: env override selects the configured log when no plugin option is present", () => {
  withLog(`${JSON.stringify(snapshot({ measuredSteps: [step(SESSION, 432, 300, 132)], mcpRollups: [] }))}\n`, (file) => {
    const previous = process.env.OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG;
    process.env.OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG = file;
    try {
      const h = harness("/does/not/exist.jsonl");
      delete h.ctx.options.attributionLog;
      (plugin.setup as any)(h.ctx);
      command(h).run();
      assert.match(h.alerts[0].message, /Tools: shell ~300/);
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG;
      else process.env.OPENCODE_TOKEN_ATTRIBUTION_ATTRIBUTION_LOG = previous;
    }
  });
});

test("M6-TUI-11: throwing router never fabricates a session ID", () => {
  withLog(`${JSON.stringify(snapshot())}\n`, (file) => {
    const h = harness(file);
    h.ctx.ui.router.current = () => { throw new Error("router unavailable"); };
    (plugin.setup as any)(h.ctx);
    assert.doesNotThrow(() => command(h).run());
    assert.match(h.alerts[0].message, /no active session is available/);
    assert.equal(h.alerts[0].message.includes(SESSION), false);
  });
});
