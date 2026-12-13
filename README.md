# Inside an Agent Harness

**English** · [中文](README.zh-CN.md)

A teardown of a commercial agent harness (Claude Code 2.1.112 → 2.1.346), the design principles extracted from it, and a 286-line zero-dependency reimplementation that runs.

> Method: static teardown → diff across 200 releases → wire-level capture against a local mock API → reimplementation, then a side-by-side with OpenAI Codex.

**Read in 3 minutes:** [Five findings](#five-findings) · [vs. OpenAI Codex](docs/COMPARISON.md) · [Full report](docs/TECH_REPORT.md)
> Raw upstream artifacts (source snapshots, full prompts, capture dumps) are **not** redistributed here — see [`docs/TECH_REPORT.md`](docs/TECH_REPORT.md) for method and results.

---

## TL;DR

I reverse-engineered how a production agent harness is built, captured the **actual request payloads** it emits, distilled five reusable design decisions, and wrote a working equivalent that fixes four real defects in the process.

The interesting part of this layer is not "getting the model to respond" — it's **keeping an unreliable model from doing damage over a long task**.

---

## Quick start: run the offline demo

Requires Git and a recent Node.js runtime. No npm install, model subscription, API key, or running model server is needed for this scripted demonstration.

```bash
git clone https://github.com/kianWei721/agent-harness-study.git
cd agent-harness-study
node src/mini/run.js
```

The demo prints tool execution events, permission denials, a Stop hook that requests another turn, and a second scenario for context compaction. Follow the event stream to understand the runtime independently of model quality.

**Local side effects:** the script deletes and recreates `src/mini/fixture/` on every run. Do not store personal files there. The implementation is educational, not a security sandbox; do not connect untrusted models or commands to its tools.

Read next: [architecture and evidence](docs/TECH_REPORT.md) or [runtime comparison](docs/COMPARISON.md).

---

## What I did

| Step | Method | Outcome |
|---|---|---|
| 1. Static teardown | Unpacked the npm package, de-minified 14 MB into 19 MB / 576,843 readable lines | Full map: tool contract, turn engine, concurrency scheduler, permission gate, compaction pipeline, subagents |
| 2. Release diff | Compared 200 releases (2.1.113 … 2.1.346, Apr → Dec 2026) | Public tool schemas 22 → 44, six new subsystems, a contract-change table |
| 3. Wire capture | Pointed the compiled binary at a local fake API and ran the real loop | The 2.1.346 request layout: three-layer system prompt, deferred tool loading, result framing |
| 4. Reimplementation | Rewrote the core, ran it, stress-tested the edges | `src/mini/`: zero dependencies, runs without an API key; four production defects fixed |

---

## Five findings

### 1. A tool is a behavior object, not a function

Ten fields define a tool. UI, permissions, concurrency and serialization are all externalized, so adding a tool never touches the loop.

```js
isReadOnly()                            // gates plan mode
isConcurrencySafe(input)                // decided per *input*, not per tool name
checkPermissions(input, ctx) → {behavior: "allow" | "ask" | "deny", updatedInput}
maxResultSizeChars                      // oversized results spill to disk, restorable
renderToolUseMessage()                  // for humans
mapToolResultToToolResultBlockParam()   // for the model
```

### 2. Context management is two-stage, with a circuit breaker

```
oversized-result replacement → microcompact (drop old tool results) → autocompact (model writes a summary)
                                        ↑                                  ↑
                          low frequency + high pressure            consecutive refills → break
```

**The key trade-off:** rewriting the message prefix invalidates the KV cache for everything after it. So the "cheap" compaction must fire rarely and only under real pressure — otherwise the tokens saved cost less than the cache it destroys.

### 3. A permission denial is data, not an exception

Denials, hook blocks and tool errors all exit through the same path: emit an `is_error` `tool_result` and feed it back, letting the model reroute. Verdicts stay auditable as `permission_decision { decision, source, reason_type }`.

### 4. Instructions are split into three layers to protect the cache

| Layer | Contents | Measured | Cache |
|---|---|---|---|
| `system[]` | Stable doctrine | 7,124 chars | cache breakpoint |
| `messages[0]` | Project instructions (CLAUDE.md) wrapped in `<system-reminder>` | 2,963 chars | travels with the session, compactable |
| `messages[1]` | Dynamic environment, `role: "system"` | 13,631 chars | never pollutes the system prompt |

### 5. Past ~15 tools, load them lazily

2.1.346 declares 23 tools and sends **only 14** plus a placeholder. The rest are name-only; the model must call `ToolSearch("select:X")` to fetch a schema. Observed: `tools 14 → 15`, with a new `tool_reference` content block on the wire.

---

## Reimplementation

`src/mini/` — 286 lines of core (545 total), no dependencies.

| Capability | Implementation |
|---|---|
| Turn state machine | Explicit `transition`, re-entry always carries a reason |
| Concurrency | Group by input, 30-line generator pool (limit 10), **context edits merged only after the group finishes** |
| Permissions | Six modes → allow / ask / deny, layered `checkPermissions` |
| Context | Two-stage compaction + refill breaker + same-error stop-hook breaker |
| Extension | PreToolUse / PostToolUse / Stop hooks |

Four defects found and fixed while building it:

| Defect | Symptom | Fix |
|---|---|---|
| Compaction breaks the prompt cache | Prefix rewritten every turn | Only when pressure > 50% and ≥ 3 turns since last run |
| Compaction thrashing | Still over budget after compacting → compacts again | ≥ 1 turn apart + two consecutive refills trip the breaker |
| Concurrent context race | Tools mutated shared state in place | Contract returns a `contextModifier`; direct mutation now throws |
| Stop-hook loop | Same blocking error retried forever | Hash-counted, breaks after 3 consecutive |

Observed after the fixes:

```
before: compact_boundary × 4   (every turn)
after : compact_boundary × 2 + microcompact × 1 (cacheInvalidated)

{"subtype":"stop_hook_loop","repeats":3}
{"subtype":"rapid_refill_breaker"}
```

---

## What this demonstrates

| Skill | Evidence |
|---|---|
| Reading large TypeScript codebases | 14 MB minified restored to function-level line references |
| Protocol-level reverse engineering | Local mock API capture; reconstructed system layering and tool-loading protocol |
| Cost awareness | Cache breakpoint layout; the trade-off between compaction frequency and KV-cache loss |
| Multi-agent governance | Depth / concurrency / budget gates; forks forbidden inside forks |
| Shipping runnable code | `src/mini/` — `node src/mini/run.js` works offline |
| Engineering judgment | Four production-grade defects identified and fixed |

---

## Engineering decisions

Every claim here came with a fork in the road. These are the ones I took, and what each cost.

| Decision | What I chose | Why | Cost |
|---|---|---|---|
| Evidence strategy | Three independent sources (static teardown / 200-release diff / live capture) | No single source can prove a behavioural claim; each conclusion now has two | Roughly double the effort |
| Reverse-engineering depth | Stopped at string pool + observed behaviour for 2.1.346; no bytecode decompiler | Reached the same conclusions without writing a bun bytecode parser | No source-level detail for the newest version |
| Scope of the reimplementation | 286-line core, not the full 44-tool product | The goal was validating the design, not cloning a product | Not a drop-in replacement |
| The four defects | Fixed them instead of documenting them | Design boundaries only surface when you have to make the thing work | Diverges from a strict minimal implementation |
| What gets published | Conclusions, diagrams and my own code; no upstream source or prompt dumps | Copyright, plus readers should reproduce rather than take my word | Readers must run the reproduce section themselves |
| Default language | English primary, Chinese secondary | Wider audience for the repo | Two READMEs to keep in sync |

**Explicitly out of scope:** a bytecode-level reconstruction of 2.1.346's control flow, and a production-ready harness. Both are listed as limitations in the report rather than papered over.

## Reproduce

```bash
# 1. Run the reimplementation (no API key needed)
node src/mini/run.js

# 2. Capture a CLI's real requests
node tools/mock_api.js        # local fake API on :8899
ANTHROPIC_BASE_URL=http://127.0.0.1:8899 ANTHROPIC_API_KEY=sk-ant-mock \
  claude -p "hi" --output-format stream-json --verbose

# 3. Extract tool metadata statically
node tools/tools_table.js && node tools/resolve.js Read Edit Bash
```

See [`docs/TECH_REPORT.md`](docs/TECH_REPORT.md) for methodology, evidence and limitations.

---

## Layout

```
docs/TECH_REPORT.md   full report: method, architecture, release diff, wire protocol, limitations
docs/index.html       single-page visual version (print to PDF)
docs/COMPARISON.md    same five questions asked of Claude Code, OpenAI Codex and this repo
src/mini/             the reimplementation
tools/                analysis scripts (mock API, de-minifier, string/UTF-16 extractors, diff tools)
PUBLISH_NOTES.md      what is intentionally not published, and why
```

## License

MIT for the original analysis, documentation and code. Third-party material is not included; short quotations appear for commentary only.
