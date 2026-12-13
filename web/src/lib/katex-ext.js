// KaTeX 懒加载分包的入口。存在的理由之一：让 katex 的 JS 与 CSS 进同一个 chunk。
//
// 别把 CSS 写成 md.js 里另起一条的 import('katex/dist/katex.min.css')——那样 Vite 虽然
// 也会吐出 katex-*.css，却【不会】把它登记进 __vitePreload 的依赖表（实测：xterm /
// mdeditor 的 CSS 都在表里，唯独这样写出来的 katex CSS 不在）。结果是分包加载后样式
// 从没被注入，公式渲染出来是一团重叠错位的字符——比不渲染更难看，而且只有生产构建
// 才会犯（dev 下 CSS 走的是另一条注入路径，测不出来）。
//
// 把 CSS 作为【被动态 import 的模块内部的静态 import】，Rollup 就会把它算作这个 chunk
// 的 CSS 依赖，随 chunk 一起注入。
//
// 理由之二（2026-12-08）：marked-katex-extension 的标准模式要求开头 $ 前面【必须是空格
// 或行首】、闭合 $ 后面只能是空白或少数标点。中文里公式两边常直接贴着汉字或全角标点
// （「（$G_0/G_1$ 期）」「函数$f(x)$的」），于是整段原样吐成源码。这里自带行内规则：
//   · 开头 $ 前面不能是 ASCII 字母数字、$ 或反斜杠（汉字、全角标点、空格、行首都行）；
//   · $ 内侧不能贴空白：`$5 到 $10` 里「5 到 」以空格结尾，天然排除；
//   · 闭合 $ 后面不能紧跟数字、ASCII 字母或 $（`价格$5，折后$3` 照样排除）。
// 块级规则沿用扩展原样。全部只用 lookahead，不用 lookbehind（iOS Safari <16.4 会白屏）。
import katex from 'katex';
import 'katex/dist/katex.min.css';

const INLINE_RE = /^(\${1,2})(?![\s$])((?:\\.|[^\\\n])*?(?:\\.|[^\\\n\s$]))\1(?![$0-9A-Za-z])/;
const BLOCK_RE = /^(\${1,2})\n((?:\\[^]|[^\\])+?)\n\1(?:\n|$)/;
const BAD_PREV = /[0-9A-Za-z$\\]/;

export default function katexExt(options = {}) {
  const render = (token, block) =>
    katex.renderToString(token.text, { ...options, displayMode: token.displayMode }) + (block ? '\n' : '');
  return {
    extensions: [
      {
        name: 'inlineKatex',
        level: 'inline',
        start(src) {
          let from = 0;
          for (;;) {
            const i = src.indexOf('$', from);
            if (i < 0) return;
            if ((i === 0 || !BAD_PREV.test(src[i - 1])) && INLINE_RE.test(src.slice(i))) return i;
            from = i + 1;
            while (src[from] === '$') from++;
          }
        },
        tokenizer(src) {
          const m = INLINE_RE.exec(src);
          if (m) return { type: 'inlineKatex', raw: m[0], text: m[2].trim(), displayMode: m[1].length === 2 };
        },
        renderer: (token) => render(token, false),
      },
      {
        name: 'blockKatex',
        level: 'block',
        tokenizer(src) {
          const m = BLOCK_RE.exec(src);
          if (m) return { type: 'blockKatex', raw: m[0], text: m[2].trim(), displayMode: m[1].length === 2 };
        },
        renderer: (token) => render(token, true),
      },
    ],
  };
}
