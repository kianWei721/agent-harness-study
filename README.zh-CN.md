# Claude Code Agent Harness 逆向分析与复刻

**中文** · [English](README.md)

> 一份关于「AI Agent 运行时」的工程研究：静态拆解 → 200 个版本演进 diff → 线缆级行为抓包 → 可运行复刻。
> 原始证据（源码快照、抓包、prompt 全文）不随仓库发布，方法与结论见 [`docs/TECH_REPORT.md`](docs/TECH_REPORT.md)。

**三分钟路线**：[五个发现](#5-个关键发现) · [与 OpenAI Codex 对照](docs/COMPARISON.md) · [完整技术报告](docs/TECH_REPORT.md)

---

## 一句话

我拆了一个商用 Agent Harness（Claude Code 2.1.112 → 2.1.346），拿到它**真实的请求线缆格式**，提炼出 5 条可复用设计，并写出一个**能跑的同构实现**。

---

## 快速体验：离线运行演示

准备 Git 与较新的 Node.js 环境。此脚本化演示不需要 `npm install`、模型订阅、API Key 或模型服务。

```bash
git clone https://github.com/kianWei721/agent-harness-study.git
cd agent-harness-study
node src/mini/run.js
```

演示输出工具执行事件、权限拒绝、要求再次进入回合的 Stop hook，以及第二个上下文压缩场景。通过事件流可以独立于模型质量观察运行时机制。

**本地影响：** 每次运行会删除并重建 `src/mini/fixture/`，请勿在该目录保存个人文件。该实现用于工程学习，不是安全沙箱，请勿接入不可信模型或命令。

继续阅读：[架构与证据](docs/TECH_REPORT.md) · [运行时对照](docs/COMPARISON.md)。

---

## 做了什么（4 步）

| 步骤 | 方法 | 产出 |
|---|---|---|
| ① 静态拆解 | npm 包解包 + prettier 美化（14MB minified → 19MB / 576,843 行可读） | 工具契约、主循环、并发调度、权限、压缩、子代理的完整架构图 |
| ② 演进 diff | 对比 200 个发布（2.1.113 … 2.1.346，2026-04 → 2026-12） | 工具面 22→44、6 个新子系统、契约变更表 |
| ③ 行为抓包 | 把二进制指向本地假 API，跑真循环抓请求体 | 2.1.346 的 system 三层布局、延迟工具加载、回灌格式、治理指标 |
| ④ 复刻验证 | 重写同构实现，跑通并压测边界 | `mini/`：核心 286 行 / 全量 545 行，无依赖、无 API key 可跑；4 个生产级缺陷已修 |

---

## 5 个关键发现

### 1. 工具不是函数，是「行为对象」

一个工具由 10 个字段定义，而不是一个 `call()`：

```js
isReadOnly()            // plan 模式放行依据
isConcurrencySafe(input)// 按「具体入参」判定能否并发，不是按工具名
isDestructive()
checkPermissions(input, ctx) → {behavior:"allow"|"ask"|"deny", updatedInput}
maxResultSizeChars      // 超限结果落盘，可还原
renderToolUseMessage()  // 给人看
mapToolResultToToolResultBlockParam() // 给模型看
```

**为什么重要**：UI、权限、并发、序列化全部外置，加工具不改循环。

### 2. 上下文管理是「两级 + 断路器」，不是一次摘要

```
超长结果替换(FZ4) → microcompact(清旧 tool_result) → autocompact(模型摘要)
                                      ↑                      ↑
                            低频+高压才触发        连续回填超限 → rapid_refill_breaker 直接停
```

**关键洞察**：改历史前缀会让后续 KV cache 全失效，所以"便宜压缩"必须低频，否则省下的 token 不够赔缓存。

### 3. 权限拒绝是「数据」，不是异常

拒绝 / hook 拦截 / 工具报错，全部走同一条出路：生成 `is_error: true` 的 `tool_result` 回灌给模型，让它自己改道。
判决可审计：`permission_decision { decision, source, reason_type }`。

### 4. 指令分三层，为了不破缓存

| 层 | 放什么 | 缓存 |
|---|---|---|
| `system[]` | 稳定 doctrine（实测 7,124 字） | 打缓存断点 |
| `messages[0]` | 项目约定（CLAUDE.md，实测 2,963 字）包成 `<system-reminder>` | 随会话走，可压缩 |
| `messages[1]` | 动态环境（`role:"system"`，实测 13,631 字） | 不污染 system |

### 5. 工具超过 15 个就该做延迟加载

2.1.346 声明 23 个工具，**实际只发 14 个** + 一个占位符；其余只给名字，模型必须 `ToolSearch("select:X")` 才能调用，加载后 `tools 14→15`，回灌是新的 `tool_reference` 内容块。

---

## 复刻实现（`mini/`）

| 能力 | 实现 |
|---|---|
| 回合状态机 | 显式 `transition`，失败重入带原因 |
| 并发调度 | 按入参分组 + 30 行 generator 池（上限 10）+ **上下文修改整组跑完才合并** |
| 权限闸 | 6 模式 → allow/ask/deny，`checkPermissions` 双层 |
| 上下文 | 两级压缩 + 回填断路器 + Stop hook 同错熔断 |
| 扩展 | PreToolUse / PostToolUse / Stop 三类 hook |

实测修复效果：

```
修前：compact_boundary × 4（每回合都压）
修后：compact_boundary × 2 + microcompact × 1（带 cacheInvalidated）
熔断：{"subtype":"stop_hook_loop","repeats":3} / {"subtype":"rapid_refill_breaker"}
```

---

## 能证明的能力

| 岗位要求 | 证据 |
|---|---|
| 读得懂大型 TypeScript 代码库 | 19MB minified 还原为可读源码并定位到函数级 |
| 会做协议级逆向 | 本地假 API 抓包，还原 system 分层与工具加载协议 |
| 懂 LLM 应用的成本结构 | 缓存断点布局、压缩频率与 KV cache 失效的取舍 |
| 能设计多代理治理 | depth / concurrency / budget 三闸 + 禁止 fork 嵌套 |
| 能写出可运行实现 | `mini/` 核心 286 行（全量 545），无依赖，`node run.js` 直接跑 |
| 有工程判断力 | 主动识别并修复 4 个生产级缺陷（缓存击穿、抖振、竞态、死循环） |

---

## 工程判断

每个结论背后都有一次取舍。这里是我选的，以及各自付了什么代价。

| 决策点 | 选择 | 理由 | 代价 |
|---|---|---|---|
| 取证路线 | 三路交叉（静态 / 200 版本 diff / 线上抓包） | 单一来源无法证明行为性结论；现在每条结论有两个独立来源 | 工作量约翻倍 |
| 逆向深度 | 2.1.346 停在字符串池 + 行为观察，不写字节码反编译器 | 不写 bun 字节码解析器也拿到了同样结论 | 拿不到最新版的源码级细节 |
| 复刻范围 | 286 行核心，而不是 44 个工具的全家桶 | 目标是验证设计，不是复刻产品 | 不能直接当产品用 |
| 那四个缺陷 | 修掉，而不是只记录 | 设计边界只有在必须让它跑起来时才暴露 | 偏离最小实现 |
| 发布边界 | 只发结论、图和自写代码，不发上游源码与 prompt 全文 | 版权，加上读者应自己复现而不是听我说 | 读者必须自己跑复现那节 |
| 默认语言 | 英文为主，中文为辅 | 读者面更广 | 两份 README 要同步维护 |

**明确不在范围内**：2.1.346 字节码级的控制流还原、生产可用的 harness。这两条写在报告的局限一节里，而不是含糊过去。

## 实现对照

[`docs/COMPARISON.md`](docs/COMPARISON.md)：同样五个问题，问 Claude Code / OpenAI Codex / 本仓库，逐条给差异根因。

## 复现

```bash
cd agent-harness-study
node src/mini/run.js                 # 无 key 跑通 loop / 并发 / 权限 / 压缩
node tools/mock_api.js                 # 假 API 抓包器（:8899）
node tools/tools_table.js              # 静态抽取工具元属性表
```

完整方法与命令见 [`docs/TECH_REPORT.md`](docs/TECH_REPORT.md)。
