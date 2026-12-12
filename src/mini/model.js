// 脚本化「模型」：离线复现 harness 行为，不需要 API key
function makeScriptedModel(script) {
  let i = 0;
  return async function model({ messages, tools }) {
    const step = script[Math.min(i, script.length - 1)];
    i++;
    const asked = messages.filter((m) => m.type === "assistant").length;
    void asked;
    if (step.kind === "text") {
      return { id: `msg_${i}`, role: "assistant", model: "scripted", stop_reason: "end_turn", content: [{ type: "text", text: step.text }] };
    }
    // tool_use 回合：一块 text + N 个 tool_use，模拟「一次吐多个并行读」
    const content = [];
    if (step.text) content.push({ type: "text", text: step.text });
    for (const [k, t] of step.tools.entries()) {
      content.push({ type: "tool_use", id: `toolu_${i}_${k}`, name: t.name, input: t.input });
    }
    void tools;
    return { id: `msg_${i}`, role: "assistant", model: "scripted", stop_reason: "tool_use", content };
  };
}

module.exports = { makeScriptedModel };
