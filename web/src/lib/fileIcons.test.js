import test from 'node:test';
import assert from 'node:assert/strict';
import { fileIcon, folderIcon, locIcon, locKind, resolve, dirBadge, TYPES } from './fileIcons.js';
import { iconKindOf } from './fileKinds.js';

test('按扩展名与整名认类型', () => {
  assert.equal(resolve('a.md').id, 'md');
  assert.equal(resolve('报告.DOCX').id, 'doc');
  assert.equal(resolve('x/y/z.tar.gz').id, 'zip');
  assert.equal(resolve('Dockerfile').id, 'code');
  assert.equal(resolve('.gitignore').id, 'config');
  assert.equal(resolve('.env.production').id, 'config');
  assert.equal(resolve('README').id, 'text');
  assert.equal(resolve('没有扩展名').id, 'file');
});

test('有歧义的扩展名与 fileKinds 同一个判法', () => {
  assert.equal(resolve('a.key').id, 'slide');   // Keynote，不是密钥
  assert.equal(resolve('a.ts').id, 'code');     // TypeScript，不是视频流
  assert.equal(resolve('a.mts').id, 'code');
  assert.equal(iconKindOf('a.ts'), 'code');
});

test('图标表里没有的扩展名按 fileKinds 的大类兜底', () => {
  assert.equal(iconKindOf('a.gemspec'), 'code');
  assert.equal(resolve('a.gemspec').id, 'code');
  assert.equal(iconKindOf('a.3g2'), 'video');
  assert.equal(resolve('a.3g2').id, 'video');
  assert.equal(resolve('a.不认识').id, 'file');
});

test('类型表：每个扩展名只归一类（后写的覆盖只允许出现在有意的那几个上）', () => {
  const seen = new Map(), dup = [];
  for (const t of TYPES) for (const e of t.exts) { if (seen.has(e)) dup.push(e + ':' + seen.get(e) + '→' + t.id); seen.set(e, t.id); }
  assert.deepEqual(dup.sort(), ['key:slide→cert', 'mts:video→code'].sort());
});

test('三档尺寸出三种结构', () => {
  assert.match(fileIcon('a.pdf', { size: 16 }), /class="fi fi-xs"/);
  assert.match(fileIcon('a.pdf', { size: 32 }), /class="fi fi-s"/);
  const l = fileIcon('a.pdf', { size: 64 });
  assert.match(l, /class="fi fi-l"/);
  assert.match(l, />PDF<\/text>/);               // 大尺寸才出扩展名小字
  assert.doesNotMatch(fileIcon('a.pdf', { size: 32 }), /<text/);
  assert.match(fileIcon('a.png', { size: 40 }), /data-k="image"/);
});

test('文件夹：空、隐藏、张开、压印', () => {
  assert.match(folderIcon({ size: 48 }), /fo-pp/);                 // 里面露一页纸
  assert.doesNotMatch(folderIcon({ size: 48, empty: true }), /fo-pp/);
  assert.match(folderIcon({ size: 48, hidden: true }), /fo-hidden/);
  assert.match(folderIcon({ size: 48, open: true }), /fo-open/);
  assert.match(folderIcon({ size: 48, badge: 'repo' }), /class="b"/);
  assert.equal(dirBadge('Downloads'), 'download');
  assert.equal(dirBadge('相册'), 'pictures');
  assert.equal(dirBadge('src'), '');
});

test('位置字形：认不出的 id 按盘画', () => {
  assert.equal(locKind('ws'), 'ws');
  assert.equal(locKind('home'), 'home');
  assert.equal(locKind('drive-c'), 'drive');
  assert.match(locIcon(locKind('d')), /data-k="loc-drive"/);
});
