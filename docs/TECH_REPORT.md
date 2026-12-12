# Claude Code Agent Harness 技术报告

**对象**：`@anthropic-ai/claude-code` 2.1.112（最后一个 JS bundle 版本）与 2.1.346（当前 bun 单文件二进制）
**方法**：静态拆解 + 版本 diff + 线缆级行为抓包 + 同构复刻
**结论**：这一层的核心不是"调通模型"，而是**用协议约束一个不可靠模型的行为**。5 条可复用设计见 §6，四条生产缺陷见 §7.2。

---

## 0. 摘要

Agent Harness = 模型之外的那层运行时：组 prompt、发请求、执行工具、管上下文、管权限、管多代理。

本文对商用实现做了三路取证：

1. **静态**：把 14MB minified 打包还原成 19MB / 576,843 行可读源码，定位到函数级（工具契约、回合引擎、并发调度、权限闸、压缩管线、子代理）。
2. **纵向**：比对 200 个发布（2.1.113 → 2.1.346，约 8 个月），确认**主循环未变、外围协议面重构**。
3. **行为**：把编译后的二进制指向本地假 API，抓其真实请求，得到 2.1.346 的 system 分层、工具延迟加载与回灌格式（非推测）。

最终用 286 行无依赖实现（全量 545 行）复刻核心并验证；过程中定位并修复 4 个真实缺陷。

---

## 1. 方法

### 1.1 为什么必须三路并用

| 单用 | 问题 |
|---|---|
| 只做静态 | 老版本可行（JS 可读）；新版本主模块是 bun 字节码，读不到逻辑 |
| 只做 diff | 拿到"改了什么"（工具、字段），拿不到"怎么串起来" |
| 只做抓包 | 拿得到线缆真相，但要能把它跑起来、且知道该看哪里 |

三路交叉后，每一条结论都有至少两个独立证据源。

### 1.2 抓包方法（复用价值最高）

```bash
node mock_api.js                      # 本地假 Anthropic API，127.0.0.1:8899
ANTHROPIC_BASE_URL=http://127.0.0.1:8899 \
ANTHROPIC_API_KEY=sk-ant-mock \
claude.exe -p "..." --output-format stream-json \
  --verbose --dangerously-skip-permissions
```

- 假服务器按 SSE 脚本回 `message_start / content_block_delta / message_delta / message_stop`
- 第一轮返回 `tool_use`，第二轮返回 `end_turn`，即可观察完整"请求 → 工具执行 → 回灌 → 再请求"
- 全程只打 loopback；会话内 `analytics_disabled: true`、`served_by_anthropic: false`

---

## 2. 形态演进

| | 2.1.112 | 2.1.346 |
|---|---|---|
| npm 包 | 47MB，`bin/claude` → `cli.js`（14MB minified） | 212KB 壳 + `bin/claude.exe` 占位符 |
| 真实代码 | JS | 295MB 单文件 bun 编译：主模块字节码 + 依赖明文 `// @bun` + 可读字符串池 |
| 启动 | Node 常驻 | `install.cjs` 拷原生二进制，**无 Node 常驻** |

> 影响：静态分析手段要从"美化 JS"切换为"字符串池 / UTF-16LE 提取 / 内嵌元数据"。

---

## 3. 静态架构（2.1.112）

### 3.1 工具契约

工具是 10 字段的行为对象（`cli.pretty.js:158562` 起）：

```js
{ aliases, isEnabled(), isReadOnly(), isConcurrencySafe(input), isDestructive(),
  needsPermissions(), maxResultSizeChars,
  checkPermissions(input, ctx) → {behavior, updatedInput},
  renderToolUseMessage(input), mapToolResultToToolResultBlockParam(out, id),
  call(input, ctx), description(), prompt(), inputSchema }
```

注册表示例（静态还原 45 个，摘要）：

| 工具 | 只读 | 可并发 | defer |
|---|---|---|---|
| Read / Grep / Glob | ✓ | ✓ | |
| Write / Edit / Bash | | | |
| Agent / Skill | | | |
| WebFetch / web_search | ✓ | ✓ | ✓ |
| TaskOutput / TaskStop | | ✓ | ✓ |
| TodoWrite | | ✓ | ✓ |

### 3.2 回合引擎（`cli.pretty.js:400330`）

```
while (true):
  yield stream_request_start
  messages = 超长结果替换(FZ4) → microcompact → autocompact
  assistant = 流式请求
  if aborted            → 冲刷剩余结果后返回
  if prompt_too_long    → reactive compact 重试一次
  if output token 截断  → 升 max_tokens → 注入"接着写"元消息（限次）
  if tool_use 解析失败  → 注入"重试"消息重来
  W = 执行工具 + Stop hook
  if W.preventContinuation → 停
  if W.blockingErrors      → turn++ 后 continue
```

要点：**每条重入都带 `transition.reason`**，恢复计数随状态显式传递，不靠全局变量。

### 3.3 并发调度（`cli.pretty.js:293284–293400`）

1. 上限：`CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`，默认 10
2. 分组：`inputSchema.safeParse` 成功后调 `isConcurrencySafe(parsedInput)`；连续安全的并成一组
3. 执行：安全组走 30 行 generator 池（`Promise.race` 推进、完成补位）；非安全组严格串行
4. **上下文修改整组跑完再合并**，消除并发读写竞态

### 3.4 权限

`mode → allow / ask / deny / classify`（6 模式：default / plan / acceptEdits / bypassPermissions / dontAsk / auto）。
判定顺序：规则表 → 工具 `checkPermissions` → 模式 → 必要时分类器。
**拒绝不是异常**：转成 `is_error` 的 `tool_result` 回灌。

### 3.5 子代理

定义结构：`{agentType, whenToUse, tools|disallowedTools, model, permissionMode, getSystemPrompt, maxTurns, isolation}`。
内置：Explore（haiku、禁写）、general-purpose（全工具）、Plan（只读）。
`isolation:"worktree"` 起临时 worktree 隔离改动。

---

## 4. 演进 diff：200 个版本

### 4.1 工具面

公开 schema 条目 **22 → 44**。新增分组：

| 组 | 工具 |
|---|---|
| 编排 | Workflow |
| 目标 | ProposeGoal |
| 事件 | Monitor、ReadNotifications、PushNotification |
| 任务 | TaskCreate / TaskGet / TaskUpdate / TaskList |
| 调度 | CronCreate / CronDelete / CronList、ScheduleWakeup、RemoteTrigger |
| 交付 | Artifact、Projects |
| 自省 | ProposeSkills、ReportFindings、SendFeedback |

移除：`Config`、`TaskOutput`（公开 schema 层）。

契约微调（原话）：Bash 后台命令默认 1800s / 上限 7200s；Read 增 `allow_large`；WebFetch 增 `offset`；Agent 新增 `fork` 类型、`effort`、`isolation:"remote"`，后台运行成默认。

### 4.2 五个协议面重构（真正的代差）

1. 上下文切三层保 prompt cache（详见 §5.1）
2. 工具延迟加载（§5.2）
3. 复杂 Team → `Workflow + Goal + 三闸子代理`
4. "给模型看 / 给系统用"分离：`tool_result` vs `tool_use_result` vs `tool_result_meta`
5. 外部输入显式标不可信（下载目录、粘贴内容、他人 Artifact）

### 4.3 治理指标

`result` 事件暴露：

```json
"subagent_stats": {
  "max_depth": 0, "spawned_by_subagents": 0,
  "refused": {"depth_limit":0,"concurrency_limit":0,"budget":0},
  "killed": {"parent":0,"user":0,"system":0}
}
"terminal_reason": "completed", "num_turns": 2, "queued_turn_count": 0
```

---

## 5. 行为抓包（2.1.346 线缆真相）

### 5.1 system 三层 + 缓存断点

| # | 长度 | cache | 内容 |
|---|---|---|---|
| 0 | 74 | — | `x-anthropic-billing-header: cc_version=...; cc_entrypoint=sdk-cli;` |
| 1 | 62 | ephemeral | `You are a Claude agent, built on Anthropic's Claude Agent SDK.` |
| 2 | 7,124 | ephemeral | 主 doctrine |

配套：`messages[0]`（user）= `<system-reminder>` 包住 CLAUDE.md（2,963 字）+ 用户输入；`messages[1]`（**role: "system"**）= 动态环境 13,631 字。

请求字段：`thinking:{type:"adaptive",display:"updates"}`、`context_management:{edits:[{type:"clear_thinking_20251015",keep:"all"}]}`、`output_config:{effort:"medium"}`、`max_tokens:128000`。

### 5.2 延迟工具加载（实测）

| 阶段 | tools |
|---|---|
| 首轮 | 14（另有 `DeferredToolPlaceholder`） |
| `ToolSearch("select:CronCreate")` 后 | 15 |

回灌 wire：

```json
{"role":"user","content":[
  {"type":"tool_result","tool_use_id":"...","content":[{"type":"tool_reference","tool_name":"CronCreate"}]},
  {"type":"text","text":"Tool loaded.","cache_control":{"type":"ephemeral"}}
]}
```

### 5.3 工具执行回灌

模型只见 `tool_result`（+ 最后一轮打 cache 断点）；系统另有 `tool_use_result`（结构化 stdout/stderr）与 `tool_result_meta`（`permission_decision`、`call_ended`）。

---

## 6. 可复用的 5 条设计

1. **工具 = 行为对象**，把 UI/权限/并发/序列化外置。
2. **并发安全按入参判定**，上下文修改延迟合并。
3. **拒绝是数据**：统一转 `is_error` 的 `tool_result`，判决留痕可审计。
4. **指令分三层**：稳定 doctrine / 项目约定 / 动态环境，压缩只动后两层。
5. **超过 ~15 个工具就延迟加载**，并把加载动作本身做成缓存断点。

---

## 7. 复刻与验证

### 7.1 实现（`mini/`，核心 286 行 / 全量 545 行，零依赖）

回合状态机、generator 并发池、按入参分组、权限闸、两级压缩、三类 hook。

### 7.2 定位并修复的 4 个真实缺陷

| 缺陷 | 现象 | 修法 | 验证 |
|---|---|---|---|
| microcompact 打穿缓存 | 每回合改历史前缀，KV cache 全失效 | 双闸：压力 >50% 预算 且 距上次 ≥3 回合 | 压缩次数 4 → 2 |
| autocompact 抖振 | 压缩后仍顶格 → 下轮再压，循环烧钱 | 至少隔 1 回合 + 连续 2 次顶格熔断 | `rapid_refill_breaker` |
| 并发 ctx 竞态 | 工具就地改共享状态 | 契约改为返回 `contextModifier`，`setAppState` 直接抛错 | TodoWrite 并发通过 |
| Stop hook 死循环 | 同类阻塞错误无限重试 | 按 hash 计数，连续 3 次熔断 | `stop_hook_loop` (4 次调用后停) |

---

## 8. 局限

- 2.1.346 主模块为 bun 字节码，**未反编译**；逻辑层结论来自行为抓包与字符串证据，非源码级。
- `Workflow` 续跑引擎、`Goal` 评估闭环、`precomputed_compact` 只拿到 schema 与遥测名，具体异常恢复状态机未还原。
- 抓包覆盖单机单配置（Windows / PowerShell 工具），其他平台工具集略有差异。

---

## 9. 复现手册

```bash
# 静态（2.1.112）
curl -x socks5h://127.0.0.1:10820 -o cc.tgz \
  https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-2.1.112.tgz
tar -xzf cc.tgz && node beautify.js package/cli.js cli.pretty.js   # 19MB / 20.6s
node tools_table.js && node resolve.js Read Edit Bash

# 二进制（2.1.346）
curl -x socks5h://127.0.0.1:10820 -o w.tgz \
  https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.346.tgz
tar -xzf w.tgz && node scan.js package/claude.exe
node u16.js 60            # UTF-16LE 语料（prompt 正文在这里）
node extract.js package/claude.exe s.txt 24
node envdiff.js && node tengudiff2.js

# 行为抓包
node mock_api.js
cd scratch/work && ANTHROPIC_BASE_URL=http://127.0.0.1:8899 \
  ANTHROPIC_API_KEY=sk-ant-mock \
  ../../package/claude.exe -p "hi" --output-format stream-json \
  --verbose --dangerously-skip-permissions

# 复刻验证
cd mini && node run.js
```

---

## 10. 证据说明

本仓库只发布**方法、结论与自写实现**。以下原始证据不随仓库分发：

- 上游源码快照（版权归 Anthropic，其头部声明 All rights reserved）
- 完整 system prompt / 注入块全文
- 抓包原始 JSON（含设备指纹与会话标识）
- 上游 changelog 文本

需要核对时可按 §9 的命令在本地自行复现；本文引用的上游原文仅为极短片段，用于说明设计意图。
