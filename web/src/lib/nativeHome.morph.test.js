// 防回归断言：原生壁纸下打开 / 收回分页时，主页的玻璃（原生画）必须和网页快照里的图标、字同步。
// 打开分页那一拍主页整页 display:none，量到的全是 0×0：报给原生的话玻璃先没、字和图标还在推近（散架）；
// 返回键预热主页（homeWarm）时 Home 发了 nhMorph('reset')，原生先复原、网页快照从推近处缩回，字和玻璃错开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const eng = readFileSync(join(here, '..', 'components', 'collab', 'glass', 'engine.svelte.js'), 'utf8');
const home = readFileSync(join(here, '..', 'components', 'Home.svelte'), 'utf8');

test('一块都量不到（主页 display:none）时不发，原生留着上一份', () => {
  assert.match(eng, /if \(n\.offsetWidth\) measured\+\+;/);
  assert.match(eng, /if \(\(items\.size \|\| drops\.size\) && !measured\) \{ nativeT = 0; return false; \}/);
});

test('Home：预热主页（homeWarm）期间不复原原生推近，由 close 转场带回', () => {
  assert.match(home, /if \(on && !ui\.morphing && !ui\.homeWarm\) untrack\(\(\) => nhMorph\('reset'\)\)/);
});
