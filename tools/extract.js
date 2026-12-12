const fs = require("fs");
const inp = process.argv[2], outp = process.argv[3];
const MIN = Number(process.argv[4] || 16);
const buf = fs.readFileSync(inp);
const out = [];
let start = -1;
const isText = (b) => b === 9 || b === 10 || (b >= 32 && b <= 126) || b >= 0x80; // 宽松：UTF-8 按可打印处理
for (let i = 0; i <= buf.length; i++) {
  const b = i < buf.length ? buf[i] : 0;
  if (isText(b)) {
    if (start === -1) start = i;
  } else {
    if (start !== -1 && i - start >= MIN) {
      let s = buf.toString("utf8", start, i).replace(/[\r\n\t]+/g, " ").trim();
      if (s && s.length >= MIN) out.push(start + "\t" + s);
    }
    start = -1;
  }
}
fs.writeFileSync(outp, out.join("\n"), "utf8");
console.log(outp, "strings:", out.length, "size:", (fs.statSync(outp).size / 1048576).toFixed(1) + "MB");
