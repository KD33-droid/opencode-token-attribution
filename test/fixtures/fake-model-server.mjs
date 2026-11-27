/**
 * Test-only OpenAI-compatible model fixture.
 *
 * Supplies a scripted model response; OpenCode itself parses the tool call,
 * checks permissions, executes the real built-in shell tool, and fires hooks.
 * No credentials, no external network, no raw prompt/output logging.
 */
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";

// Tool fixture commands write markers under .smoke/. Create that directory
// relative to this fixture so a fresh checkout or isolated project copy does
// not need an undocumented manual prerequisite.
mkdirSync(new URL("../../.smoke/", import.meta.url), { recursive: true });

const port = Number(process.env.FAKE_MODEL_PORT ?? 8765);
const multiMode = process.env.FAKE_TOOL_MODE === "multi";
const multiCount = Math.min(8, Math.max(1, Number(process.env.FAKE_MULTI_TOOL_COUNT ?? 3)));
const multiSameName = process.env.FAKE_MULTI_TOOL_SAME_NAME === "1";
const multiIdPrefix = process.env.FAKE_MULTI_TOOL_ID_PREFIX ?? "call_multi";
const executeMode = process.env.FAKE_EXECUTE === "1";
const subagentMode = process.env.FAKE_SUBAGENT === "1";
let subagentIssued = false;
let childToolIssued = false;
const executeScript = 'const r = await tools.shell({ command: "printf ok > .smoke/codemode-nested-marker" }); return r;';
const fail = process.env.FAKE_TOOL_FAIL === "1";
const command = fail
  ? "printf fail > .smoke/native-tool-fail-marker; exit 7"
  : "printf ok > .smoke/native-tool-marker";

let toolCallIssued = false;
let requestCount = 0;

function chunk(delta, finishReason) {
  return {
    id: "chatcmpl-smoke",
    object: "chat.completion.chunk",
    created: 0,
    model: "tool",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function sse(frames) {
  return `${frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")}data: [DONE]\n\n`;
}

const server = createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.startsWith("/v1/chat/completions")) {
    res.writeHead(404);
    res.end();
    return;
  }

  let raw = "";
  req.on("data", (part) => {
    raw += part;
  });
  req.on("end", () => {
    let payload = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }

    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const hasToolResult = messages.some((message) => message?.role === "tool");
    const tools = Array.isArray(payload.tools) ? payload.tools : [];
    console.log(
      JSON.stringify({
        request: ++requestCount,
        roles: messages.map((message) => message?.role).filter(Boolean),
        toolCount: tools.length,
        hasToolResult,
        toolCallIssued,
      }),
    );
    const names = tools.map((tool) => tool?.function?.name).filter(Boolean);
    let frames;
    const serializedMessages = JSON.stringify(messages); // fixture-local only; never logged
    const isChild = subagentMode && serializedMessages.includes("You are a subagent spawned by another session.");

    if (subagentMode && isChild && !childToolIssued && names.includes("shell")) {
      childToolIssued = true;
      const final = chunk({}, "tool_calls");
      final.usage = { prompt_tokens: 101, completion_tokens: 21, total_tokens: 122 };
      frames = [
        chunk({ role: "assistant", tool_calls: [{
          index: 0, id: "call_child_1", type: "function",
          function: { name: "shell", arguments: JSON.stringify({ command: "printf ok > .smoke/subagent-child-marker" }) },
        }] }, null),
        final,
      ];
    } else if (subagentMode && !subagentIssued && !isChild && names.includes("subagent")) {
      subagentIssued = true;
      const final = chunk({}, "tool_calls");
      final.usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
      frames = [
        chunk({ role: "assistant", tool_calls: [{
          index: 0, id: "call_subagent_1", type: "function",
          function: { name: "subagent", arguments: JSON.stringify({ agent: "probe_child", description: "child probe", prompt: "perform child work" }) },
        }] }, null),
        final,
      ];
    } else if (hasToolResult || toolCallIssued) {
      frames = [chunk({ role: "assistant", content: "done" }, null), chunk({}, "stop")];
    } else if (names.length > 0) {
      toolCallIssued = true;
      const name = executeMode && names.includes("execute")
        ? "execute"
        : process.env.FAKE_TOOL_NAME
        ? process.env.FAKE_TOOL_NAME
        : names.includes("shell")
          ? "shell"
          : names.includes("bash")
            ? "bash"
            : names[0];
      const final = chunk({}, "tool_calls");
      final.usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
      const toolCalls = [];
      const count = multiMode ? multiCount : 1;
      for (let index = 0; index < count; index += 1) {
        const callName = multiMode && !multiSameName && names.length > 1
          ? names[index % names.length]
          : name;
        const callCommand = multiMode
          ? `printf ok > .smoke/multi-marker-${index} # ${"x".repeat(index)}`
          : command;
        toolCalls.push({
          index,
          id: multiMode ? `${multiIdPrefix}_${index}` : "call_smoke_1",
          type: "function",
          function: {
            name: callName,
            arguments: JSON.stringify(callName === "execute" ? { code: executeScript } : { command: callCommand }),
          },
        });
      }
      frames = [
        chunk({ role: "assistant", tool_calls: toolCalls }, null),
        final,
      ];
    } else {
      frames = [chunk({ role: "assistant", content: "done" }, null), chunk({}, "stop")];
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "close",
    });
    res.end(sse(frames));
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`FAKE_MODEL_READY ${port}`);
});
