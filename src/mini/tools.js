// 工具契约 —— 对齐 Claude Code 的 Iq() 默认实现（cli.pretty.js:158562 / 158578）
const fs = require("fs");
const path = require("path");

const TOOL_DEFAULTS = {
  aliases: [],
  isEnabled: () => true,
  isReadOnly: () => false,          // 决定能否与其它工具并发、能否在 plan 模式放行
  isConcurrencySafe: () => false,   // 只有 true 才会被并发调度器并行执行
  isDestructive: () => false,
  needsPermissions: () => true,
  maxResultSizeChars: 100000,       // 超过则结果替换/截断（FZ4 那一步）
  async checkPermissions(input) {   // 工具自己的策略层，返回 allow / ask / deny
    return { behavior: "allow", updatedInput: input };
  },
  renderToolUseMessage: (input) => JSON.stringify(input).slice(0, 80),
  // 真实实现里工具自己把结构化结果转成给模型看的文本（这里是通用兜底）
  mapToolResultToToolResultBlockParam: (out, id) => ({
    type: "tool_result",
    tool_use_id: id,
    content: typeof out === "string" ? out : JSON.stringify(out).slice(0, 4000),
  }),
};

function defineTool(spec) {
  return Object.assign({}, TOOL_DEFAULTS, spec);
}

const ReadFile = defineTool({
  name: "Read",
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  needsPermissions: () => false,
  inputSchema: { file_path: "string", offset: "number?", limit: "number?" },
  async call({ file_path, offset = 0, limit = 200 }) {
    const all = fs.readFileSync(file_path, "utf8").split("\n");
    const slice = all.slice(offset, offset + limit);
    return { type: "text", file: { filePath: file_path, content: slice.join("\n"), numLines: slice.length, startLine: offset, totalLines: all.length } };
  },
  renderToolUseMessage: (i) => i.file_path,
});

const GrepTool = defineTool({
  name: "Grep",
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  needsPermissions: () => false,
  inputSchema: { pattern: "string", path: "string" },
  async call({ pattern, path: p }) {
    const re = new RegExp(pattern);
    const files = fs.statSync(p).isDirectory() ? walk(p) : [p];
    const hits = [];
    for (const f of files) {
      fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (re.test(line)) hits.push(`${f}:${i + 1}:${line.trim().slice(0, 120)}`);
      });
    }
    return hits.join("\n") || "(no match)";
  },
  renderToolUseMessage: (i) => i.pattern,
});

const WriteFile = defineTool({
  name: "Write",
  isDestructive: () => true,
  inputSchema: { file_path: "string", content: "string" },
  async call({ file_path, content }) {
    fs.mkdirSync(path.dirname(file_path), { recursive: true });
    fs.writeFileSync(file_path, content);
    return `wrote ${Buffer.byteLength(content)} bytes to ${file_path}`;
  },
  renderToolUseMessage: (i) => i.file_path,
});

const BashTool = defineTool({
  name: "Bash",
  inputSchema: { command: "string", description: "string?" },
  async checkPermissions(input) {
    // 真实实现里这里有 allow/deny 规则表 + 前缀匹配 + sandbox 判定
    if (/rm\s+-rf|\bcurl\b|\bwget\b/.test(input.command)) return { behavior: "ask", updatedInput: input };
    return { behavior: "allow", updatedInput: input };
  },
  async call({ command }) {
    const { execSync } = require("child_process");
    try {
      return execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).slice(0, 4000) || "(no output)";
    } catch (e) {
      return `exit ${e.status}: ${(e.stderr || e.message).toString().slice(0, 1000)}`;
    }
  },
  renderToolUseMessage: (i) => i.command,
});

const TodoWrite = defineTool({
  name: "TodoWrite",
  isReadOnly: () => false,
  isConcurrencySafe: () => true, // 纯内存状态，安全并发
  needsPermissions: () => false, // 同 CC：只有状态变更，不需要用户确认
  async checkPermissions(i) { return { behavior: "allow", updatedInput: i }; },
  inputSchema: { todos: "array" },
  // 修坑 3：不再就地改共享 ctx，改为返回 contextModifier，由调度器序列化合并
  async call({ todos }) {
    return {
      result: { ok: true, count: todos.length },
      contextModifier: (ctx) => ({ ...ctx, state: { ...ctx.state, todos } }),
    };
  },
  renderToolUseMessage: (i) => `${i.todos.length} items`,
});

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    e.isDirectory() ? walk(p, acc) : acc.push(p);
  }
  return acc;
}

const TOOLS = [ReadFile, GrepTool, WriteFile, BashTool, TodoWrite];
module.exports = { defineTool, TOOLS, findTool: (list, n) => list.find((t) => t.name === n || t.aliases.includes(n)) };
