// 电脑文件页的几处纯逻辑：图标怎么取、要不要向系统拿缩略图、路径条怎么收、右键菜单落在哪。
import test from 'node:test';
import assert from 'node:assert/strict';
import { ctxFrame, fileIconHtml, foldCrumbs, folderIconHtml, iconShape, locIconHtml, nativeThumbWanted, wantsSysIcon } from './fdLook.js';
import { dirBadge } from '../../../lib/fileIcons.js';

test('文件夹压印：先按名字认，认不出再看「里面有 .git」；小图标不压印', () => {
  const plain = folderIconHtml('随便一个名字', 64);
  const repo = folderIconHtml('随便一个名字', 64, { repo: true });
  assert.notEqual(repo, plain, '有 .git 的多一枚压印');
  // 按名字认得出的：repo 标记不改变结果（名字优先）
  const named = ['Downloads', '下载', 'Pictures', '图片', 'Documents', '文档'].find((n) => dirBadge(n));
  assert.ok(named, 'dirBadge 至少认得这几个常见名字之一');
  assert.equal(folderIconHtml(named, 64, { repo: true }), folderIconHtml(named, 64), '名字认得出时不看 repo');
  assert.notEqual(folderIconHtml(named, 64), plain);
  // 列表档（18px）画不下压印
  assert.equal(folderIconHtml(named, 18), folderIconHtml('随便一个名字', 18));
  assert.equal(folderIconHtml('随便一个名字', 18, { repo: true }), folderIconHtml('随便一个名字', 18));
  // 空文件夹、点开头的文件夹各有自己的样子
  assert.notEqual(folderIconHtml('x', 64, { empty: true }), folderIconHtml('x', 64));
  assert.notEqual(folderIconHtml('.config', 64), folderIconHtml('config-like', 64));
});

test('同一类型同一尺寸的图标是同一个串（上千行不重拼）', () => {
  assert.equal(fileIconHtml('a.txt', 18), fileIconHtml('b.txt', 18));
  assert.notEqual(fileIconHtml('a.txt', 18), fileIconHtml('a.png', 18));
  // 大尺寸的「笺」带扩展名小字：不同扩展名不能串
  assert.notEqual(fileIconHtml('a.txt', 96), fileIconHtml('a.log', 96));
});

test('桌面壳本机文件：图片视频拿真缩略图，程序和快捷方式留系统图标，其余画类型图标', () => {
  assert.equal(nativeThumbWanted('a.png'), 'thumb');
  assert.equal(nativeThumbWanted('a.mp4'), 'thumb');
  assert.equal(nativeThumbWanted('安装器.exe'), 'sys');
  assert.equal(nativeThumbWanted('快捷方式.lnk'), 'sys');
  assert.equal(nativeThumbWanted('笔记.txt'), '');
  assert.equal(nativeThumbWanted('笔记.txt', true), '');
  // 文稿首页只在图标视图里取
  assert.equal(nativeThumbWanted('合同.pdf'), '');
  assert.equal(nativeThumbWanted('合同.pdf', true), 'thumb');
  assert.equal(wantsSysIcon('a.exe'), true);
  assert.equal(wantsSysIcon('a.png'), false);
  assert.equal(iconShape('a.png'), 'card');
  assert.equal(iconShape('a.exe'), 'tile');
});

test('位置的字形：身份文件根、主目录、盘符、会话目录、自己添加的文件夹各不相同', () => {
  const ws = locIconHtml({ id: 'primary' }), home = locIconHtml({ id: 'home' }), drive = locIconHtml({ id: 'drive-c', name: 'C:\\' });
  const session = locIconHtml({ id: 'session' }), added = locIconHtml({ id: 'loc-1', name: '素材' }), pc = locIconHtml({ id: 'primary', pc: true });
  assert.equal(new Set([ws, home, drive, session, added, pc]).size, 6);
  assert.equal(locIconHtml({ id: 'abs:D:\\x' }), session);
});

test('路径条放不下：先把位置收成字形，再从紧挨着它的祖先收起，当前段与上一级留到最后', () => {
  const w = [80, 60, 60, 60, 120];                      // 位置根 + 三级祖先 + 当前
  const full = w.reduce((a, b) => a + b, 0) + 4 * 12;   // 428
  assert.deepEqual(foldCrumbs(w, full), { k: 0, mini: false });
  assert.deepEqual(foldCrumbs(w, full - 1), { k: 0, mini: true }, '差一点：只收位置根');
  assert.deepEqual(foldCrumbs(w, full - 50), { k: 0, mini: true }, '位置根收成字形省 50');
  // 再窄：第一段祖先进「…」（「…」自己占 30 + 12，所以收一段只省 30）
  assert.deepEqual(foldCrumbs(w, full - 51), { k: 1, mini: true });
  assert.deepEqual(foldCrumbs(w, full - 81), { k: 2, mini: true });
  assert.deepEqual(foldCrumbs(w, 10), { k: 3, mini: true }, '最多收到只剩当前段的上一级之前');
  assert.deepEqual(foldCrumbs([80], 10), { k: 0, mini: false }, '只有位置根：没得收');
  assert.deepEqual(foldCrumbs(w, 0), { k: 0, mini: false }, '还没量到宽度：不动');
});

test('右键菜单定位框：左上角落在光标上，靠右放不下换右上角，窄到两边都不行就占满', () => {
  assert.deepEqual(ctxFrame(300, 200, 1000), { left: 288, right: 0 });
  assert.deepEqual(ctxFrame(900, 200, 1000), { left: 0, right: 88 });
  assert.deepEqual(ctxFrame(150, 200, 300), { left: 0, right: 0 });
  // 刚好放得下的边界
  assert.deepEqual(ctxFrame(788, 200, 1000), { left: 776, right: 0 });
  assert.deepEqual(ctxFrame(789, 200, 1000), { left: 0, right: 199 });
});
