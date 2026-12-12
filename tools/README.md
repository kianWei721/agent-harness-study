# 分析脚本

都是原创小工具，用于分析**你自己拥有的**包或二进制。多数脚本把输入路径写在源码顶部，按需改。

| 脚本 | 用途 |
|---|---|
| `mock_api.js` | 本地假 Anthropic API（:8899），抓 CLI 真实请求体 |
| `beautify.js` | prettier standalone 美化超大单文件 JS |
| `scan.js` | 扫二进制里的标记字符串与最长可打印段 |
| `extract.js` | 提取字符串池（ASCII） |
| `u16.js` | 提取 UTF-16LE 字符串（prompt 正文常在这里） |
| `prose.js` | 提取英文散文段（过滤二进制噪音） |
| `envdiff.js` / `tengudiff2.js` | 两版环境变量 / 遥测事件名集合 diff |
| `tools_table.js` + `resolve.js` | 静态抽取工具元属性表并还原工具名 |
| `probe.js` / `find.js` / `ctx.js` | 按正则定位上下文片段 |

`beautify.js` 需要 `prettier@3` 的 standalone 与 babel/estree 插件放在 `tools/` 同级：

```bash
curl -o standalone.js https://unpkg.com/prettier@3.6.2/standalone.js
curl -o babel.js      https://unpkg.com/prettier@3.6.2/plugins/babel.js
curl -o estree.js     https://unpkg.com/prettier@3.6.2/plugins/estree.js
```
