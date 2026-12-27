// 命令面板里的 Claude Code 设置项：注册表写了 confirm 的（「允许绕过权限模式」这类）不许在面板里直接写，只给跳转；
// 其余的照旧一步就改。面板写设置只有 set() 这一个口（回车、「切换为…」、自然语言、撤销都经它），动作另由 actions.js 按 ctl 出。
// 用真的 settings.js、actions.js 和注册表，数据层换成记账的桩。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.join(HERE, '..');
const real = (...p) => pathToFileURL(path.join(...p)).href;
const dir = mkdtempSync(path.join(tmpdir(), 'palette-settings-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');

const W = { writes: [], opened: [], values: {} };
globalThis.__w = W;
const { CLAUDE_SETTINGS } = await import(real(LIB, '../../../src/config/claude-settings.mjs'));
globalThis.__reg = Object.fromEntries(CLAUDE_SETTINGS.map((s) => [s.key, s]));

const STUBS = {
  '../state.svelte.js': `export const ui = { theme: 'dark' }, prefs = {}, me = { kind: 'admin' }; export const savePrefs = () => {}, pickTheme = () => {}, applyFollowSys = () => {}; export const screenOn = () => true;`,
  '../notices.svelte.js': `export const np = {}; export const setNoticePref = () => {};`,
  '../wallpaper.svelte.js': `export const wp = { uploads: [] }, WPLIB = {}, LIGHT_IDS = [], DARK_IDS = [], DUAL_IDS = []; export const wpDef = () => ({}), setWp = () => {}, homeSys = () => 'dark', curWpId = () => '', wpDualActive = () => false;`,
  '../wpClock.js': `export const setWpClock = () => {};`,
  '../claudeSettings.svelte.js': `export const cs = { ok: true, busy: false }; export const loadClaudeSettings = async () => {};`,
  '../claudeSettingsView.js': `const W = globalThis.__w; export const S = globalThis.__reg; export const val = (k) => W.values[k] ?? S[k].default; export const setVal = (k, v) => { W.writes.push([k, v]); W.values[k] = v; };
    export const visible = () => true, options = () => [], label = (k) => S[k].label || k, valueLabel = (k) => String(val(k));`,
  '../settings/common.js': `export const MARKS = [];`,
  '../settingsNav.svelte.js': `export const openSettings = (s) => globalThis.__w.opened.push(s);`,
  '../nativeDesktop.js': `export const isNativeDesktop = () => false;`,
};
const build = (file, over) => {
  const src = readFileSync(path.join(HERE, file), 'utf8').replace(/from\s+'([^']+)'/g, (m, s) => {
    if (over[s] !== undefined) { const f = 's' + Object.keys(over).indexOf(s) + '-' + file; writeFileSync(path.join(dir, f), over[s]); return `from '${real(dir, f)}'`; }
    return `from '${real(HERE, s)}'`;
  });
  writeFileSync(path.join(dir, file), src);
  return import(real(dir, file));
};
const P = await build('settings.js', STUBS);

const confirmed = CLAUDE_SETTINGS.filter((s) => s.confirm);
const itemOf = (key) => P.settingItems().find((x) => x.id === 'cl.' + key);

test('注册表里有要确认的项（没有了就说明这份测试该改）', () => {
  assert.ok(confirmed.some((s) => s.key === 'allowBypass'));
});

test('要确认的项：搜得到、只能跳过去，任何一个写口都不写', () => {
  for (const s of confirmed) {
    const it = itemOf(s.key);
    assert.equal(it.ctl, 'go', s.key);
    assert.equal(it.secId, 'ag-claude');
    assert.ok(it.label && it.keys.includes(s.key));
    for (const v of [true, false, 'x']) it.set(v);
    assert.deepEqual(W.writes, []);
    P.gotoSetting(it);
    assert.equal(W.opened.pop(), 'ag-claude');
  }
});

test('不用确认的项照旧一步就改', () => {
  const plain = CLAUDE_SETTINGS.filter((s) => !s.confirm && s.type === 'bool');
  assert.ok(plain.length > 5);
  for (const s of plain) {
    const it = itemOf(s.key);
    assert.equal(it.ctl, 'toggle', s.key);
    it.set(!it.get());
    assert.deepEqual(W.writes.pop(), [s.key, !s.default], s.key);
  }
});

test('面板给「只能跳过去」的项出的动作只有打开，自然语言也不碰它', () => {
  // 动作与自然语言两处都按 ctl 分：这里钉住它们认的就是 'go' 这个词，改名时会一起提醒
  const actions = readFileSync(path.join(HERE, 'actions.js'), 'utf8'), nl = readFileSync(path.join(HERE, 'nl.js'), 'utf8');
  assert.match(actions, /if \(d\.ctl === 'go'\) return \[A\('goto'/);
  assert.match(nl, /settingDefs\.filter\(\(d\) => d\.ctl !== 'go'\)/);
});
