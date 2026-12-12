const fs=require("fs");const prettier=require("./tools/standalone.js");
const P=[require("./tools/babel.js"),require("./tools/estree.js")];
(async()=>{const [,,inp,outp]=process.argv;const src=fs.readFileSync(inp,"utf8");const t=Date.now();const out=await prettier.format(src,{parser:"babel",plugins:P,printWidth:120});fs.writeFileSync(outp,out);console.log("done",out.length,"chars",((Date.now()-t)/1000).toFixed(1)+"s")})();
