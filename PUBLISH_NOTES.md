# 不随仓库发布的内容

本仓库**只发布方法、结论与自写实现**。以下内容留在本地，不提交、不发布：

| 内容 | 为什么不发 |
|---|---|
| 上游源码快照（`cli.js` / 美化版） | 版权头部声明 "All rights reserved"，再分发有法律风险 |
| 完整 system prompt / 注入块全文 | 同上，且属于产品的非公开实现 |
| 抓包原始 JSON（`req_*.json`） | 含设备指纹 `device_id`、`session_id`、`account_uuid` |
| 上游 changelog 原文 | 同上 |
| 本地项目约定 `CLAUDE.md` 内容 | 私人内容，含环境与工作习惯 |

## 已发布的内容

- 分析结论与架构图（原创）
- `src/mini/` 复刻实现（286 行核心，MIT）
- `tools/` 分析脚本（原创，用于分析**你自己拥有**的二进制/包）
- 对上游原文的**极短引用**，仅用于说明设计意图

## 风险与处理

1. 上游产品条款通常限制逆向与再分发。**发结论与自己的实现，风险低；发源码与本 dump，风险高。**
2. 若收到权利方异议：立刻把仓库转为 private，删除含引用的段落，保留原创分析。
3. 更稳的形态是先当**技术博客**发布（只讲设计），仓库只放 `src/mini` 与 `tools/`。博客的面试展示效果不比 repo 差，法律风险低一档。

## 提交前自检

```bash
git status --short          # 确认没有 *.tgz / capture / *.exe / 大 txt
git ls-files | grep -Ei 'capture|\.tgz|claude\.exe|prompt' || echo "clean"
```
