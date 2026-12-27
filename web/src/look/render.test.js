// node --test web/src/look/render.test.js —— 控件真编真渲染一遍（Svelte 的服务端渲染，不起浏览器）：读屏文字、角色、各种写操作结果写成什么。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'svelte/server';
import { compileAll } from './testkit.js';

const kit = await compileAll(); after(kit.close);
const { parts } = kit, html = (name, props = {}) => render(parts[name], { props }).body.replace(/<!--[\s\S]*?-->/g, ''), text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const opts = [{ value: 1, label: '手动' }, { value: 2, label: '接受编辑' }, { value: 3, label: '绕过权限模式' }];

test('编译没有警告', () => assert.deepEqual(kit.warnings, []));

test('开关行：整行是一个 switch，读得出名字与开合', () => {
  const on = html('ToggleRow', { label: '自动更新', on: true }); assert.match(on, /<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-label="自动更新"/);
  const old = html('ToggleRow', { label: '自动更新', on: true, stale: true }); assert.match(old, /<button[^>]*disabled[^>]*role="switch"[^>]*aria-checked="true"/, '只有旧数据时点不动，值照样念得出'); assert.ok(!/lk-it[^"]*click/.test(old), '也没有悬停的底');
});

test('选择行：短的摆成分段，长的点开；读屏念得出当前值', () => {
  const seg = html('ChoiceRow', { label: '权限', options: ['关闭', '仅查看', '可操作'], value: '仅查看' }); assert.match(seg, /role="radiogroup"[^>]*aria-label="权限"/); assert.equal(seg.match(/aria-checked="true"/g).length, 1); assert.equal(seg.match(/tabindex="0"/g).length, 1);
  assert.match(html('ChoiceRow', { label: '模式', options: opts, value: 2 }), /aria-haspopup="listbox"[^>]*aria-expanded="false"[^>]*aria-label="模式，接受编辑"/);
});

test('不在行里的选择：读屏念得出是哪一项、现在是什么；保存中的值变淡，点不动的标成不可用', () => {
  const p = html('Pick', { label: '鉴权方式', options: opts, value: 2 }); assert.match(p, /<button[^>]*aria-haspopup="listbox"[^>]*aria-expanded="false"[^>]*aria-label="鉴权方式，接受编辑"/); assert.equal(text(p), '接受编辑');
  assert.match(html('Pick', { label: '鉴权方式', options: opts, value: 2, state: 'saving' }), /class="[^"]*pend/); assert.match(html('Pick', { label: '鉴权方式', options: opts, value: 9, text: '默认', disabled: true }), /disabled[^]*默认/);
});

test('写操作的每种结果都写得出来：被拒带原因与重试，不明带重新读取，保存中先不出字', () => {
  const say = (state, o = {}) => text(html('Row', { label: '端口', state, onretry() {}, onrecheck() {}, ...o }));
  assert.match(say('rejected', { error: '端口被占用' }), /保存失败，已还原：端口被占用 重试/); assert.match(say('reverted'), /未生效，已还原 重试/); assert.match(say('unverified'), /尚未核实 重新读取/); assert.match(say('waiting'), /仍在处理/); assert.match(say('restart'), /重启后生效/); assert.equal(say(''), '端口');
  assert.match(html('Row', { label: '端口', state: 'rejected' }), /role="alert"/); assert.match(html('Switch', { on: true, state: 'saving' }), /class="lk-sw on pend"/); assert.match(html('Switch', { on: true, state: 'unverified' }), /class="lk-sw on unsure"/);
});

test('自己画的条目写写操作的结果：没事照画说明，保存中不出字，过了 30 秒、被拒、不明各有一句', () => {
  const say = (state, o = {}) => text(html('Said', { state, onretry() {}, onrecheck() {}, ...o })); assert.equal(say(''), ''); assert.equal(say('saving'), '');
  assert.match(say('waiting'), /仍在处理/); assert.match(say('rejected', { error: '没有权限' }), /保存失败，已还原：没有权限 重试/); assert.match(say('unverified'), /尚未核实 重新读取/); assert.match(html('Said', { state: 'rejected' }), /role="alert"/);
});

test('输入不合格：标出来、写原因；整表保存的写原来是多少', () => {
  const bad = html('TextRow', { label: '端口', value: '99999', bad: '端口需在 1 到 65535 之间' }); assert.match(bad, /aria-invalid="true"/); assert.match(text(bad), /端口需在 1 到 65535 之间/);
  assert.match(text(html('TextRow', { label: '轮次', value: '150', was: '100', form: true })), /原为 100/);
});

test('正在处理的按钮不标成不可用，只标忙；行内动作点不动', () => {
  const b = html('Btn', { kind: 'main', busy: true, busyText: '正在保存…' }); assert.match(b, /aria-busy="true"/); assert.ok(!/disabled/.test(b)); assert.match(html('Act', { busy: true, busyText: '正在备份…' }), /disabled/);
});

test('整桥：每一孔都有读得懂的按钮；读不到时不报百分数', () => {
  const items = [{ id: 'a', name: '溪流', st: 'running', w: 6, u: .72 }, { id: 'b', name: '白鹭', st: 'error', w: 2, u: null }], notes = [{ id: 'b', sev: 'critical', short: '启动失败', act: '重新启动' }], base = { items, total: 24, each: 2, W: 1000, notes, dims: (w) => w, label: '内存分配', onopen() {} };
  const s = html('Bridge', base); assert.match(s, /aria-label="溪流，运行中，已用 72%"/); assert.match(s, /aria-label="白鹭，启动失败"/); assert.match(s, /role="img" aria-label="内存分配"/); assert.match(s, />72%</); assert.ok(!/0%/.test(text(s)), '没在用的一孔不写 0%');
  const old = html('Bridge', { ...base, stale: true }); assert.ok(!/已用 72%/.test(old));
  const load = html('Bridge', { ...base, loading: true }); assert.ok(!/溪流/.test(load)); assert.match(load, /lk-wl/);
  assert.ok(!/NaN|undefined|Infinity/.test(s + old + load + html('Bridge', { items: [], total: 24, each: 2, W: 393 }) + html('Bridge', { items: [], W: 393 })));
});

test('曲线、线路圈、分页扇：路径里没有坏数，读屏有话可念', () => {
  const flat = (n, step) => ({ v: Array(n).fill(3), p: Array(n).fill(4), step }), data = { d: flat(289, 1 / 12), w: flat(169, 1), m: flat(181, 4) };
  const t = html('Tide', { x1: 700, Y: 318, R: 140, data, quota: 6, log: [[16, 4]], now: Date.UTC(2026, 11, 21, 14), fmt: (v) => v + ' GB', marks: [{ id: 'b', h: 14 }] }); assert.match(t, /aria-label="用量历史"/); assert.match(t, />4 GB</);
  const l = html('Lines', { lines: [{ id: 'a', host: 'a.example.com', ms: 22, gaps: new Set([7]) }, { id: 'b', host: 'b.example.com', ms: 400, down: true }], active: 'a', W: 393 }); assert.match(l, /当前线路 a\.example\.com，延迟 22 毫秒/); assert.match(text(l), /b\.example\.com 已断开/);
  const f = html('Fan', { items: [{ id: 'claude', name: 'Claude Code', long: .32, short: 1 }, { id: 'studio', name: 'Media Studio', long: 1, short: 1, note: '6 个模型' }], W: 800, Y: 318 }); assert.match(f, /aria-label="Claude Code，长期剩余 32%，5 小时内可用 100%"/); assert.match(f, /aria-label="Media Studio，6 个模型"/); assert.equal(text(f).trim(), '', '画面上不写字');
  assert.ok(!/NaN|undefined|Infinity/.test(t + l + f));
});

test('手机版式：Look 里的控件自己知道是窄的', () => {
  const s = render(parts.Look, { props: { phone: true, touch: true } }).body; assert.match(s, /class="look\s+phone touch"/);
});

test('0 和不知道画得不一样：0 有月亮外圈、写 0%；null 两样都没有；没在运行的不写 0%', () => {
  const one = (o) => html('Bridge', { items: [{ id: 'a', name: '处理器', st: 'running', w: 1, n: 6, ...o }], W: 800, cap: null, onopen() {} });
  const zero = one({ u: 0 }), none = one({ u: null }), off = one({ st: 'asleep', u: 0 }); assert.match(zero, /class="lk-moon"[^>]*opacity="0\.2"/); assert.match(zero, />0%</); assert.match(zero, /aria-label="处理器，运行中，已用 0%"/); assert.ok(!/lk-rip/.test(zero));
  for (const s of [none, off, html('Bridge', { items: [{ id: 'a', name: '处理器', st: 'running', w: 1, n: 6, u: 0 }], W: 800, cap: null, stale: true })]) { assert.ok(!/lk-moon/.test(s)); assert.ok(!/0%/.test(text(s))); }
  assert.match(html('Glyph', { u: 0 }), /lk-moon/); assert.ok(!/lk-moon/.test(html('Glyph')));
});

test('概况还没读到：名字先写着，不写数；桥面上的对话没给点按就不是按钮', () => {
  const base = { items: [{ id: 'm', name: '内存', st: 'running', w: 1, n: 6, u: .4, foot: '9 / 24 GB' }], W: 800, cap: null, names: 'under', riders: [{ id: 'r', agent: 'claude', at: .3, title: '整理说明' }] };
  const load = html('Bridge', { ...base, loading: true }); assert.match(load, /内存/); assert.ok(!/24 GB|40%/.test(load)); assert.match(html('Bridge', base), /9 \/ 24 GB/);
  assert.match(html('Bridge', base), /<span role="img" class="lk-wk"[^>]*aria-label="整理说明"/); assert.match(html('Bridge', { ...base, onrider() {} }), /<button type="button" class="lk-wk"[^>]*tabindex="0"/);
});

test('滚动的读数：位数比备好的多时最高位不丢', () => {
  const cols = (v) => (html('Roll', { v }).match(/class="lk-rc"/g) ?? []).length; assert.equal(cols(392), 4); assert.equal(cols(12345), 5); assert.match(html('Roll', { v: 12345 }), /aria-label="12345"/);
});

test('表里的格子：用了多少右边跟着一共；没有数写「—」；一项用量念得出是哪一项、几成、什么时候重置', () => {
  assert.equal(text(html('Amount', { used: 4.3, all: 6, unit: 'GB' })), '4.3 / 6 GB'); assert.equal(text(html('Amount', { all: 6, unit: 'GB' })), '6 GB'); assert.equal(text(html('Amount')), '—'); assert.match(html('Amount', { used: 22, unit: 'ms' }), /class="lk-qt one"/);
  assert.match(html('MeterCell', { p: .93, label: '本周', note: '周四 09:00 重置' }), /class="lk-qb\s+hot"[^>]*aria-label="本周，已用 93%，周四 09:00 重置"/); assert.match(html('MeterCell', { label: '本周' }), /aria-label="本周，无数据"/);
  assert.match(html('Name', { name: 'home.example.com:28443', sub: '主线路' }), /<b>home\.example\.com:28443<\/b><i/);
});

test('账号明细三档：宽版四列；右栏窄时状态挪到名字下；手机没有表头', () => {
  const uses = [{ id: 'h5', label: '5 小时', p: .3, note: '16:40 重置' }, { id: 'wk', label: '本周', p: .7, note: '周四 09:00 重置' }], p = { name: '个人', plan: 'Max 20x', status: '使用中', uses, onclick() {} };
  const s = html('UsageRow', p); assert.match(s, /grid-template-columns: minmax\(0,1fr\) repeat\(2,128px\) 152px 15px/); assert.match(s, /lk-us2[^>]*>使用中/); assert.match(html('UsageRow', { ...p, uses: uses.map((u) => ({ ...u, p: null })) }), /lk-ur bad/);
});

test('行首的品牌标、谁在用；展开的一行把要选的单独包一层', () => {
  const s = html('Row', { mark: 'claude', label: '整理说明', who: '书房的电脑', value: '2 分钟' }); assert.match(s, /class="lk-ld ink"/); assert.match(text(s), /整理说明 书房的电脑 2 分钟/);
  const kids = (r) => r.push('<i>分段</i>'); assert.match(html('LineForm', { yes: '添加', children: kids }), /class="lk-pfc"/); assert.ok(!/lk-pfc/.test(html('LineForm', { yes: '添加' })));
});

// 扇面、扇柄各是一条路径，墨是盖在淡影上的另一条；从半径看得出它是哪一样
const inked = (h) => [...h.matchAll(/<path d="([^"]*)" class="lk-fk[^"]*" opacity="([^"]*)"/g)].filter((m) => m[1] && +m[2] > .99).length;
test('分页扇：在用的两片两柄都有墨；没在用的收拢、没有墨；不知道的只有柄；只有旧数据、还没读到的什么都没有', () => {
  const show = (o, more = {}) => html('Fan', { W: 393, pad: 16, Y: 226, items: [{ id: 'codex', name: 'Codex', long: .35, short: .8, ...o }], ...more });
  assert.equal(inked(show({})), 4); assert.equal(inked(show({ long: null, short: null })), 2); assert.equal(inked(show({ long: 0 })), 3);
  const off = show({ long: null, short: null, st: 'stopped', note: '未登录', tone: 'warn' }); assert.equal(inked(off), 0); assert.match(off, /lk-fk hot/); assert.match(off, /aria-label="Codex，未登录"/); assert.ok(!/lk-fk hot/.test(show({ st: 'stopped', note: '已关闭' })));
  assert.equal(inked(show({}, { stale: true })), 0); assert.ok(!/剩余/.test(show({}, { stale: true }))); const wait = show({ loading: true }); assert.equal(inked(wait), 0); assert.match(wait, /正在加载/); assert.ok(!/剩余/.test(wait)); assert.match(wait, /class="lk-fmk"[^>]*opacity: ?1/, '不写名字了，标是唯一认得出是谁的，还没读到也要在');
  assert.match(show({ long: null, short: null }), /aria-label="Codex，无数据"/); assert.match(show({ long: null }), /aria-label="Codex，5 小时内可用 80%"/);
});
test('分页扇：剩不到一成，那片和它的柄一起转琥珀，左右各看各的；用光了柄还亮着', () => {
  const hot = (long, short) => (html('Fan', { W: 393, pad: 16, Y: 226, items: [{ id: 'codex', name: 'Codex', long, short }] }).match(/lk-fk hot/g) || []).length;
  assert.deepEqual([hot(.5, .5), hot(.07, .5), hot(.07, .08), hot(0, .5), hot(null, null)], [0, 2, 4, 1, 0]);
});
test('分页扇：一家到八家都画得出，路径里没有坏数；线交给外面画时自己不画；一家都没有就不画', () => {
  const of = (n, o = {}) => html('Fan', { W: 393, pad: 16, Y: 226, items: Array.from({ length: n }, (_, i) => ({ id: 'x' + i, name: 'x' + i, long: .5, short: 1 })), ...o });
  for (let n = 1; n <= 8; n++) for (const W of [320, 393, 800]) assert.ok(!/NaN|Infinity|undefined/.test(of(n, { W })), `${n} 家 ${W} 宽`);
  assert.match(of(5), /class="lk-wl"/); assert.ok(!/class="lk-wl"/.test(of(5, { line: false }))); assert.ok(!/lk-fan/.test(of(0)));
});

test('断线时写了一半的字：写明尚未保存，交得出去以后才给「保存」', () => {
  assert.match(text(html('Row', { label: '名称', state: 'unsaved', onsave() {} })), /尚未保存 保存/); assert.ok(!/保存$/.test(text(html('Row', { label: '名称', state: 'unsaved' })).replace('尚未保存', '')));
});

test('保存条：很久没有结果时不能再发；读取失败没有重试的办法时不出按钮', () => {
  const bar = html('SaveBar', { n: 2, state: 'waiting' }); assert.match(text(bar), /仍在处理…/); assert.match(bar, /class="lk-btn pri[^"]*busy"/);
  assert.match(text(html('Alert', { at: '13:52', onretry() {} })), /13:52 的数据 重试/); assert.ok(!/重试/.test(html('Alert', { at: '13:52' })));
});

test('标签页念成标签页，滑块没设过时写「默认」、没有游标', () => {
  const tabs = html('Seg', { tabs: true, options: ['甲', '乙'], value: '乙' }); assert.match(tabs, /role="tablist"/); assert.match(tabs, /role="tab"[^>]*aria-selected="true"/); assert.ok(!/aria-checked/.test(tabs));
  const none = html('Slider', { value: null, min: 10, max: 90, unit: '%', empty: '默认', label: '压缩点' }); assert.match(none, /aria-valuetext="默认"/); assert.ok(!/<u /.test(none)); assert.match(text(none), /默认/);
});

test('额度：读屏念得出是哪一项、还剩多少、什么时候重置；不限的不念百分数', () => {
  const q = html('Quota', { cols: [{ id: 'w', label: '本周', role: 'long', left: .82, note: '周四重置' }, { id: 'h', label: '5 小时', role: 'short', left: 1, word: '不限', note: '' }, { id: 'f', label: 'Fable', group: 'G', left: null, note: '' }], W: 800, pad: 40, Y: 318 });
  assert.match(q, /aria-label="本周剩余 82%，周四重置"/); assert.match(q, /aria-label="5 小时剩余 不限"/); assert.match(q, /aria-label="G Fable 剩余 无数据"/);
  const m = html('MeterCell', { p: .82, label: '本周', rest: true }); assert.match(m, /aria-label="本周，剩余 82%"/);
});
