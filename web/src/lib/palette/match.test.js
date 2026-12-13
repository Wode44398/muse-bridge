// i18n-ignore-file（拼音表、分词与句式规则里的中文是数据，不是界面文字）
import test from 'node:test';
import assert from 'node:assert/strict';
import { initials, readings } from './pinyin.js';
import { prep, fuzzy, matchItem, terms, segments, snippet } from './match.js';

const hit = (q, title, extra = {}) => matchItem(terms(q), { P: prep(title), ...extra });
const marked = (q, title) => { const m = hit(q, title); return m ? segments(title, m.idx).map((s) => (s.on ? `[${s.t}]` : s.t)).join('') : null; };
const rank = (q, titles) => titles.map((t) => ({ t, m: hit(q, t) })).filter((x) => x.m).sort((a, b) => b.m.score - a.m.score).map((x) => x.t);

test('拼音：首字母与多音字', () => {
  assert.equal(initials('设置外观'), 'szwg');
  assert.equal(initials('新建定时任务'), 'xjdsrw');
  assert.deepEqual(readings('重'), ['chong', 'zhong']);
  assert.deepEqual(readings('a'), []);
});

test('首字母、全拼、半个音节、原字都对得上，命中的字标出来', () => {
  assert.equal(marked('wg', '设置 · 外观'), '设置 · [外观]');
  assert.equal(marked('waig', '设置 · 外观'), '设置 · [外观]');
  assert.equal(marked('shense', '深色模式'), '[深色]模式');
  assert.equal(marked('壁纸', '月尘壁纸夜里下半边闪'), '月尘[壁纸]夜里下半边闪');
  assert.equal(marked('bizhi', '月尘壁纸夜里下半边闪'), '月尘[壁纸]夜里下半边闪');
  assert.equal(marked('xjdsrw', '新建定时任务'), '[新建定时任务]');
  assert.equal(marked('zq', '重启服务'), '[重启]服务', '多音字的第二个读音也认');
});

test('英文：词内连续、跳字、驼峰与分隔符算词头', () => {
  assert.equal(marked('dry', '打包脚本加 --dry-run'), '打包脚本加 --[dry]-run');
  assert.equal(marked('cdx', 'Codex 语音消息'), '[C]o[d]e[x] 语音消息');
  assert.equal(marked('cb', 'claude-bridge'), '[c]laude-[b]ridge');
  assert.equal(marked('cp', 'CommandPalette.svelte'), '[C]ommand[P]alette.svelte');
});

test('首字母只认词头或紧接上一个命中的字：不跨词硬凑', () => {
  assert.equal(hit('bz', '命令面板重做'), null, '「板重」分属两个词');
  assert.ok(hit('bz', '月尘壁纸夜间闪烁排查'));
  assert.equal(hit('zzz', '设置页重做方案'), null);
});

test('多个词都要对上；副标题与关键词也算，但不如标题', () => {
  assert.equal(marked('codex yuyin', 'Codex 语音消息实装'), '[Codex] [语音]消息实装');
  assert.equal(hit('codex 财报', 'Codex 语音消息实装'), null);
  const viaKeys = hit('dark', '明暗', { K: [prep('dark'), prep('深色')] });
  assert.ok(viaKeys && viaKeys.via === 'keys' && viaKeys.idx.length === 0);
  const viaTitle = hit('ma', '明暗');
  assert.ok(viaTitle.score > viaKeys.score * 0.5);
});

test('排序：整词开头 > 词中间 > 跨词首字母', () => {
  assert.deepEqual(rank('ms', ['Media Studio 参数面板', '深色模式']).slice(0, 2).sort(), ['Media Studio 参数面板', '深色模式'].sort());
  assert.equal(rank('设置', ['打开设置', '设置', '设置页重做方案'])[0], '设置');
  assert.equal(rank('bz', ['壁纸', '月尘壁纸夜间闪烁排查'])[0], '壁纸');
});

test('fuzzy：空串与超长标题不出错', () => {
  assert.equal(fuzzy('', prep('abc')), null);
  assert.equal(fuzzy('a', prep('')), null);
  assert.ok(prep('字'.repeat(300)).n <= 72);
});

test('正文摘要：找到的词前后各留一段', () => {
  const s = snippet('根因是底片水面格随浪跳动，已改成时域平滑，本地验证通过。', terms('时域'));
  assert.equal(s[1].t, '时域');
  assert.ok(s[0].t.endsWith('已改成') && s[2].t.startsWith('平滑'));
  assert.equal(snippet('没有这个词', terms('壁纸')), null);
});
