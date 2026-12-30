#!/usr/bin/env node
// 设置页拨测：照清单一行行核对、真改一遍、看发出去的请求。用法与每种结果的意思见同目录 README.md。
//   node web/scripts/settings-qa/run.mjs --pages device/notify,device/general [--profiles phone,android,web,client,wide] [--as member|trusted|guest|admin]
//        [--theme dark] [--lang en] [--look]（只对照、不改）[--no-shots] [--out 目录] [--keep]（跑完留着实例）[--why]（写出没出的行差哪一条条件）
//        不写 --pages 就是全部搬完的页
//   node web/scripts/settings-qa/run.mjs --selftest   改了这个脚本以后跑：样例页里一页全对、一页故意接错，看它分不分得出来
//   node web/scripts/settings-qa/run.mjs record --paths api/a,api/b --pages <页,…> --to <名字> [--url http://127.0.0.1:端口]
//        录只读接口的字段名与类型，写成 fixtures/<名字>.json 的草稿：内容一律不留，自己填中性的假数据
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../preview-qa/lib/paths.mjs';
import { PAGES } from '../../src/settings/manifest/index.js';
import { regRef } from '../../src/settings/core/target.js';
import { PROFILES, SEL, browse, instance, outDir, sleep, tally } from './lib/session.mjs';
import { changedKeys, draftOf, fixtures, shapeOf, wrongBody } from './lib/fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures');
const a = parseArgs(process.argv.slice(2));
const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);
const die = (s) => { console.error(s); process.exit(2); };

async function record() {
  // 不写开头的斜杠：Git Bash 会把 /api/… 当成本机路径换掉
  const paths = list(a.paths).map((p) => '/' + p.replace(/^\//, '')), pages = list(a.pages);
  if (!paths.length || !pages.length || typeof a.to !== 'string') die('record 要写 --paths、--pages 和 --to');
  // 读它会把没在运行的 dimensio 拉起来，还可能把正式的那个赶下线
  if (paths.some((p) => !p.startsWith('/api/') || p.startsWith('/api/harness'))) die('只录 /api/ 下的只读接口，/api/harness/* 除外');
  const file = path.join(FIX, `${a.to}.json`);
  const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { pages, replies: {}, writes: {} };
  const base = String(a.url || instance().url).replace(/\/$/, '');
  for (const p of paths) {
    const r = await fetch(base + p, { headers: process.env.SETTINGS_QA_TOKEN ? { Authorization: 'Bearer ' + process.env.SETTINGS_QA_TOKEN } : {} });
    if (!r.ok) { console.log(` ✗ ${p} 回 ${r.status}，没录`); continue; }
    const shape = shapeOf(await r.json());
    old.replies['GET ' + p] = { shape, body: old.replies['GET ' + p]?.body ?? draftOf(shape) };
    console.log(` ✓ ${p}`);
  }
  writeFileSync(file, JSON.stringify(old, null, 1) + '\n');
  console.log(`${file}\n里面只有字段名和类型。自己看一遍有没有漏网的名字，再把 body 填成像样的假数据`);
}

async function main() {
  const moved = PAGES.filter((p) => !p.legacy && !p.go);
  const self = !!a.selftest;
  const pages = self ? ['dev/qa'] : a.pages ? list(a.pages) : moved.filter((p) => !p.arg).map((p) => p.id);
  if (!self) for (const p of pages) { const id = p.split(/[:#@]/)[0]; if (!moved.some((x) => x.id === id)) die(`「${id}」${PAGES.some((x) => x.id === id) ? '还没搬' : '清单里没有'}`); }
  const profiles = a.profiles ? list(a.profiles) : self ? ['phone', 'web'] : ['phone', 'android', 'web', 'client'];
  for (const p of profiles) if (!PROFILES[p]) die(`没有「${p}」这一档，可选 ${Object.keys(PROFILES).join('、')}`);
  const role = typeof a.as === 'string' ? a.as : '';

  const mineFx = fixtures().filter((f) => f.pages.some((p) => pages.some((x) => x.split(/[:#@]/)[0] === p)));
  const writes = Object.assign({}, self ? SELF_WRITES : {}, ...mineFx.map((f) => f.writes || {})), linked = Object.assign({}, ...mineFx.map((f) => f.linked || {}));

  const I = instance({ auth: !!role });
  const out = typeof a.out === 'string' ? path.resolve(a.out) : outDir('settings-runs');
  const R = tally(), seen = new Set(), skipped = new Map(), byHand = new Map(), report = [], S = { R, seen, skipped, byHand, writes, linked, report, role, met: new Set() };
  try {
    for (const id of profiles) {
      R.head(`${PROFILES[id].title}${role ? ' · ' + role : ''}`);
      const T = await browse(id, { base: I.url, theme: a.theme, lang: a.lang, shots: a['no-shots'] ? '' : out });
      try {
        for (const f of mineFx) for (const [at, r] of Object.entries(f.replies || {})) T.wire.on(at, { status: r.status, body: r.body });
        // 样例页整页重载就没了，每次都重新放进来
        if (self) { const again = T.reload; T.reload = async () => { await again(); await T.ev('__settingsQa.sampler()'); }; }
        await T.load('settings=new');
        if (self) await T.ev('__settingsQa.sampler()');
        if (role) { await T.login(role, I.accounts); await T.reload(); }
        for (const p of pages) {
          const store = Object.assign({}, ...mineFx.filter((f) => f.pages.includes(p.split(/[:#@]/)[0])).map((f) => f.store || {}));
          const back = Object.keys(store).length ? await seed(T, store) : null;
          await onePage(T, p, S);
          if (back) await seed(T, back);
        }
        if (self) {
          const B = tally({ quiet: true });
          await onePage(T, 'dev/qa-bad', { ...S, R: B });
          const bad = B.lines.filter((l) => l.startsWith(' ✗'));
          for (const [what, re] of SELF_CAUGHT) R.ok(`抓得到：${what}`, bad.some((l) => re.test(l)), bad);
          R.ok('接错的那一页只报该报的', bad.every((l) => SELF_CAUGHT.some(([, re]) => re.test(l))), bad.filter((l) => !SELF_CAUGHT.some(([, re]) => re.test(l))));
        }
      } catch (e) { R.ok(`${id} 跑到底`, false, String(e.message || e)); await T.shot('error').catch(() => {}); }
      finally { await T.close(); }
    }
  } finally { if (I.started && !a.keep) I.stop(); }

  R.head('汇总');
  const lost = role ? [] : pages.filter((p) => !S.met.has(p));
  // 点名要测的页看不见就是没测到；没点名、测全部时，条件本来就不满足的（只在托管实例、只在客户端里有的）列出来，不算失败。
  // 条件满足却没画的不会走到这里：那一页是看得见的，对照那一步已经逐行报了
  if (lost.length && a.pages) R.ok('每一页至少在一档里看得见', false, lost);
  else if (lost.length) R.note(`跳过，这几档里条件都不满足：${lost.join('、')}。要测就用 --pages 点名，并选条件满足的一档`);
  if (skipped.size) R.note(`清单里写了 skip、要人看的：${[...skipped].map(([id, label]) => `${label}（${id}）`).join('、')}`);
  if (byHand.size) R.note(`只核对了画没画、没有去点的（动作、小动作、整表保存的行）：${[...byHand].map(([id, label]) => `${label}（${id}）`).join('、')}`);
  const never = (self ? [] : pages).flatMap((p) => rowsOf(p)).filter((id) => !seen.has(id));
  if (never.length) R.note(`哪一档都没画出来的：${never.join('、')}。条件本来就不满足的不算错；拿不准加 --why 看差哪一条`);
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'report.json'), JSON.stringify({ pages, profiles, role, lines: R.lines, writes: report }, null, 1));
  console.log(`\n${R.bad ? `失败 ${R.bad} 项` : '全过'}，共 ${R.all} 项。写入记录与截图：${out}`);
  process.exitCode = R.bad ? 1 : 0;
}

/** 改本机存储再整页重载，回原来的值 @param {Record<string, unknown>} store */
async function seed(T, store) {
  const was = await T.ev(`(() => { const s = ${JSON.stringify(store)}, was = {}; for (const [k, v] of Object.entries(s)) { was[k] = localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } return was; })()`);
  await T.reload();
  return was;
}

function rowsOf(address) {
  const page = PAGES.find((p) => p.id === address.split(/[:#@]/)[0]);
  return [...page.sections.flatMap((s) => s.rows), ...(page.dock || [])].map((r) => (r.type === 'reg' ? regRef(r) : r.id));
}

const TOP = '.ss .pg.top';
const at = (id) => `${TOP} [data-row="${id}"]`;
const eq = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
const short = (e) => String(e?.message || e).split('\n')[0];

/** 一页里能拨的都摊平成一行一条：带着在哪个标签里；列表里有开关的每一项也算一条，id 写「行:项」 */
function flat(v) {
  const rows = [...v.sections.flatMap((s) => s.rows.map((r) => ({ ...r, tab: s.tab }))), ...v.dock];
  return rows.flatMap((r) => {
    const own = { ...r, at: v.at };
    if (r.type !== 'list') return [own];
    return [own, ...(r.items || []).filter((i) => i.ref).map((i) => ({ id: i.id, type: 'toggle', label: `${r.label} › ${i.title}`, ref: i.ref, at: i.at, item: i.at.item, row: r.id, tab: r.tab, value: i.value, invert: false, local: i.local, writes: true, qa: r.qa, save: r.save, confirm: r.confirm }))];
  });
}
const cellNow = (T, r) => T.plan('cell', r.ref, r.at || undefined);

async function onePage(T, address, S) {
  const { R } = S;
  const n0 = T.logs.length;
  const base = address.replace(/[#@].*$/, '');
  const settle = () => T.until(`__settingsQa.plan().then((m) => { const v = m.expect(${JSON.stringify(address)}); return v.state !== null && !v.waiting && !v.sections.some((s) => s.rows.some((r) => r.blank === 'loading')) || v.failed; })`, `${address} 的条件都定下来、值都读到`, 12_000).catch(() => {});   // 等不到的由下面的对照逐条说
  const unfold = async () => { await T.ev(`document.querySelectorAll('${TOP} ${SEL.folded}').forEach((b) => b.click())`); await sleep(80); };
  const page = async () => { await T.open(address); await settle(); await unfold(); };
  let tabs = [];
  /** 去这一行所在的标签：别的标签里的行没有画出来 */
  const goTab = async (tab) => {
    if (!tab || tabs.length < 2) return;
    const on = await T.ev(`[...document.querySelectorAll('${TOP} [role="tab"]')].findIndex((b) => b.getAttribute('aria-selected') === 'true')`);
    if (tabs[on] === tab) return;
    await T.open(`${base}#${tab}`); await unfold();
  };
  await page();
  // 还没动手就在发的（在线状态、事件流）是应用自己的，不算在哪一行头上
  T.noise ||= new Set(T.wire.since(0).map((q) => q.method + q.path));
  const expect = () => T.plan('expect', address);
  let v = await expect();
  // 只有某一端才有的页（快捷键要桌面客户端）：哪一档都看不见的，汇总里说
  if (v.state === false && !S.role) { R.note(`${address}：这一档没有这一页`); return; }
  S.met.add(address);
  if (v.state !== true) { R.ok(`${address}：看得见`, false, v.state === false ? '这个身份看不见这一页' : v.failed ? '读取失败' : '条件一直没定'); return; }
  tabs = v.tabs;

  // 主项关着时依附的行不出，先把开关都打开，看全了再对照；最后改回去
  const opened = [];
  if (!a.look) {
    for (let i = 0; i < 6; i++) {
      const hidden = v.hidden.flatMap((h) => h.why).join();
      const r = flat(v).find((x) => x.type === 'toggle' && !x.item && x.qa !== 'skip' && mine(x) && !x.value !== x.invert && hidden.includes(`"${x.ref}"`) && !opened.some((o) => o.id === x.id));
      if (!r) break;
      try { await goTab(r.tab); await change(T, address, r, !r.value); opened.push(r); }
      catch (e) { R.ok(`${r.label}（${r.id}）：打得开`, false, short(e)); await T.reload(); await page(); break; }
      v = await expect();
    }
  }

  await compare(T, address, v, S);
  await T.shot(address.replace(/[/:#@]/g, '-'));
  if (a.why) for (const h of v.hidden) R.note(`没出：${h.id}  ${h.why.join('；')}`);
  if (!a.look) {
    for (const s of v.sections) for (const x of s.acts) S.byHand.set(x.id, x.label);
    for (const r of flat(v)) {
      if (r.qa === 'skip') { if (!r.item) S.skipped.set(r.id, r.label); continue; }
      for (const x of r.acts || []) S.byHand.set(`${r.id} › ${x}`, x);
      for (const i of r.type === 'list' ? r.items || [] : []) for (const x of i.acts) S.byHand.set(`${i.id} › ${x}`, x);
      if (r.type === 'action' || (r.writes && r.save === 'form')) S.byHand.set(r.id, r.label);
      if (!r.writes || r.save === 'form' || r.lock || r.blank) continue;
      // 一行出了岔子只算它的：记一次失败，整页重来，接着测下一行
      try { await goTab(r.tab); await dial(T, address, r, { page, goTab, expect }, S); }
      catch (e) { R.ok(`${r.label}（${r.id}）：拨得动`, false, short(e)); await T.shot('stuck').catch(() => {}); await T.reload(); await page(); }
    }
    for (const r of opened.reverse()) {
      try { await goTab(r.tab); await change(T, address, r, r.value); } catch (e) { R.ok(`${r.label}（${r.id}）：改回去`, false, short(e)); await T.reload(); await page(); }
    }
  }
  const errs = T.logs.slice(n0).filter((l) => l.level === 'exception' || (l.level === 'error' && /\[设置清单\]|Error/.test(l.text)));
  R.ok(`${address}：控制台没有报错`, !errs.length, [...new Set(errs.map((l) => l.text.split('\n')[0].slice(0, 200)))]);
}

/** 对照：该出的都画了，画了的都该出，次序也一样；没读到值的单独说，不算漏画 */
async function compare(T, address, v, { R, seen }) {
  const tabs = v.tabs.length ? v.tabs : [''];
  for (const tab of tabs) {
    if (tab && tabs.length > 1) { await T.open(address.replace(/[#@].*$/, '') + '#' + tab); await T.ev(`document.querySelectorAll('${TOP} ${SEL.folded}').forEach((b) => b.click())`); await sleep(80); }
    const want = [...v.sections.filter((s) => !s.tab || s.tab === tab).flatMap((s) => s.rows), ...v.dock];
    const blank = want.filter((r) => r.blank);
    if (blank.length) R.ok(`${address}：值都读到了`, false, blank.map((r) => `${r.label}（${r.id}）${r.blank === 'failed' ? '读取失败' : '一直在加载'}`));
    const drawn = await T.ev(`[...document.querySelectorAll('${TOP} [data-row]')].filter((e) => !e.parentElement.closest('[data-row]')).map((e) => e.dataset.row)`);
    const ids = want.filter((r) => !v.dock.includes(r) && !r.blank).map((r) => r.id);
    R.ok(`${address}${tab && tabs.length > 1 ? '#' + tab : ''}：${ids.length} 行和清单一致`, eq(ids, drawn), { 没画: ids.filter((x) => !drawn.includes(x)), 多画: drawn.filter((x) => !ids.includes(x)), ...(ids.length === drawn.length ? { 次序: drawn } : {}) });
    for (const r of want.filter((x) => x.type === 'list')) {
      const have = await T.ev(`[...document.querySelectorAll('${at(r.id)} [data-row]')].map((e) => e.dataset.row)`), items = (r.items || []).map((i) => i.id);
      R.ok(`${r.label}（${r.id}）：${items.length} 项都画了`, eq(items, have.filter((x) => x.startsWith(r.id + ':'))), have);
    }
    const inner = want.flatMap((r) => r.find || []);
    // 面板自己取数据，条目比外壳晚出来：等一会儿再下结论
    let miss = inner;
    for (let i = 0; miss.length && i < 25; i++) { if (i) await sleep(200); const left = []; for (const f of miss) if (!(await T.count(at(f)))) left.push(f); miss = left; }
    if (inner.length) R.ok(`${address}：面板里登记的条目都在`, !miss.length, miss);
    for (const r of want) seen.add(r.id);
    const o = await T.ev('__q.overflow()');
    R.ok(`${address}：不溢出、标签不被裁`, !o.length, o);
  }
}

/** 真写得了的：只存本机的，和清单里写了 qa: 'write' 的。其余的拦下请求只看内容 */
const mine = (r) => r.local || r.qa === 'write';

/** 手指拖滑块落不准：先横着拖开的那几像素不算数。差一成以内都算拖到了 */
const slack = (T, r) => Math.max((r.step || 1) * 2, T.P.touch ? (r.max - r.min) * .1 : 0);
const near = (T, r, x, y) => eq(x, y) || (r.slider && x != null && y != null && Math.abs(x - y) <= slack(T, r));

function pickNext(r) {
  if (r.type === 'toggle') return !r.value;
  if (r.type === 'choice') return (r.options || []).find((o) => !o.off && !eq(o.value, r.value))?.value;
  // 滑块至少挪两成：档位很细时四档只有几个像素，手指还没拖开就松手了
  if (r.slider) { const s = r.step || 1, v = Math.ceil(r.min / s - 1e-9) * s, now = Math.max(v, r.value ?? v), d = Math.max(4, Math.round((r.max - v) * .2 / s)) * s; return +(now + d <= r.max ? now + d : now - d).toFixed(6); }
  if (r.type === 'number') { const s = r.step || 1; return r.value == null ? r.min ?? s : r.value + s <= (r.max ?? Infinity) ? r.value + s : r.value - s; }
  return r.value === 'qa-check' ? 'qa-check-2' : 'qa-check';
}

/** 在界面上把一行改成某个值，不等结果 */
async function touch(T, r, next) {
  // 空着是「跟随默认」：滑块拖不回去，走「恢复默认」
  if (r.slider && next == null) { if (!T.P.touch) await T.g.hoverSel(at(r.id)); await T.tap(T.P.touch ? `${TOP} .rst button` : `${at(r.id)} ${SEL.reset}`); return; }
  const sel = at(r.id), touchy = T.P.touch;
  const label = r.options?.find((o) => eq(o.value, next))?.label;
  if (r.type === 'toggle') await T.tap(`${sel} [role="switch"]`);
  // 短选项自己排成分段，清单里不一定写着；卡片排在行下面
  else if (r.type === 'choice' && (r.as === 'cards' || await T.count(`${sel} [role="radio"]`))) await T.tap(r.as === 'cards' ? `${sel} + .lk-blw [role="radio"]` : `${sel} [role="radio"]`, label);
  else if (r.type === 'choice' && touchy) { await T.tap(`${sel} ${SEL.line}`); await T.still(); await T.tap(`${TOP} ${SEL.pick} .lk-lt`, label); }
  else if (r.type === 'choice') { await T.tap(`${sel} ${SEL.line}`); await sleep(350); await T.tap(SEL.option, label); await sleep(350); }
  else if (r.type === 'number' && r.slider) {
    const c = await T.g.center(`${sel} [role="slider"]`), knob = 0;
    const x = (n) => c.x - c.w / 2 + knob / 2 + (c.w - knob) * ((Math.max(r.min, n ?? r.min) - r.min) / (r.max - r.min));
    if (touchy) await T.g.swipe({ x: x(r.value), y: c.y }, { x: x(next), y: c.y });
    else await T.g.tap(x(next), c.y);
  } else if (r.type === 'number' && !(await T.count(`${sel} input`))) await T.tap(`${sel} [aria-label="${next > r.value ? (a.lang === 'en' ? 'Increase' : '增加') : a.lang === 'en' ? 'Decrease' : '减少'}"]`);
  else {
    const box = r.lines > 1 ? `${sel} + .lk-blw textarea` : `${sel} input`;
    await T.tap(box);
    await T.key('ctrl+a'); await T.type(String(next ?? '')); if (next == null || next === '') await T.key('delete');
    await T.ev('document.activeElement.blur()');
  }
}
/** 改完等它有结果；推进来的选择页退回去 */
async function settleRow(T, r) {
  await T.until(`__settingsQa.plan().then((m) => !['saving', 'waiting'].includes(m.cell(${JSON.stringify(r.ref)}, ${JSON.stringify(r.at || null)} || undefined)?.state))`, `${r.id} 有结果`, 35_000).catch(() => {});
  await sleep(60);
  // 选择页还在推进来的那一会儿，返回不理会，多按几次
  for (let i = 0; i < 4 && r.type === 'choice' && T.P.touch && !r.as && !(await T.count(at(r.id))); i++) { await T.still(); if (!(await T.count(at(r.id)))) await T.back(); await T.still(); }
}
const BOX = '__q.asking()';
async function sayYes(T) {
  await T.until(BOX, '确认框', 3000);
  await sleep(450);   // 展开、升起走完再点
  await T.ev(`[...__q.asking().querySelectorAll('.lk-fa button')].find((b) => b.textContent.trim() !== ${JSON.stringify(a.lang === 'en' ? 'Cancel' : '取消')}).click()`);
  await T.until('!__q.asking()', '确认收起', 3000);
}
/** 改成某个值，等它有结果。这个方向要先问的替人答应：有的项改过去、改回来都要问 */
async function change(T, address, r, next) {
  const asks = await T.plan('asks', address, r.id, next);
  await touch(T, r, next);
  if (asks) await sayYes(T);
  await settleRow(T, r);
}

async function dial(T, address, r, { page, goTab, expect }, { R, writes, linked, report }) {
  const real = mine(r), what = `${r.label}（${r.id}）`;
  let next = pickNext(r);
  if (next === undefined) { R.note(`${what}：没有别的值可选，没改`); return; }
  // 动作前先看一眼它在不在：前一行改回来的那一下可能还在画
  await T.until(`document.querySelector(${JSON.stringify(at(r.id))})`, `${what} 在画面上`);
  r = { ...r, value: (await cellNow(T, r))?.value ?? r.value };
  const n = T.wire.log.length, was = await T.ev('__q.store()'), around = flat(await expect());
  const mineSent = () => T.wire.since(n).filter((q) => !T.noise.has(q.method + q.path));
  const w = writes[r.id] || writes[r.row];
  if (!real) T.wire.rules.push(block);
  function block(q) { return q.method === 'GET' || T.noise.has(q.method + q.path) ? null : { body: w?.reply ?? { ok: true } }; }
  try {
    if (await T.plan('asks', address, r.id, next)) {
      await touch(T, r, next);
      const asked = await T.until(BOX, '确认框', 3000).catch(() => null);
      R.ok(`${what}：先问再改`, !!asked);
      if (!asked) return;
      await T.key('escape'); await T.until('!__q.asking()', '确认收起', 3000);
      R.ok(`${what}：取消就不改`, eq((await cellNow(T, r)).value, r.value) && mineSent().length === 0);
      await touch(T, r, next); await sayYes(T);
    } else await touch(T, r, next);
    if (r.leaves) return await reloads(T, address, r, next, page, what, was, { R, report });
    await settleRow(T, r);
    const sent = mineSent();
    const keys = changedKeys(was, await T.ev('__q.store()'));
    report.push({ profile: T.id, row: r.id, from: r.value, to: next, requests: sent.map((q) => ({ request: `${q.method} ${q.path}`, body: q.body, ...(q.faked ? { faked: q.faked } : {}) })), localStorage: keys });
    const c = await cellNow(T, r);
    if (r.slider && c?.value != null && near(T, r, c.value, next) && !eq(c.value, r.value)) next = c.value;   // 差一点也算拖到了

    // 同一页里别的项不许跟着变。读和写都接到了别人的键上时，这一项自己看着全对，只有这里看得出来
    const moved = flat(await expect()).filter((x) => x.writes && x.id !== r.id && !(linked[r.id] || linked[r.row] || []).includes(x.id)).flatMap((x) => { const o = around.find((y) => y.id === x.id); return o && !o.blank && !x.blank && !eq(o.value, x.value) ? [`${x.label}（${x.id}）${JSON.stringify(o.value)} → ${JSON.stringify(x.value)}`] : []; });
    if (moved.length) R.ok(`${what}：改它时别的项不动`, false, `${moved.join('；')}。写到 ${keys.join('、') || '服务器'}。多半是接到了别的键；本来就该联动的写进夹具的 linked`);

    if (!real) {
      const got = sent.map((q) => `${q.method} ${q.path}`);
      if (!w) R.ok(`${what}：夹具里写了它该发什么`, false, `发了 ${JSON.stringify(sent.map((q) => ({ request: `${q.method} ${q.path}`, body: q.body })))}，核对过就照抄进 fixtures/ 的 writes`);
      else {
        const bad = sent.length !== 1 ? [`发了 ${sent.length} 个请求：${got.join('、')}`] : got[0] !== w.request ? [`应发 ${w.request}，发的是 ${got[0]}`] : wrongBody(w.body ?? null, sent[0].body, next, '', r.item);
        R.ok(`${what}：发出去的请求对（没真发）`, !bad.length, bad);
      }
      return;
    }
    R.ok(`${what}：${JSON.stringify(r.value)} → ${JSON.stringify(next)}，写到 ${[...keys, ...sent.map((q) => `${q.method} ${q.path}`)].join('、') || '（没有写到任何地方）'}`, eq(c?.value, next) && c?.state === 'ok' && (keys.length > 0 || sent.length > 0), c);
    // 刷新整页再读：只改了内存里那一份的在这里现形
    await T.reload(); await page(); await goTab(r.tab);
    const [c2, drawn] = [await cellNow(T, r), await drawnValue(T, r)];
    R.ok(`${what}：刷新后还是新值，画的也是`, eq(c2?.value, next) && drawn(next), c2);
    if (eq(c2?.value, r.value)) return;
    await change(T, address, { ...r, value: next }, r.value);
    R.ok(`${what}：改回去了`, near(T, r, (await cellNow(T, r))?.value, r.value));
  } finally { T.wire.rules = T.wire.rules.filter((f) => f !== block); }
}

/** 画面上写着的是不是这个值 */
async function drawnValue(T, r) {
  const e = await T.ev(`(() => { const e = document.querySelector(${JSON.stringify(at(r.id))}); if (!e) return null; const under = e.nextElementSibling?.matches('.lk-blw') ? e.nextElementSibling : null, q = (s) => e.querySelector(s) || under?.querySelector(s); return { on: q('[role="switch"]')?.getAttribute('aria-checked'), text: e.textContent, input: q('input, textarea')?.value, picked: q('[role="radio"][aria-checked="true"]')?.textContent?.trim() }; })()`);
  return (v) => {
    if (!e) return false;
    if (r.type === 'toggle') return e.on === String(!!v !== r.invert);
    if (r.type === 'choice') { const l = r.options.find((o) => eq(o.value, v))?.label; return e.picked !== undefined && e.picked !== null ? e.picked.includes(l) : e.text.includes(l); }
    if (r.type === 'number' && (r.slider || e.input === undefined || e.input === null)) return e.text.includes(String(v));
    return r.secret || (e.input ?? '') === String(v ?? '');
  };
}

/** 语言：一改就整页重载，等它回来再核对 */
async function reloads(T, address, r, next, page, what, was, { R, report }) {
  await sleep(300);
  await T.until(`window.__settingsQa && __settingsQa.ui.booted && !document.documentElement.hasAttribute('data-boot')`, '重载完', 60_000);
  await T.warm(); await page();
  const keys = changedKeys(was, await T.ev('__q.store()'));
  report.push({ profile: T.id, row: r.id, from: r.value, to: next, requests: [], localStorage: keys });
  R.ok(`${what}：改成 ${JSON.stringify(next)}，整页重载后是新值，写到 ${keys.join('、')}`, eq((await cellNow(T, r))?.value, next) && keys.length > 0, keys);
  const back = (await T.plan('expect', address)).sections.flatMap((s) => s.rows).find((x) => x.id === r.id);
  await touch(T, back, r.value);
  await sleep(300);
  await T.until(`window.__settingsQa && __settingsQa.ui.booted && !document.documentElement.hasAttribute('data-boot')`, '重载完', 60_000);
  await T.warm(); await page();
  R.ok(`${what}：改回去了`, eq((await cellNow(T, r))?.value, r.value));
}

/* —— 自检：样例在 web/src/settings/dev/sampler.js —— */
const SELF_WRITES = { 'qar.on': { request: 'POST /api/qa-demo', body: { on: '$next' } }, 'qar.list': { request: 'POST /api/qa-demo', body: { id: '$item', dev: '$next' } } };
const SELF_CAUGHT = [['读写一起接错', /^ ✗ 读写都接错（qab\.a）：改它时别的项不动/], ['只写错一头', /^ ✗ 半边（qab\.half）/], ['列表里写到了另一项', /^ ✗ 名单 › 甲（qab\.list:p）/], ['被接错的那一项也说得出来', /^ ✗ 被接错的那一项（qab\.b）：改它时别的项不动/]];

if (a._[0] === 'record') await record();
else await main();
