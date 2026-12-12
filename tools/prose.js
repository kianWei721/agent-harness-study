const fs = require("fs");
const buf = fs.readFileSync(process.argv[2]);
const MIN = Number(process.argv[3] || 120);
const out = [];
const textB = (b) => b === 9 || (b >= 32 && b <= 126);
let start = -1;
const flush = (end) => {
  if (start === -1) return;
  const len = end - start;
  if (len >= MIN) {
    const s = buf.toString("latin1", start, end);
    const spaces = (s.match(/ /g) || []).length;
    const words = s.split(" ").filter((w) => /^[A-Za-z][A-Za-z'`.,;:!?()\-]*$/.test(w)).length;
    if (spaces > 4 && words > len / 22) out.push(start + "\t" + s);
  }
  start = -1;
};
for (let i = 0; i < buf.length; i++) {
  if (textB(buf[i])) {
    if (start === -1) start = i;
  } else flush(i);
}
flush(buf.length);
fs.writeFileSync(process.argv[4] || "prose346.txt", out.join("\n"), "utf8");
console.log("prose runs:", out.length, "size:", (fs.statSync(process.argv[4] || "prose346.txt").size / 1048576).toFixed(1) + "MB");
