// 新对话预计占用的存档：同样条件认得出、不同身份与不同预设互不相串、借最近一份时按身份分。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { draftBase, draftKey, initDraftContext, latestDraftBase, noteDraftBase, presetRef } from './draft-context.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'draft-ctx-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('键：文件夹写法不同算同一处；型号、预设内容、身份、哪家不同都分开', () => {
  const k = (o = {}, who = 'admin', agent = 'claude') => draftKey(agent, who, { cwd: path.join(dir, 'a'), model: 'm', preset: 'default@0', ...o });
  assert.equal(k(), k({ cwd: path.join(dir, 'a', 'b', '..') }));
  const all = [k(), k({ cwd: path.join(dir, 'b') }), k({ model: 'n' }), k({ preset: presetRef({ id: 'default', at: 5 }) }), k({}, 'u:1'), k({}, 'admin', 'codex')];
  assert.equal(new Set(all).size, all.length);
});

test('每个身份在每一家各留 60 份，谁记得多都挤不掉别人的', () => {
  noteDraftBase('claude|admin|keep', { model: 'm', total: 1 });
  for (let i = 0; i < 80; i++) noteDraftBase('claude|u:2|' + i, { model: 'm', total: 1 });
  assert.equal(draftBase('claude|u:2|19'), null);
  assert.ok(draftBase('claude|u:2|20') && draftBase('claude|admin|keep'));
});

test('记下与借用：非正数不记，最近一份按身份与哪家取', async () => {
  initDraftContext(dir);
  noteDraftBase('claude|admin|x', { model: 'm', total: 0 });
  assert.equal(draftBase('claude|admin|x'), null);
  noteDraftBase('claude|admin|x', { model: 'm', total: 58_000.4, parts: [{ name: 'System prompt', tokens: 1, kind: 'used' }] });
  noteDraftBase('claude|admin|y', { model: 'm', total: 9000 });
  noteDraftBase('claude|u:1|z', { model: 'm', total: 7 });
  assert.equal(draftBase('claude|admin|x').total, 58_000);
  assert.equal(latestDraftBase('claude', 'admin').total, 9000);
  assert.equal(latestDraftBase('claude', 'admin', (b) => b.parts.length > 0).total, 58_000);
  assert.equal(latestDraftBase('codex', 'admin'), null);
  await new Promise((r) => setTimeout(r, 1300));
  initDraftContext(dir);   // 重启后还在
  assert.equal(draftBase('claude|admin|x').total, 58_000);
});
