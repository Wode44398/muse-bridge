// 防回归断言：原生壁纸下打开 / 收回分页时，Dock 与右上胶囊的玻璃（原生画）必须和网页快照里的图标、字同步。
// 12-12 v11.04/917：打开分页那一拍主页整页 display:none，trackSlab 量到 0×0 报成不透明度 0，玻璃先没、字和图标还在推近（散架）；
// 返回键预热主页（homeWarm）时 Home 发了 nhMorph('reset')，原生先复原、网页快照从推近处缩回，字和玻璃错开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const nh = readFileSync(join(here, 'nativeHome.svelte.js'), 'utf8');
const home = readFileSync(join(here, '..', 'components', 'Home.svelte'), 'utf8');

test('trackSlab：量到 0×0（主页 display:none）不报给原生，原生留着上一份', () => {
  const m = nh.match(/const report = \(\) => \{([^\n]*)\};/);
  assert.ok(m, '找不到 trackSlab 的 report');
  assert.match(m[1], /m\.r\.w > 0 && m\.r\.h > 0\)\s*sendSlab\(/);
});

test('Home：预热主页（homeWarm）期间不复原原生推近，由 close 转场带回', () => {
  assert.match(home, /if \(on && !ui\.morphing && !ui\.homeWarm\) untrack\(\(\) => nhMorph\('reset'\)\)/);
});
