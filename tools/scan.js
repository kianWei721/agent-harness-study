const fs = require("fs");
const buf = fs.readFileSync(process.argv[2]);
console.log("size:", buf.length, "MB:", (buf.length / 1048576).toFixed(1));
const markers = [
  "isConcurrencySafe",
  "input_schema",
  "You are Claude Code",
  "tool_use_result",
  "$bunfs",
  "Bun__",
  "sourceMappingURL",
  "// @bun",
  "Workflow",
  "agentType",
  "__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__",
];
for (const m of markers) {
  const hits = [];
  let i = buf.indexOf(m, 0);
  while (i !== -1 && hits.length < 6) {
    hits.push(i);
    i = buf.indexOf(m, i + 1);
  }
  console.log(m.padEnd(36), hits.length ? hits.join(",") : "NOT FOUND");
}
// 找最长的「可打印 ASCII 连续段」（可能是 JS blob）
let best = { start: 0, len: 0 }, cur = { start: -1, len: 0 };
for (let i = 0; i < buf.length; i++) {
  const b = buf[i];
  const printable = b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126) || (b >= 0xc2 && b <= 0xf4);
  if (printable) {
    if (cur.start === -1) cur = { start: i, len: 0 };
    cur.len++;
  } else {
    if (cur.len > best.len) best = cur;
    cur = { start: -1, len: 0 };
  }
}
if (cur.len > best.len) best = cur;
console.log("longest printable run: offset", best.start, "len", best.len, `(${(best.len / 1048576).toFixed(1)}MB)`);
