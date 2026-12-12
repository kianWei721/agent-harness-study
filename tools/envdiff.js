const fs = require("fs");
function envs(file) {
  const s = fs.readFileSync(file, "latin1");
  const set = new Set();
  for (const m of s.matchAll(/CLAUDE[A-Z0-9_]{3,60}/g)) set.add(m[0].replace(/_+$/, ""));
  return set;
}
const a = envs("v21112/package/cli.js");
const b = envs("v346/package/claude.exe");
const added = [...b].filter((x) => !a.has(x)).sort();
const removed = [...a].filter((x) => !b.has(x)).sort();
console.log(`old env: ${a.size}  new env: ${b.size}  added: ${added.length}  removed: ${removed.length}`);
const groups = {};
for (const k of added) {
  const g = k.replace(/^CLAUDE_CODE_?|^CLAUDE_/, "").split("_")[0] || "ROOT";
  (groups[g] ||= []).push(k);
}
console.log("\n=== 新增环境变量（按前缀分组）===");
for (const [g, ks] of Object.entries(groups).sort((x, y) => y[1].length - x[1].length))
  console.log(`\n[${g}] ${ks.length}\n  ` + ks.join("\n  "));
console.log("\n=== 消失（抽样 30）===\n" + removed.slice(0, 30).join(", "));
