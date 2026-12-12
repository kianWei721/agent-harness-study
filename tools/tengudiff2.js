const fs = require("fs");
const read = (f) => fs.readFileSync(f, "latin1");

// 旧版：JS 源码里 key 都带引号 → 干净
const oldSrc = read("v21112/package/cli.js");
const oldSet = new Set([...oldSrc.matchAll(/tengu_[a-z0-9_]{2,40}/g)].map((m) => m[0]));

// 新版：在字符串池里取「两侧均有边界」的 token，滤掉拼接噪音
const newLines = read("s346.txt").split("\n");
const newSet = new Set();
for (const line of newLines) {
  const body = line.slice(line.indexOf("\t") + 1);
  for (const m of body.matchAll(/(?:^|[^a-z0-9_])(tengu_[a-z0-9_]{2,40})(?=$|[^a-z0-9_])/g)) newSet.add(m[1]);
}

const added = [...newSet].filter((x) => !oldSet.has(x)).sort();
const removed = [...oldSet].filter((x) => !newSet.has(x)).sort();
console.log(`clean old: ${oldSet.size}  clean new: ${newSet.size}  added: ${added.length}  removed: ${removed.length}`);

const groups = {};
for (const k of added) {
  const g = k.replace(/^tengu_/, "").split("_")[0];
  (groups[g] ||= []).push(k);
}
const rows = Object.entries(groups).sort((a, b) => b[1].length - a[1].length);
console.log("\n=== 新增事件按前缀聚合 ===");
for (const [g, ks] of rows.slice(0, 40)) console.log(String(ks.length).padStart(4), g.padEnd(22), ks.slice(0, 4).join(", "));

console.log("\n=== 重点前缀全量 ===");
for (const p of ["workflow", "monitor", "goal", "artifact", "fork", "project", "feedback", "finding", "cron", "wakeup", "proxy", "remote", "team", "fleet", "notif"]) {
  const sel = added.filter((k) => k.startsWith("tengu_" + p));
  if (sel.length) console.log(`\n[${p}] ${sel.length}\n  ` + sel.join("\n  "));
}
console.log("\n=== 消失（抽样 40）===");
console.log(removed.slice(0, 40).join(", "));
