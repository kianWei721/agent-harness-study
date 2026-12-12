// 极简 Agent Harness —— 结构对齐 Claude Code 2.1.112 的 query loop
// 参考行号见 HARNESS_MAP.md（cli.pretty.js）
const { findTool } = require("./tools");

const MAX_TOOL_CONCURRENCY = Number(process.env.MAX_TOOL_CONCURRENCY || 10); // tEz()
const AUTO_COMPACT_TOKENS = Number(process.env.AUTO_COMPACT_TOKENS || 4000); // autocompact 阈值
const KEEP_RECENT_TOOL_RESULTS = 3; // microcompact 保留最近几条
// 修坑 1：microcompact 会改历史前缀 → 打穿 prompt cache。必须低频 + 高压才动。
const MICROCOMPACT_MIN_TURNS = Number(process.env.MICROCOMPACT_MIN_TURNS || 3);
const MICROCOMPACT_PRESSURE = Number(process.env.MICROCOMPACT_PRESSURE || 0.5);

// 修坑 4：Stop hook 同类阻塞错误连续 N 次就熔断，避免一直烧到 maxTurns
const MAX_SAME_BLOCKING = 3;
const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h;
};

const estTokens = (x) => Math.ceil(String(x).length / 4);

// ── 1. 权限闸：mode → allow / ask / deny / classify（对应 jX8, cli:46527）
function classifyPermission(mode, tool, input, rules) {
  if (rules.alwaysDenyRules.includes(tool.name)) return "deny";
  if (rules.alwaysAllowRules.includes(tool.name)) return "allow";
  if (!tool.needsPermissions()) return "allow";
  switch (mode) {
    case "bypassPermissions": return "allow";
    case "plan": return tool.isReadOnly() ? "allow" : "deny";
    case "dontAsk": return "deny";
    case "auto": return tool.isReadOnly() ? "allow" : "ask"; // 真实版把 toAutoClassifierInput 丢给分类模型
    case "acceptEdits": return tool.isReadOnly() ? "allow" : "ask";
    default: return "ask";
  }
}

async function gateToolUse(tool, input, ctx) {
  const verdict = classifyPermission(ctx.permissionMode, tool, input, ctx.rules);
  if (verdict === "deny") return { behavior: "deny", message: `denied by mode ${ctx.permissionMode}` };
  if (verdict === "allow") {
    const own = await tool.checkPermissions(input, ctx); // 工具自身策略也要求一次
    return own.behavior === "deny" ? own : { behavior: "allow", updatedInput: own.updatedInput ?? input };
  }
  return ctx.canUseTool(tool, input); // ask：真实 CLI 在这里弹 UI
}

// ── 2. 并发分组：连续 isConcurrencySafe 的 tool_use 归一组（eEz, cli:293346）
function partitionByConcurrency(toolUses, tools) {
  return toolUses.reduce((groups, tu) => {
    const tool = findTool(tools, tu.name);
    const safe = !!(tool && tool.isConcurrencySafe(tu.input));
    const last = groups.at(-1);
    if (safe && last?.safe) last.blocks.push(tu);
    else groups.push({ safe, blocks: [tu] });
    return groups;
  }, []);
}

// ── 3. 并发池：async generator 池化（hu8, cli:293284）
async function* pool(generators, limit) {
  const queue = [...generators];
  const running = new Set();
  const step = (g) => {
    const p = g.next().then((r) => ({ ...r, g, p }));
    return p;
  };
  while (running.size < limit && queue.length) running.add(step(queue.shift()));
  while (running.size) {
    const { done, value, g, p } = await Promise.race(running);
    running.delete(p);
    if (!done) {
      if (value !== undefined) yield value;
      running.add(step(g));
    } else if (queue.length) running.add(step(queue.shift()));
  }
}

// ── 4. 单次工具执行：PreToolUse → 权限 → call → PostToolUse（W78 + UJY, cli:398002）
async function* executeToolUse(tu, assistantMsg, ctx) {
  const tool = findTool(ctx.tools, tu.name);
  if (!tool) {
    yield mkResult(tu.id, `<tool_use_error>No such tool: ${tu.name}</tool_use_error>`, true, assistantMsg);
    return;
  }
  // PreToolUse hook：可以拦
  for (const hook of ctx.hooks.PreToolUse || []) {
    const r = await hook({ tool, input: tu.input, ctx });
    if (r?.decision === "block") {
      yield mkResult(tu.id, `<tool_use_error>Blocked by hook: ${r.reason}</tool_use_error>`, true, assistantMsg);
      return;
    }
  }
  const decision = await gateToolUse(tool, tu.input, ctx);
  if (decision.behavior !== "allow") {
    yield mkResult(tu.id, `User rejected: ${decision.message || "denied"}`, true, assistantMsg);
    return;
  }
  const input = decision.updatedInput;
  yield { type: "progress", toolUseID: tu.id, data: { stage: "start" } };
  let out, isError = false, contextModifier = null;
  try {
    out = await tool.call(input, ctx);
    // 修坑 3：工具想改上下文，必须返回 contextModifier，由调度器统一合并；
    // 直接改 ctx 会在并发组里产生竞态。
    if (out && typeof out === "object" && "result" in out) {
      contextModifier = out.contextModifier ?? null;
      out = out.result;
    }
  } catch (e) {
    out = `Error calling tool (${tool.name}): ${e.message}`;
    isError = true;
  }
  const mapd = tool.mapToolResultToToolResultBlockParam(out, tu.id);
  yield { type: "user", message: { role: "user", content: [mapd] }, toolUseResult: out };
  for (const hook of ctx.hooks.PostToolUse || []) await hook({ tool, input, out, isError, ctx });
  if (contextModifier) yield { contextModifier: { toolUseID: tu.id, modifyContext: contextModifier } };
  void isError;
}

function mkResult(id, text, isError, assistantMsg) {
  return {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: isError }] },
    toolUseResult: text,
    sourceToolAssistantUUID: assistantMsg?.uuid,
  };
}

// ── 5. 串行/并行调度（qyz / Kyz / P78, cli:293321-293380）
// ctxRef = { ctx }：并发组结束后才把 contextModifier 依次合并，串行组即时合并。
async function* runToolUses(toolUses, assistantMsg, ctxRef) {
  for (const group of partitionByConcurrency(toolUses, ctxRef.ctx.tools)) {
    if (group.safe) {
      const modifiers = {};
      for await (const ev of pool(
        group.blocks.map((tu) => executeToolUse(tu, assistantMsg, ctxRef.ctx)),
        MAX_TOOL_CONCURRENCY,
      )) {
        if (ev.contextModifier) (modifiers[ev.contextModifier.toolUseID] ||= []).push(ev.contextModifier.modifyContext);
        yield ev;
      }
      // 并发组结束后才合并 context 修改，避免竞态
      for (const tu of group.blocks) for (const fn of modifiers[tu.id] || []) ctxRef.ctx = fn(ctxRef.ctx);
    } else {
      for (const tu of group.blocks) {
        for await (const ev of executeToolUse(tu, assistantMsg, ctxRef.ctx)) {
          if (ev.contextModifier) ctxRef.ctx = ev.contextModifier.modifyContext(ctxRef.ctx);
          yield ev;
        }
      }
    }
  }
}

// ── 6. 上下文管理：microcompact（清旧 tool_result）+ autocompact（出摘要边界）
function microcompact(messages, keep = KEEP_RECENT_TOOL_RESULTS) {
  const assistantIdx = messages.map((m, i) => (m.type === "assistant" ? i : -1)).filter((i) => i >= 0);
  const cutoff = assistantIdx.at(-keep) ?? 0;
  let cleared = 0;
  const out = messages.map((m, i) => {
    if (i >= cutoff || m.type !== "user" || !Array.isArray(m.message?.content)) return m;
    const content = m.message.content.map((b) => {
      if (b.type !== "tool_result" || String(b.content).startsWith("[Old")) return b;
      cleared++;
      return { ...b, content: "[Old tool result content cleared]" };
    });
    return { ...m, message: { ...m.message, content } };
  });
  return { messages: out, cleared };
}

async function autocompact(messages, systemPrompt, summarize, compactTokens = AUTO_COMPACT_TOKENS) {
  const used = estTokens(JSON.stringify(messages)) + estTokens(systemPrompt);
  if (used < compactTokens) return { messages, compaction: null };
  const firstUser = messages.find((m) => m.type === "user");
  const keep = messages.slice(-4);
  const summary = await summarize(messages);
  const compacted = [
    firstUser,
    { type: "system", subtype: "compact_boundary", content: "Conversation compacted", compactMetadata: { trigger: "auto", preTokens: used } },
    { type: "user", isMeta: true, message: { role: "user", content: `<summary>${summary}</summary>` } },
    ...keep,
  ];
  return { messages: compacted, compaction: { preTokens: used, postTokens: estTokens(JSON.stringify(compacted)) } };
}

// ── 7. 主循环（vXY, cli:400330）
async function* query({ messages, systemPrompt, tools, model, permissionMode = "default", maxTurns, hooks = {}, canUseTool, summarize, compactTokens }) {
  const ctxRef = {
    ctx: {
      tools, permissionMode, hooks, canUseTool,
      rules: { alwaysAllowRules: [], alwaysDenyRules: [] },
      state: {},
      // 只读：想改状态请返回 contextModifier，别就地改
      setAppState: () => {
        throw new Error("setAppState is disabled: return a contextModifier instead");
      },
    },
  };
  let turnCount = 1;
  let persistent = [...messages];
  const budget = compactTokens ?? AUTO_COMPACT_TOKENS;

  // 压缩熔断状态（对应 rapid_refill_breaker）与 Stop hook 去重表
  const track = { lastCompact: 0, lastMicro: 0, rapidRefills: 0 };
  const stopHookSeen = new Map();

  while (true) {
    yield { type: "stream_request_start", turnCount };

    const pressure = estTokens(JSON.stringify(persistent)) + estTokens(systemPrompt);

    // 1) microcompact：改前缀会让后续 KV cache 全失效 → 只在高压且距上次够久时动
    if (pressure > budget * MICROCOMPACT_PRESSURE && turnCount - track.lastMicro >= MICROCOMPACT_MIN_TURNS) {
      const mc = microcompact(persistent, KEEP_RECENT_TOOL_RESULTS);
      if (mc.cleared) {
        persistent = mc.messages;
        track.lastMicro = turnCount;
        yield { type: "system", subtype: "microcompact", clearedResults: mc.cleared, cacheInvalidated: true };
      }
    }

    // 2) autocompact：两次之间至少隔 1 回合，压缩后仍顶格就计一次回填
    if (turnCount - track.lastCompact >= 2) {
      const ac = await autocompact(persistent, systemPrompt, summarize, budget);
      if (ac.compaction) {
        persistent = ac.messages;
        track.lastCompact = turnCount;
        const ratio = ac.compaction.postTokens / budget;
        if (ratio > 0.95) {
          if (++track.rapidRefills >= 2) {
            yield { type: "result", subtype: "rapid_refill_breaker", ratio };
            return { reason: "rapid_refill_breaker", turns: turnCount };
          }
        } else track.rapidRefills = 0;
        yield { type: "system", subtype: "compact_boundary", ...ac.compaction };
      }
    }

    // 调模型（流式）
    const assistant = await model({ messages: persistent, tools, systemPrompt });
    persistent.push({ type: "assistant", uuid: `a${turnCount}`, ...assistant });
    yield { type: "assistant", message: assistant };

    if (assistant.stop_reason !== "tool_use") {
      // 回合末：Stop hook 可以塞回「阻塞错误」逼模型继续，但同类错误连续 N 次就停
      const blocking = [];
      for (const hook of hooks.Stop || []) {
        const r = await hook({ messages: persistent, ctx: ctxRef.ctx, stopHookActive: stopHookSeen.size > 0 });
        if (r?.preventContinuation) return { reason: "stop_hook_prevented", turns: turnCount };
        if (r?.blockingError) {
          const h = hash(r.blockingError);
          const n = (stopHookSeen.get(h) || 0) + 1;
          stopHookSeen.set(h, n);
          if (n > MAX_SAME_BLOCKING) {
            yield { type: "result", subtype: "stop_hook_loop", repeats: n - 1, error: r.blockingError.slice(0, 120) };
            return { reason: "stop_hook_loop", turns: turnCount };
          }
          blocking.push({ type: "user", isMeta: true, message: { role: "user", content: r.blockingError } });
        }
      }
      if (blocking.length && (!maxTurns || turnCount + 1 <= maxTurns)) {
        persistent.push(...blocking);
        yield { type: "system", subtype: "blocking_errors", count: blocking.length, turnCount };
        turnCount++;
        continue;
      }
      return { reason: "completed", turns: turnCount };
    }

    // 有 tool_use：执行（内部自带并发/权限/hook）
    const toolUses = assistant.content.filter((b) => b.type === "tool_use");
    for await (const ev of runToolUses(toolUses, persistent.at(-1), ctxRef)) {
      if (ev.type === "user") persistent.push(ev);
      yield ev;
    }

    if (maxTurns && turnCount >= maxTurns) {
      yield { type: "result", subtype: "max_turns_reached", maxTurns, turnCount };
      return { reason: "max_turns", turns: turnCount };
    }
    turnCount++;
  }
}

module.exports = { query, pool, partitionByConcurrency, classifyPermission, microcompact, autocompact, estTokens };
