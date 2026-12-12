const fs=require('fs');
const s=fs.readFileSync(process.argv[2]||'v21112/package/cli.js','utf8');
const pat=process.argv[3]; const win=+(process.argv[4]||300); const max=+(process.argv[5]||6);
const re=new RegExp(pat,'g'); let m,n=0;
while((m=re.exec(s))&&n<max){ n++;
  console.log('\n===== ['+n+'] @'+m.index+' =====');
  console.log(s.slice(Math.max(0,m.index-win), m.index+win).replace(/\n/g,'\\n'));
}
console.log('\nmatches shown:',n);
