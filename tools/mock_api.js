// 本地假 Anthropic API —— 只为抓 Claude Code 真实发出的请求体
const http = require("http");
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "capture");
fs.mkdirSync(OUT, { recursive: true });
let n = 0;

function sse(res, events) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  let buf = "";
  for (const [ev, data] of events) buf += `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
  res.end(buf);
}

function msgStart(id, model) {
  return {
    type: "message_start",
    message: {
      id,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1234, output_tokens: 1 },
    },
  };
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const idx = ++n;
    let parsed = null;
    try {
      parsed = body ? JSON.parse(body) : null;
    } catch {}

    const rec = {
      idx,
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyBytes: body.length,
      body: parsed,
    };
    fs.writeFileSync(path.join(OUT, `req_${String(idx).padStart(2, "0")}.json`), JSON.stringify(rec, null, 2));
    console.log(`[${idx}] ${req.method} ${req.url}  ${body.length}B  msgs=${parsed?.messages?.length ?? "-"}  tools=${parsed?.tools?.length ?? "-"}`);

    if (req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end('{"error":"not found"}');
    }

    if (req.url.includes("count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 1234 }));
    }

    // 判断当前是第几轮：body 里有没有 tool_result
    const hasToolResult = JSON.stringify(parsed?.messages ?? []).includes('"tool_result"');
    const model = parsed?.model || "claude-sonnet-4-6";

    if (!hasToolResult) {
      // 第一轮：吐一个 Bash tool_use
      const id = `toolu_mock_${idx}`;
      const toolName = process.env.MOCK_TOOL || "PowerShell";
      const toolInput =
        toolName === "PowerShell"
          ? '{"command":"Write-Output hi-from-mock","description":"Print a marker line"}'
          : toolName === "ToolSearch"
            ? '{"query":"select:CronCreate"}'
            : '{"command":"echo hi-from-mock","description":"Print a marker line"}';
      sse(res, [
        ["message_start", msgStart(`msg_${idx}`, model)],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "先跑个命令看看。" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id, name: toolName, input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: toolInput } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    } else {
      sse(res, [
        ["message_start", msgStart(`msg_${idx}`, model)],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done-from-mock" } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    }
  });
});

server.listen(8899, "127.0.0.1", () => console.log("mock API on http://127.0.0.1:8899"));
