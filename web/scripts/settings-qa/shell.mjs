#!/usr/bin/env node
// 外壳演练：像用户一样把设置外壳走一遍——推入、返回、手势、搜索、直达、新旧两套来回切、身份、断线、写操作的五种结果、重启。
// 逐页逐行的核对在 run.mjs；改了 settings/ 根下、shell/、adapters/index.js，或搬完一批，跑这个。
//   node web/scripts/settings-qa/shell.mjs [--only 前缀,前缀] [--list] [--no-shots] [--theme dark] [--lang en] [--keep]
import { parseArgs } from '../preview-qa/lib/paths.mjs';
import { PROFILES, browse, instance, outDir, tally } from './lib/session.mjs';
import { CASES } from './lib/cases.mjs';

const a = parseArgs(process.argv.slice(2));
const only = typeof a.only === 'string' ? a.only.split(',') : null;
const picked = CASES.filter((c) => !only || only.some((p) => c.id.startsWith(p)));
if (a.list) { for (const c of CASES) console.log(`${c.id.padEnd(20)} ${c.on.padEnd(8)} ${c.as ? c.as.padEnd(8) : ''} ${c.title}`); process.exit(0); }
if (!picked.length) { console.error('没有对得上的，--list 看全部'); process.exit(2); }

const R = tally(), out = typeof a.out === 'string' ? a.out : outDir('settings-shell');
const insts = {};
try {
  // 同一档、同一种实例的接着用一个浏览器，每条之前清掉本机存的东西重新打开
  for (const key of [...new Set(picked.map((c) => `${c.on}|${c.as ? 'auth' : ''}`))]) {
    const [on, auth] = key.split('|');
    const I = (insts[auth] ||= instance({ auth: !!auth, ttl: 90 }));
    R.head(`${PROFILES[on].title}${auth ? ' · 带登录的实例' : ''}`);
    const T = await browse(on, { base: I.url, theme: a.theme, lang: a.lang, shots: a['no-shots'] ? '' : out });
    try {
      for (const c of picked.filter((x) => x.on === on && !!x.as === !!auth)) {
        console.log(`— ${c.id} ${c.title}`); R.lines.push(`— ${c.id} ${c.title}`);
        const n = T.logs.length;
        T.wire.rules.length = T.wire.log.length = 0;   // 上一条发过的不算到这一条头上
        try {
          await T.offline(false);
          await T.resize(PROFILES[on].w, PROFILES[on].h);
          await T.load('');
          if (c.as) await T.login(c.as, I.accounts);
          await T.ev(`(() => { const t = localStorage.getItem('bridge-theme'); localStorage.clear(); sessionStorage.clear(); localStorage.setItem('bridge-theme', t); })()`);
          await c.run(T, (name, pass, note) => R.ok(name, pass, note), { I });
        } catch (e) { R.ok(`${c.id} 走到底`, false, String(e.message || e).split('\n')[0]); await T.shot(`${c.id}-error`).catch(() => {}); }
        // 断线、断网那几条里，别的分页预取不到自己的代码不算设置的错
        const errs = T.logs.slice(n).filter((l) => !(/dynamically imported module/.test(l.text) && !/\/settings\//.test(l.text))).filter((l) => l.level === 'exception' || /\[设置清单\]|effect_update_depth/.test(l.text)).map((l) => l.text.split('\n')[0].slice(0, 200));
        if (errs.length) R.ok(`${c.id}：控制台没有报错`, false, [...new Set(errs)]);
      }
    } finally { await T.close(); }
  }
} finally { if (!a.keep) for (const I of Object.values(insts)) if (I.started) I.stop(); }
console.log(`\n${R.bad ? `失败 ${R.bad} 项` : '全过'}，共 ${R.all} 项。${a['no-shots'] ? '' : `截图：${out}`}`);
process.exitCode = R.bad ? 1 : 0;
