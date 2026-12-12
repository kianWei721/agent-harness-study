const fs = require("fs");
const src = fs.readFileSync("cli.pretty.js", "utf8");
const syms = process.argv.slice(2);
for (const s of syms) {
  const esc = s.replace(/\$/g, "\\$");
  const res = [];
  const re = new RegExp("(?:^|[\\s,;({])" + esc + "\\s*=\\s*\"([^\"\\\\]{1,60})\"", "g");
  let m;
  while ((m = re.exec(src)) && res.length < 3) res.push(m[1]);
  const re2 = new RegExp("(?:^|[\\s,;({])" + esc + "\\s*=\\s*\"([^\"\\\\]{1,60})\"");
  console.log(s.padEnd(28), res.length ? JSON.stringify(res) : "(no literal)");
}
