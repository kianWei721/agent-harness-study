const fs = require("fs");
const lines = fs.readFileSync("cli.pretty.js", "utf8").split("\n");
const out = [];
for (let i = 0; i < lines.length; i++) {
  if (!/\bIq\(\{/.test(lines[i])) continue;
  let depth = 0, txt = "", j = i;
  for (; j < lines.length && j < i + 500; j++) {
    const L = lines[j];
    txt += L + "\n";
    for (const c of L) {
      if (c === "{" || c === "(") depth++;
      else if (c === "}" || c === ")") depth--;
    }
    if (depth <= 0 && j > i) break;
  }
  const nm = txt.match(/\bname:\s*"([A-Za-z0-9_]+)"/) || txt.match(/\bname:\s*([A-Za-z0-9_$]+),/);
  const name = nm ? nm[1] : "?";
  let readOnly = "-";
  if (/isReadOnly\(\)\s*\{\s*return !0/.test(txt)) readOnly = "yes";
  else if (/isReadOnly\(\)\s*\{\s*return !1/.test(txt)) readOnly = "no";
  let conc = "-";
  if (/isConcurrencySafe\(\)\s*\{\s*return !0/.test(txt)) conc = "yes";
  else if (/isConcurrencySafe\(\)\s*\{\s*return !1/.test(txt)) conc = "no";
  const defer = /shouldDefer:\s*!0/.test(txt) ? "y" : "";
  const mrs = (txt.match(/maxResultSizeChars:\s*([0-9e.]+)/) || [])[1] || "";
  const mcp = /isMcp:\s*!0/.test(txt) ? "y" : "";
  out.push([i + 1, name, readOnly, conc, defer, mrs, mcp].join("\t"));
}
console.log("line\tname\treadOnly\tconcSafe\tdefer\tmaxChars\tmcp");
console.log(out.join("\n"));
console.log("\ntotal Iq() tool definitions:", out.length);
