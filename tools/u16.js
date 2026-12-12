const fs = require("fs");
const buf = fs.readFileSync("v346/package/claude.exe");
const MINCH = Number(process.argv[2] || 60);
const out = [];
let i = 0;
const printable16 = (c) => c === 9 || c === 10 || (c >= 32 && c <= 126) || (c >= 0x2018 && c <= 0x201d) || c === 0x2026 || c === 0x2264 || c === 0x2265 || (c >= 0xc0 && c <= 0x24f);
while (i < buf.length - 3) {
  // 检测一个 UTF-16LE 字符串起点：低字节可打印 & 高字节为 0
  if (buf[i] !== 0 && buf[i + 1] === 0 && buf[i + 2] !== 0 && buf[i + 3] === 0) {
    let j = i, chars = [];
    while (j + 1 < buf.length) {
      const c = buf[j] | (buf[j + 1] << 8);
      if (!printable16(c)) break;
      chars.push(c);
      j += 2;
    }
    if (chars.length >= MINCH) {
      const s = Buffer.from(new Uint16Array(chars).buffer).toString("utf16le");
      out.push(i + "\t" + s.replace(/[\r\n\t]+/g, " "));
    }
    i = j > i ? j : i + 2;
  } else i++;
}
fs.writeFileSync("u16.txt", out.join("\n"), "utf8");
console.log("utf16 strings:", out.length, "size:", (fs.statSync("u16.txt").size / 1048576).toFixed(1) + "MB");
