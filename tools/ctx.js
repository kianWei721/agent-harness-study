const fs = require("fs");
const lines = fs.readFileSync("u16.txt", "utf8").split("\n");
const kw = new RegExp(process.argv[2], "i");
const max = Number(process.argv[3] || 5);
const pad = 260;
const seen = new Set();
let n = 0;
for (const line of lines) {
  const tab = line.indexOf("\t");
  if (tab < 0) continue;
  const body = line.slice(tab + 1);
  const m = kw.exec(body);
  if (!m) continue;
  const snip = body.slice(Math.max(0, m.index - pad), m.index + pad).replace(/\s+/g, " ").trim();
  const key = snip.slice(0, 80);
  if (seen.has(key)) continue;
  seen.add(key);
  console.log(`\n[${line.slice(0, tab)}] …${snip}…`);
  if (++n >= max) break;
}
