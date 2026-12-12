// 跑一遍，验证 mini harness 的四个关键行为：
// 1) 并行读（isConcurrencySafe 分组 + 池化）2) 权限闸 ask→拒绝 3) Stop hook 阻塞回灌 4) microcompact
const fs = require("fs");
const path = require("path");
const { TOOLS } = require("./tools");
const { query } = require("./harness");
const { makeScriptedModel } = require("./model");

const ROOT = path.join(__dirname, "fixture");
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });
for (const n of ["a.txt", "b.txt", "c.txt"]) fs.writeFileSync(path.join(ROOT, n), `line1 ${n}\nline2\nneedle ${n}\n`);

const T0 = Date.now();
const ts = () => `+${String(Date.now() - T0).padStart(4)}ms`;

const model = makeScriptedModel([
  {
    kind: "tools",
    text: "并行读三个文件，同时写 todo。",
    tools: [
      { name: "Read", input: { file_path: path.join(ROOT, "a.txt") } },
      { name: "Read", input: { file_path: path.join(ROOT, "b.txt") } },
      { name: "Read", input: { file_path: path.join(ROOT, "c.txt") } },
      { name: "TodoWrite", input: { todos: [{ content: "read", status: "completed" }] } },
    ],
  },
  {
    kind: "tools",
    text: "跑 grep（只读，可并发）和一次被拒的写入。",
    tools: [
      { name: "Grep", input: { pattern: "needle", path: ROOT } },
      { name: "Write", input: { file_path: path.join(ROOT, "new.txt"), content: "hi" } },
    ],
  },
  { kind: "text", text: "完成：读完三个文件，grep 命中，写入被权限闸拒绝。" },
]);

let stopHookFired = 0;

(async () => {
  const events = query({
    messages: [{ type: "user", message: { role: "user", content: "读三个文件并 grep needle" } }],
    systemPrompt: "You are a mini agent harness.",
    tools: TOOLS,
    model,
    permissionMode: "default",
    maxTurns: 6,
    // ask 分支：只放行只读之外的一次也不行 —— 这里明确拒绝写
    canUseTool: async (tool) => ({ behavior: "deny", message: `no interactive user; refusing ${tool.name}` }),
    summarize: async (msgs) => `[summary] ${msgs.length} messages compacted`,
    hooks: {
      PreToolUse: [
        async ({ tool, input }) => {
          console.log(`${ts()}   PreToolUse  ${tool.name} ${JSON.stringify(input).slice(0, 60)}`);
          return { decision: "approve" };
        },
      ],
      PostToolUse: [async ({ tool }) => console.log(`${ts()}   PostToolUse ${tool.name}`)],
      Stop: [
        async () => {
          if (stopHookFired++ === 0) {
            console.log(`${ts()}   Stop hook → 注入阻塞错误，强制再跑一回合`);
            return { blockingError: "You forgot to mention c.txt. Fix and finish." };
          }
          return {};
        },
      ],
    },
  });

  for await (const ev of events) {
    if (ev.type === "stream_request_start") console.log(`\n${ts()} ── turn ${ev.turnCount}: stream_request_start`);
    else if (ev.type === "assistant")
      console.log(`${ts()}   assistant  stop=${ev.message.stop_reason} blocks=${ev.message.content.map((b) => b.type).join(",")}`);
    else if (ev.type === "progress") console.log(`${ts()}   progress   ${ev.toolUseID} ${ev.data.stage}`);
    else if (ev.type === "user") {
      const b = ev.message.content[0];
      console.log(`${ts()}   result     ${b.tool_use_id} err=${!!b.is_error} :: ${String(b.content).replace(/\n/g, " ⏎ ").slice(0, 90)}`);
    } else if (ev.type === "system") console.log(`${ts()}   system     ${ev.subtype} ${JSON.stringify(ev).slice(0, 90)}`);
    else if (ev.type === "result") console.log(`${ts()}   RESULT     ${ev.subtype} turns=${ev.turnCount}`);
  }

  await demoContextManagement();
})();

// 第二个场景：把压缩阈值调低，观察 microcompact → autocompact 的两级收缩
async function demoContextManagement() {
  console.log("\n\n=== 场景 2：上下文管理（compactTokens=600）===");
  const steps = [];
  for (let i = 0; i < 6; i++) {
    steps.push({ kind: "tools", text: `round ${i}`, tools: [{ name: "Read", input: { file_path: path.join(ROOT, "a.txt") } }] });
  }
  steps.push({ kind: "text", text: "done" });

  const m2 = makeScriptedModel(steps);
  const ev2 = query({
    messages: [{ type: "user", message: { role: "user", content: "多轮读同一个文件" } }],
    systemPrompt: "You are a mini agent harness.",
    tools: TOOLS,
    model: m2,
    permissionMode: "bypassPermissions",
    compactTokens: 600,
    summarize: async (msgs) => `[summary] 压缩了 ${msgs.length} 条消息，保留了首条用户请求与最近 4 条`,
    hooks: {},
  });
  let mode = "";
  for await (const ev of ev2) {
    if (ev.type === "system" && (ev.subtype === "microcompact" || ev.subtype === "compact_boundary")) {
      console.log(`+${String(Date.now() - T0).padStart(4)}ms  system  ${ev.subtype}  ${JSON.stringify(ev).slice(0, 120)}`);
      mode = ev.subtype;
    }
  }
  console.log(`最后看到的收缩事件类型: ${mode || "(none)"}`);
}
