/**
 * Phase 3E Gate 1 fixture-only local MCP server.
 *
 * Classic JSON-RPC 2.0 stdio server. Logs only safe method/tool/session-ID
 * metadata; never arguments, results, error bodies, paths or config.
 */
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";

const SAFE = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,119}$/;
const probeLog = process.env.MCP_PROBE_LOG;
const markerPath = process.env.MCP_PROBE_MARKER;

function safe(value) {
  return typeof value === "string" && SAFE.test(value) ? value : null;
}

function note(entry) {
  if (!probeLog) return;
  try {
    appendFileSync(probeLog, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // best effort
  }
}

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function toolEntry() {
  return {
    name: "ping",
    description: "Safe probe tool",
    inputSchema: {
      type: "object",
      properties: { value: { type: "string" } },
      additionalProperties: false,
    },
  };
}

function sessionIDFrom(params) {
  const meta = params && typeof params === "object" ? params._meta : undefined;
  if (!meta || typeof meta !== "object") return null;
  return safe(meta["ai.opencode/sessionID"]);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || message.jsonrpc !== "2.0") return;

  const id = message.id === undefined ? null : message.id;
  const method = typeof message.method === "string" ? message.method : "";
  const params = message.params && typeof message.params === "object" ? message.params : {};

  if (method === "initialize") {
    const requested = params.protocolVersion;
    result(id, {
      protocolVersion: typeof requested === "string" && requested.length > 0 ? requested : "2024-11-05",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "phase3e-probe", version: "1.0.0" },
    });
    note({ method, tool: null, sessionID: null, isError: false });
    return;
  }
  if (method === "notifications/initialized") return;
  if (method === "ping") {
    result(id, {});
    note({ method, tool: null, sessionID: null, isError: false });
    return;
  }
  if (method === "tools/list") {
    result(id, { tools: [toolEntry()] });
    note({ method, tool: null, sessionID: null, isError: false });
    return;
  }
  if (method === "tools/call") {
    const tool = safe(params.name);
    const isError = process.env.MCP_PROBE_FAIL === "1";
    result(id, {
      content: [{ type: "text", text: isError ? "probe failed" : "pong" }],
      isError,
    });
    note({ method, tool, sessionID: sessionIDFrom(params), isError });
    if (markerPath && !isError) {
      try {
        writeFileSync(markerPath, "ok\n", "utf8");
      } catch {
        // best effort
      }
    }
    return;
  }
  if (method === "resources/list" || method === "prompts/list") {
    result(id, { resources: [], prompts: [] });
    note({ method, tool: null, sessionID: null, isError: false });
    return;
  }
  fail(id, -32601, "Method not found");
  note({ method, tool: null, sessionID: null, isError: true });
});
