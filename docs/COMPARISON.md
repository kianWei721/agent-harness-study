# 三份实现对照：Claude Code / OpenAI Codex / mini

> 同一组五个问题，问三种实现。差异比"谁更好"更有价值 —— 每处不同都对应一个真实的工程取舍。
> Claude Code 结论来自本地取证（`docs/TECH_REPORT.md`）；Codex 来自 `openai/codex` 主干源码（2026-12，文件路径与行号已标注）；mini 是本仓库的复刻。

---

## 速览

| 问题 | Claude Code | OpenAI Codex | mini |
|---|---|---|---|
| 工具并发 | **按入参**判定 + 连续分组 + 池 | **读写锁**：并行拿读锁、独占拿写锁 | 照抄 CC（分组 + 池） |
| 上下文 | 三级压缩 + 回填断路器 + 服务端 edits | inline auto-compact + **远端压缩 v2** + 分媒体预算 | 两级 + 断路器 |
| 权限 | **模式枚举** → allow/ask/deny/classify | **权限 profile** + 执行时求交 + 动态申请 | 模式枚举（简化） |
| 多代理 | Agent 工具 + 深度/并发/预算三闸 | **控制面**：mailbox / budget / interrupt | 未实现 |
| 恢复 | transcript + 压缩边界 + 位置化缓存 | **事件日志（JSONL）+ SQLite 索引 + cursor** | 未实现 |

---

## 一、工具并发

### Claude Code
```js
// 分组：连续的 isConcurrencySafe(input) 才合并
{ safe, blocks }[] = partitionByConcurrency(toolUses, tools)
// 执行：安全组进 30 行 generator 池（上限 10），组末合并 contextModifier
```

### Codex —— 同一问题，不同解法
`codex-rs/core/src/tools/parallel.rs`

```rust
parallel_execution: Arc<RwLock<()>>,          // 全局读写锁
let supports_parallel = router.tool_supports_parallel(&call);   // :220
let guard = if supports_parallel {
    lock.read()      // :349  并行：共享锁，可与其它读共存
} else {
    lock.write()     // :355  独占：等所有读结束，且阻塞新读
};
```

**这不是分组，是读者-写者语义**：安全的调用共享读锁、彼此并行；不安全的调用要求写锁，天然排斥。

### 差异的根因

| | 分组（CC） | 锁（Codex） |
|---|---|---|
| 实现复杂度 | 要写分组算法 + 池 + 顺序保持 | 交给 `RwLock`，十几行 |
| 结果顺序 | 显式控制（按组按序） | 完成即返回，顺序由调用方处理 |
| 饥饿风险 | 无 | 一个长写锁会挡住所有读 |
| 判定粒度 | **按入参**（`Read a` 安全 / `Read -` 不安全） | **按工具**（`tool_supports_parallel`） |

> 面试价值：能说出"分组和读写锁是同一约束的两种表达，锁更简单但会饥饿"比背实现强。

---

## 二、上下文与压缩

### Claude Code
```
超大结果落盘 → 清旧 tool_result 正文（低频高压）→ 模型摘要；压完仍顶格 → 熔断
服务端另有 context_management.edits（clear_thinking…）
```

### Codex
- `compact.rs`：`run_inline_auto_compact_task` / `run_compact_task`，压缩是一个**独立任务**而不是循环里的一段；
- `compact_remote_v2*`：**远端压缩**（服务端参与），与 CC 的 `context_management` 是同一个方向；
- `compact_retained_tool_outputs` / `compact_token_budget` / `compact_audio`：按内容类型分预算（图片、音频、工具输出各有额度）；
- `compact_pending_input`：压缩时对"未消费的输入"有保留规则。

### 关键观察
两家独立收敛到同两个结论：
1. **压缩要有独立预算维度**（不是只有一个总 token 数）；
2. **服务端也参与压缩**（CC 的 edits / Codex 的 remote v2）—— 因为客户端看不见服务端的缓存与截断行为。

> 对 mini 的启示：`compactTokens` 单阈值是玩具级；真实实现至少要"总预算 + 分类预算 + 保留规则"。

---

## 三、权限

### Claude Code：模式枚举
```
default / plan / acceptEdits / bypassPermissions / dontAsk / auto
判定：规则表 → 工具 checkPermissions → 模式 → 分类器
输出：allow / ask / deny，附审计三元组 {decision, source, reason_type}
```

### Codex：权限是**可合并的数据结构**
`codex-rs/protocol/src/approvals.rs`
```rust
pub enum EscalationPermissions {
    AdditionalPermissionProfile(AdditionalPermissionProfile),  // 与当前 turn 的权限合并
    ResolvedPermissionProfile(ResolvedPermissionProfile),      // 整体替换
}
```
- `permission_profile_intersection.rs`：多来源权限（会话、turn、工具申请）**求交**，不是覆盖；
- `request_permissions` 工具：**agent 可以主动申请更多权限**，带 `PermissionGrantScope`（授权范围）；
- `ExecPolicyAmendment`：agent 可提议把"命令前缀"加入 allow 规则（`prefix_rule(decision="allow")`）—— **运行时学习 allowlist**；
- `sandboxing/mod.rs` + `SandboxType`：seatbelt / landlock / 无沙箱，按平台；
- `permission_profile_snapshot.rs`：权限状态可快照，便于复现与排障。

### 差异的本质
| | 模式枚举（CC） | 权限 profile（Codex） |
|---|---|---|
| 表达力 | 6 个离散状态 | 文件系统 + 网络策略的组合 |
| 组合 | 靠规则表叠加 | 求交 + 合并 + 替换，有明确代数 |
| 可解释性 | 好（一个 mode 说清） | 差（要看 profile 求交结果，所以要 snapshot） |
| 动态授权 | 弱（切模式） | 强（工具可申请、可提议规则） |

> 一句话：CC 优化"人能不能理解"，Codex 优化"策略能不能组合"。做 orca 时，**先要可解释，再要可组合**。

---

## 四、多代理

### Claude Code
`Agent` 工具 + `subagent_type:"fork"` + 三道闸（depth / concurrency / budget）+ 禁止 fork 嵌套 + worktree 隔离；治理结果进 `subagent_stats`。

### Codex
`codex-rs/core/src/agent/control/` 是一整个**控制面**：
```
control/mailbox.rs     消息投递（代理之间通信）
control/budget.rs      预算
control/interrupt.rs   中断
control/completion.rs  完成语义
control/guardian_root_evidence.rs   证据链（谁授权了什么）
```
—— 不是"派个任务等结果"，而是**可寻址、可中断、可审计的代理进程**。

### 差异
CC 把多代理做成"工具 + 计数"；Codex 做成"控制面 + 通信原语"。
后者更适合长任务（要能中途插话、叫停、追加预算），前者更适合一次性的扇出-汇总。

> 对 orca 的启示：orca 现在是"派发-回收"式，若要支持"中途追问/叫停"，就得有 mailbox 和 interrupt，而不只是 `send`。

---

## 五、会话恢复

### Claude Code
transcript + `compact_boundary` 标记 + workflow 的位置化缓存（按第 N 次 `agent()` 复用）。

### Codex
`codex-rollout` crate：**全量事件日志**（JSONL，`SESSIONS_SUBDIR`）+ SQLite 索引 + cursor 分页 + 归档会话 + `daemon_recovery.rs`。

### 差异
CC 是"快照 + 边界"（恢复时要知道压缩过什么）；Codex 是"事件溯源"（恢复=重放，索引只是加速）。
事件溯源更强：能回答"当时为什么这么决定"；快照更省：不必重放全部历史。

> 对 orca 的启示：checkpoint 不要只存"当前状态"，要存**事件序列**。这样失败复盘能还原因果，而不只是结果。

---

## 六、三家共识（这些是"正确答案"，不用再纠结）

1. **权限在派发前拦，不靠提示词**。
2. **工具结果要对模型精简、对系统完整**（CC 的 `tool_use_result` / Codex 的 `ExecCommandToolOutput`）。
3. **必须有 sandbox 层**，且与权限层分离（权限决定"允不允许"，sandbox 决定"允许了也限制范围"）。
4. **压缩是独立任务**，不是循环里的顺手操作。
5. **telemetry 是设计的一部分**：没有 `permission_decision` / `compaction_status` 这类事件，线上问题无法归因。

---

## 七、对 orca 的 5 条具体结论

1. **判并发用"锁"而不是"分组"**：orca 的 worker 是外部进程，不是函数调用 —— 用资源锁（文件锁 / 目录锁）比维护分组表更稳。
2. **权限要做成数据，不要做成开关**：每个任务的权限写成一份 profile（可读目录、可写目录、可执行命令前缀、网络域），派发时求交，落盘快照。
3. **checkpoint 存事件序列 + 指针**：每步写 `{step, input_hash, decision, artifacts, exit_code}`，恢复时按指针重放，能回答"为什么"。
4. **多代理需要 interrupt 通道**：至少要有"暂停/追加指令/叫停"三种消息，否则长任务只能等它跑死。
5. **压缩/裁剪要分维度**：日志、diff、测试输出、截图各有预算，别用一个总 token 数管全部。

---

## 附：证据索引

| 结论 | 证据 |
|---|---|
| Codex 读写锁并发 | `core/src/tools/parallel.rs:59,220,349,355` |
| Codex 权限 profile | `protocol/src/approvals.rs:27-32`、`permissions/enforcement.rs`、`permission_profile_intersection.rs` |
| Codex 动态申请权限 | `protocol/src/request_permissions.rs` |
| Codex 压缩任务化 / 远端压缩 | `core/src/compact.rs`、`compact_remote_v2*.rs` |
| Codex 代理控制面 | `core/src/agent/control/{mailbox,budget,interrupt,completion}.rs` |
| Codex 会话事件日志 | `codex-rollout`（`SESSIONS_SUBDIR`、`Cursor`、`ThreadItem`） |
| Claude Code 侧 | 见 `docs/TECH_REPORT.md` |

> 说明：Codex 部分基于主干源码的**阅读**（未运行），行号对应抓取时的 `main`；摘要性结论已尽量给到文件级证据，未做字节级验证。
