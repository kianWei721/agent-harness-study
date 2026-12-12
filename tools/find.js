const fs = require("fs");
const kw = process.argv[2];
const minLen = Number(process.argv[3] || 90);
const max = Number(process.argv[4] || 12);
const lines = fs.readFileSync("s346.txt", "latin1").split("\n");
const re = new RegExp(kw, "i");
const seen = new Set();
let n = 0;
for (const line of lines) {
  const body = line.slice(line.indexOf("\t") + 1).trim();
  if (body.length < minLen || !re.test(body)) continue;
  if (seen.has(body)) continue;
  seen.add(body);
  console.log(`\n[${line.split("\t")[0]}] ${body.slice(0, 520)}`);
  if (++n >= max) break;
}
console.log(`\n--- ${n} hits for /${kw}/`);
