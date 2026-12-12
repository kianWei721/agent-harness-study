# mini — 同构极简 Agent Harness

Claude Code 2.1.112 的 loop / 调度 / 权限 / 压缩抽出来重写了一遍，**能跑，不需要 API key**。
文件里每处关键逻辑都标了对应源码行号（见 `../HARNESS_MAP.md`）。

## 跑

```bash
node run.js
```

期望看到四件事：

1. **并行读**：turn 1 一次吐 3 个 Read + 1 个 TodoWrite，全部 `isConcurrencySafe` → 结果乱序返回（串行会严格按序）
2. **权限闸**：`Write` 在 default 模式下 `ask` → `canUseTool` 拒绝 → 生成 `is_error:true` 的 tool_result（不是抛异常）
3. **Stop hook**：回合末尾注入 `blockingError` → 循环自动再来一回合（对应 `cli.pretty.js:400764`）
4. **压缩**：场景 2 里阈值调低后出现 `compact_boundary`

单独验证 microcompact（清旧留新）：

```bash
node -e '
const {microcompact}=require("./harness");const m=[];
for(let i=0;i<6;i++){m.push({type:"assistant",message:{role:"assistant",content:[]}});
m.push({type:"user",message:{role:"user",content:[{type:"tool_result",tool_use_id:"t"+i,content:"R"+i}]}})}
console.log(microcompact(m).cleared)   // → 3
'
```

## 文件

| 文件 | 对应 Claude Code |
|---|---|
| `tools.js` | 工具契约（`Iq()` 默认实现）+ 5 个工具 |
| `harness.js` | `vXY` 主循环 / `eEz`+`hu8` 调度 / `jX8` 权限 / microcompact+autocompact |
| `model.js` | 脚本化模型，替代真实 API |
| `run.js` | 两个场景 + 断言式输出 |

## 换成真模型

把 `model.js` 换成一个真正调 API 的函数即可，签名不变：

```js
async function model({ messages, tools, systemPrompt }) {
  // messages: [{type:"user"|"assistant", message:{role, content:[...]}}]
  // tools: 需要转成 {name, description, input_schema}
  // 返回: { id, role:"assistant", stop_reason:"tool_use"|"end_turn", content:[...] }
}
```

`content` 里原样放 `{type:"tool_use", id, name, input}` / `{type:"text", text}`，harness 其余部分不用改。

## 已知差异（有意简化）

- 没有流式（真实实现边收边渲染，`FJY` 的 progress 通道 `398080`）
- `auto` 模式的分类器是规则替代，真实实现是调小模型
- 压缩摘要用固定字符串，真实实现是让模型按 `<analysis>/<summary>` 结构生成
- 没有持久化 transcript / `compact_boundary` 回放
