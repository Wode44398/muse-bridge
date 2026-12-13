// Windows 路径里的反斜杠不被 Markdown 的行内转义吃掉（md.js restorePathEscapes）。
//   · 路径里的 \_ \. \- 一个不少：盘符、带一个空格的目录名、UNC、多层相对路径；列表、表格、加粗、链接文字里一样
//   · 正常的转义、代码里的内容、单层相对路径与改之前逐字相同（对照 = 同一套行内扩展、不挂钩子的 marked）
//   · 流式：逐字前缀扫描，已显示的字不回跳；唯一的例外是 UNC 开头——主机名后面的反斜杠到了才认得出，那一步补上第二个
//   · 工作空间阅读器（obsmd.js）挂的是同一只钩子
// 跑法：node --test web/src/lib/md.path.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { Marked } from 'marked';
import { repairTail } from './mdStream.js';

register('./mdeditor/_nodehooks.mjs', import.meta.url);   // *.css / *.svelte.js / dompurify 换成桩，Node 才加载得了 md.js
globalThis.window ??= globalThis;
const md = await import('./md.js');
const obs = await import('./obsmd.js');
// 表格 / 代码块渲染完要过一趟 DOM（套滚动壳与复制钮），Node 里给个原样进出的桩。
// 放在 md.js 加载之后：它加载时见到 document 会去挂点击监听。
globalThis.document ??= {
  createElement: () => {
    let html = '';
    return { set innerHTML(v) { html = v; }, get innerHTML() { return html; }, content: { querySelectorAll: () => [] } };
  },
};

const R = String.raw;   // 路径照字面写；以反斜杠结尾的那几条模板字面量写不了，用普通字符串
// 对照：与 md.js 同一套行内扩展、不挂钩子——也就是改之前的行内转义行为
const plain = new Marked({ gfm: true, breaks: true }).use({ extensions: [md.cjkStrong, md.looseLink, md.soloTilde] });
const before = (s) => plain.parse(s, { async: false });
const beforeLive = (s) => before(repairTail(s)).replace(/\n<\/code><\/pre>/g, '</code></pre>');   // 改之前的流式末块

// 标签之间的文字，解实体——近似屏幕上看到的字（同 mdStream.test.js）
function visible(h) {
  const out = [];
  for (const seg of h.split(/<[^>]*>/)) {
    if (!/\S/.test(seg)) continue;
    out.push(seg.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
  }
  return out.join('');
}
const shown = (s) => visible(md.renderMarkdown(s));
const live = (s) => visible(md.renderStreamingMarkdown(s));

test('路径里的转义原样显示：盘符、带空格的目录名、UNC、多层相对路径', () => {
  const PATHS = [
    R`D:\Notes\bridge build\memory\_accept-agy.md`,   // 报上来的那一条
    R`D:\Notes\bridge build\memory\_accept.md`,
    R`C:\_x`,                                                // 盘符后面直接是转义
    R`D:\.git`,
    R`C:\Users\me\.claude\x`,
    'C:\\Users\\x\\.claude\\',                               // 以反斜杠结尾
    R`C:\Program Files\_x\-y`,
    R`D:\Notes\bridge build\.claude\launch.json`,     // 带一个空格的目录名，空格后那半截直接接转义
    R`E:\Model Ratings\_tmp\r_1204`,
    R`E:\My Stuff\bridge build\.claude`,                     // 两个带空格的目录名
    R`\\server\share\_a`,                                    // UNC：开头的两个反斜杠也要在
    R`\\192.168.1.10\share\.cfg`,
    R`\\wsl$\Ubuntu\home\.bashrc`,
    R`\\.\pipe\x\_y`,
    R`\\?\C:\x\_y`,
    R`dir\sub\_x.md`,                                        // 多层相对路径（单层的放过，见下）
    R`.\memory\_x.md`,
    R`C:\用户\文档\_草稿.md`,
    R`C:\Users\<name>\.claude`,                              // 占位段
    R`C:\logs\*.log`,                                        // 通配符
  ];
  for (const p of PATHS) assert.equal(shown(p), p);
  // 夹在句子里：前后是中文、标点、别的路径
  for (const s of [
    R`文件在 D:\Notes\bridge build\memory\_accept.md，配置是 C:\Users\me\.claude 和 \\server\share\_a 两处。`,
    R`路径是C:\Users\me\.claude，好`,
    R`看 \\server\share\_a 吧，在\\nas\data\.cfg里`,
    R`路径：C:\_x；另一个：D:\.git`,
    R`D:\Notes\资源\_x 和 D:\Notes\bridge build\bridge前端设计\_demo`,
  ]) assert.equal(shown(s), s);
});

test('路径在列表项、表格单元格、加粗、链接文字、标题、引用里', () => {
  assert.equal(shown(R`- 列表里 E:\a b\c\_d.md 之后`), R`列表里 E:\a b\c\_d.md 之后`);
  assert.equal(shown(R`1. C:\_x`), R`C:\_x`);
  assert.equal(shown(R`- [ ] C:\Users\me\.claude\x`).trim(), R`C:\Users\me\.claude\x`);

  const table = md.renderMarkdown(['| 路径 | 说明 |', '|---|---|', R`| C:\a\b\_c.md | x\|y |`, R`| \\server\share\_a | E:\a b\.c |`].join('\n'));
  assert.ok(table.includes(R`<td>C:\a\b\_c.md</td>`), table);
  assert.ok(table.includes('<td>x|y</td>'), table);                    // 表格里转义的竖线照旧
  assert.ok(table.includes(R`<td>\\server\share\_a</td>`), table);
  assert.ok(table.includes(R`<td>E:\a b\.c</td>`), table);

  assert.equal(
    md.renderMarkdown(R`**E:\a\b\_c.md** 和 [E:\a\b\_c.md](http://x) 旁`),
    R`<p><strong>E:\a\b\_c.md</strong> 和 <a href="http://x">E:\a\b\_c.md</a> 旁</p>` + '\n',
  );
  assert.equal(shown(R`**注意** E:\a\b\_c.md，然后 [链接](http://x) C:\Users\me\.claude`), R`注意 E:\a\b\_c.md，然后 链接 C:\Users\me\.claude`);
  assert.equal(shown(R`## 标题 C:\a\_b`), R`标题 C:\a\_b`);
  assert.equal(shown(R`> 引用 C:\a\_b`), R`引用 C:\a\_b`);
});

test('正常的转义与改之前逐字相同', () => {
  assert.equal(shown(R`\_强调\_`), '_强调_');
  assert.equal(shown(R`\*不是强调\*`), '*不是强调*');
  assert.equal(shown(R`snake\_case`), 'snake_case');
  assert.equal(shown(R`my\_file.py`), 'my_file.py');
  const SAME = [
    R`\_强调\_`, R`\*不是强调\*`, R`snake\_case`, R`my\_file.py`, R`\*`, R`2 \* 3 \* 4`, R`a\_b\_c\_d`, R`\_\_init\_\_`,
    R`**加粗\_里** 和 *斜\*体*`, R`1\. 不是列表`, R`\# 不是标题`, R`\<div\>`, R`[a\_b](http://x/a\_b)`,
    ['| a | b |', '|---|---|', R`| x\|y | snake\_case |`].join('\n'),   // 表格里的 \|
    R`note:\_x\_`, R`注意:\_x\_`,                                        // 词尾的冒号不是盘符
    // 同一句里既有路径又有正常转义：只认紧挨着路径的那些
    R`看 C:\Users\me 里的 snake\_case`,
    R`路径是C:\Users\me，变量叫snake\_case`,
    R`打开 C:\Users\me\file.txt 把 my\_var 改掉`,
    R`open C:\Users\me\file.txt and my\_var`,
    R`(见C:\a\b)和snake\_case`,
    // 成对的转义括号里（多半是没渲染的公式）不动
    R`\(x\)`, R`\(\alpha\_1\)`, R`\(\alpha\) 和 \[\frac{a}{b}\]`, '\\[\n\\frac{a}{b}\\,c\n\\]', R`数组\[0\] 与 f\(x\)`,
    R`设 \(f(x) = \frac{1}{x}\)，则 \[\int_0^1 f(x)\,dx\] 发散。`,
    // 两个反斜杠：路径中间的、盘符后面的、不是 UNC 开头的，照旧只留一个
    R`a\\b`, R`C:\\Users\\me\\_x`, R`C:\Users\\me\_x`, R`C:\\Users\me`, R`\\\\server\\share`, R`\\w\\s`, R`\\n\t`, R`\\d+\\.\\d+`,
    R`用 \\ 表示反斜杠，\\alpha 是希腊字母`, R`\begin{align} a &= b \\ c &= d \end{align}`, R`DOMAIN\\user`,
  ];
  for (const s of SAME) assert.equal(md.renderMarkdown(s), before(s), s);
});

test('行内代码、围栏代码、缩进代码里的内容不动', () => {
  const CODE = ['`C:\\a\\_b` 行内代码', '```\nC:\\a\\_b\n\\\\server\\share\\_a\n```', '    C:\\a\\_b 缩进代码'];
  for (const s of CODE) assert.equal(md.renderMarkdown(s), before(s), s);
  assert.ok(md.renderMarkdown('`C:\\a\\_b`').includes(R`<code>C:\a\_b</code>`));
});

test('有意放过的（宁可漏、不改坏）：与改之前相同', () => {
  assert.equal(shown(R`memory\_x.md`), 'memory_x.md');   // 单层相对路径：和 my\_file.py 字面上分不出来
  const SKIP = [
    R`memory\_x.md`,
    R`\\server`,                          // 只有主机名、没有共享名：和 \\alpha 分不出来
    R`\\a\b`,                             // 单字母主机名：和 \\n\t 分不出来
    R`C:\Program Files (x86)\_x`,         // 圆括号把路径断开了
    R`[文件](C:\a\_b.md)`,                // 链接目标里的转义是另一条路
    'C:\\Users\\me\\\n下一行',             // 行尾的反斜杠 + 换行是「硬换行」，也是另一条规则
  ];
  for (const s of SKIP) assert.equal(md.renderMarkdown(s), before(s), s);
});

const SAMPLE = [
  '## 路径',
  '',
  R`文件在 D:\Notes\bridge build\memory\_accept-agy.md，配置是 C:\Users\me\.claude\x 和 C:\_x。`,
  '',
  R`- 共享：\\server\share\_a`,
  R`- 项目里：D:\Notes\bridge build\.claude\launch.json`,
  R`- **加粗的 E:\a b\c\_d.md** 与 [链接里的 C:\a\_b](docs/x.md) 旁`,
  '',
  '| 路径 | 说明 |',
  '|---|---|',
  R`| C:\a\b\_c.md | 表格里 |`,
  R`| \\nas\data\.cfg | UNC |`,
  '',
  R`> 引用里 D:\x\-y\.z，还有 \\10.0.0.2\pub\_tmp。`,
  '',
  R`最后一段：\\server 没有后续（不是 UNC），**\\nas\vol\_1** 在加粗里，以及 ` + '`' + R`C:\a\_b` + '` 行内代码。',
].join('\n');

// 逐字喂进去：每一步的可见文字都应是下一步的前缀（吐字引擎按可见字序号显形，前缀稳定 = 不回跳）。
// 唯一允许的例外是 UNC 开头：主机名后面的反斜杠和下一个字到了才认得出是 UNC，那一步在开头补上第二个反斜杠、
// 后面的字挪一格（有意接受，理由见 md.js）。这种步记进 unc，其余不是前缀增长的步记进 bad。
function sweep(text, render) {
  const bad = [], unc = [];
  let prev = '';
  for (let i = 1; i <= text.length; i++) {
    const v = visible(render(text.slice(0, i)));
    if (!v.startsWith(prev)) {
      let k = 0;
      while (k < prev.length && prev[k] === v[k]) k++;
      const fill = v[k] === '\\' && v[k - 1] === '\\' && (v.slice(0, k) + v.slice(k + 1)).startsWith(prev);   // 只是在已有的反斜杠后面又补了一个
      (fill ? unc : bad).push({ i, at: text.slice(Math.max(0, i - 12), i), prev: prev.slice(-14), now: v.slice(-14) });
    }
    prev = v;
  }
  return { bad, unc, last: prev };
}
const uncHead = (text, u) => /\\\\[^\\\s]+\\[^\\]$/.exec(text.slice(0, u.i))?.[0];   // 这一步原文刚打到的「\\主机名\字」

test('流式：逐字前缀扫描，已显示的字不回跳；只有认出 UNC 开头的那一步补一个反斜杠', () => {
  const now = sweep(SAMPLE, md.renderStreamingMarkdown);
  assert.deepEqual(now.bad, [], '不应有回跳：' + JSON.stringify(now.bad.slice(0, 5)));
  // 样张里经过写头的 UNC 开头有三处（列表、引用、加粗），各补一次；表格那一处整行到齐才显示，不经过写头
  assert.deepEqual(now.unc.map((u) => uncHead(SAMPLE, u)), [R`\\server\s`, R`\\10.0.0.2\p`, R`\\nas\v`]);
  const done = shown(SAMPLE);
  assert.equal(now.last, done);   // 流式走到头 = 定稿
  for (const p of [
    R`D:\Notes\bridge build\memory\_accept-agy.md`, R`C:\Users\me\.claude\x`, R`C:\_x`, R`\\server\share\_a`,
    R`D:\Notes\bridge build\.claude\launch.json`, R`E:\a b\c\_d.md`, R`C:\a\b\_c.md`, R`\\nas\data\.cfg`,
    R`D:\x\-y\.z`, R`\\10.0.0.2\pub\_tmp`, R`\\nas\vol\_1`,
  ]) assert.ok(done.includes(p), p);   // 定稿里每条路径的反斜杠都在——所以前面每一步显示的都是它的前缀
  assert.ok(!visible(beforeLive(SAMPLE)).includes(R`memory\_accept-agy.md`));   // 对照：不挂钩子，走到头也缺反斜杠
});

test('流式：UNC 开头在主机名后面的反斜杠到了之后补成两个，此前此后别的字不变', () => {
  assert.equal(live(R`看 \\`), '看 \\');                        // 只打了两个反斜杠：显示一个
  assert.equal(live(R`看 \\ser`), R`看 \ser`);                  // 主机名在打，还认不出：和别的「\\词」一样显示一个，不扣字
  assert.equal(live('看 \\\\server\\'), R`看 \server`);         // 后面的反斜杠刚到：写头上的单个反斜杠照例由 mdStream 扣着
  assert.equal(live(R`看 \\server\s`), R`看 \\server\s`);       // 下一个字到了，认出是 UNC：开头补成两个
  assert.equal(live(R`用 \\alpha 表示`), R`用 \alpha 表示`);    // 不是 UNC 的一直是一个
  assert.equal(live(R`换行符写成 \\n`), R`换行符写成 \n`);       // 正文以「\\词」结尾：词照常显示，不会缺到消息结束
  // 逐字扫一句：只有认出 UNC 的那一步不是前缀增长，而且只是在开头多了一个反斜杠；此前此后别的字都不变
  const text = R`共享在 \\server\share\_a 这里，旁边是 C:\Users\me\.claude。`;
  const r = sweep(text, md.renderStreamingMarkdown);
  assert.deepEqual(r.bad, []);
  assert.deepEqual(r.unc.map((u) => uncHead(text, u)), [R`\\server\s`]);
  assert.equal(r.last, text);
});

test('流式：只有正常转义的文字，每一步都与改之前逐字相同', () => {
  const PLAIN = [
    '## 对照',
    '',
    R`这里有 \_强调\_、snake\_case、my\_file.py、2 \* 3，还有 \(x\) 与 \[y\]。`,
    '',
    R`- 列表 a\_b\_c`,
    '',
    '| a | b |',
    '|---|---|',
    R`| x\|y | snake\_case |`,
    '',
    R`单层相对路径 memory\_x.md 不动；**加粗\_里** 也不动。`,
  ].join('\n');
  for (let i = 1; i <= PLAIN.length; i++) {
    const p = PLAIN.slice(0, i);
    assert.equal(md.renderStreamingMarkdown(p), beforeLive(p), JSON.stringify(p.slice(-16)));
  }
});

test('工作空间阅读器（obsmd.js）挂同一只钩子：路径还原，笔记语法与正常转义照旧', () => {
  assert.equal(visible(obs.renderObsMarkdown(R`文件在 E:\a b\c\_d.md，见 [[笔记]] 与 ==高亮==`)), R`文件在 E:\a b\c\_d.md，见 笔记 与 高亮`);
  assert.equal(visible(obs.renderObsMarkdown(R`\_强调\_ 和 memory\_x.md`)), '_强调_ 和 memory_x.md');
  assert.equal(obs.renderObsInline(R`C:\a\b\_c.md 与 snake\_case`), R`C:\a\b\_c.md 与 snake_case`);   // 表格单元格渲染态走的那条
});
