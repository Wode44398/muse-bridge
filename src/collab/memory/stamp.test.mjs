// 盖章：只动 last_edited_by / modified 两行，其余字节逐字不变；不碰索引、没有 frontmatter 的、行内写法的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stampText, applyStamp, applyStampSync, safeFile, hashFileSync, frontmatterStyle, readEditor, readModified, isIndexName, hashBuf, isSelfWrite, noteSelfWrite, _resetSelfWrites, STALE_MS } from './stamp.mjs';

const AT = Date.parse('2026-12-06T01:02:03.000Z');
const ISO = '2026-12-06T01:02:03.000Z';
const tmp = mkdtempSync(path.join(os.tmpdir(), 'mem-stamp-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

test('metadata 块里有这两键：只改值', () => {
  const src = '---\nname: a\ndescription: d\nmetadata:\n  type: project\n  last_edited_by: codex\n  modified: 2020-01-01T00:00:00.000Z\n---\n\n正文 last_edited_by: codex\n';
  const r = stampText(src, { by: 'claude', at: AT });
  assert.equal(r.changed, true);
  assert.equal(r.text, src.replace('last_edited_by: codex\n  modified: 2020-01-01T00:00:00.000Z', `last_edited_by: claude\n  modified: ${ISO}`));
  assert.ok(r.text.endsWith('正文 last_edited_by: codex\n'), '正文里同名文字不动');
  assert.equal(readEditor(r.text), 'claude');
  assert.equal(readModified(r.text), ISO);
});

test('metadata 块里缺：插在块末，缩进照块里的', () => {
  const src = '---\nname: a\nmetadata:\n    type: user\n---\nbody\n';
  const r = stampText(src, { by: 'agy', at: AT });
  assert.equal(r.text, `---\nname: a\nmetadata:\n    type: user\n    last_edited_by: agy\n    modified: ${ISO}\n---\nbody\n`);
});

test('metadata 块后面还有顶层键：插在块内、不越过下一个顶层键', () => {
  const src = '---\nname: a\nmetadata:\n  type: user\ndescription: d\n---\n';
  const r = stampText(src, { by: 'codex', at: AT });
  assert.equal(r.text, `---\nname: a\nmetadata:\n  type: user\n  last_edited_by: codex\n  modified: ${ISO}\ndescription: d\n---\n`);
});

test('没有 metadata、顶层有老写法：就地改，缺的插在旁边', () => {
  const src = '---\nname: a\nlast_edited_by: claude\ntype: x\n---\n';
  const r = stampText(src, { by: 'dimensio', at: AT });
  assert.equal(r.text, `---\nname: a\nlast_edited_by: dimensio\nmodified: ${ISO}\ntype: x\n---\n`);
});

test('都没有：在 frontmatter 末尾补 metadata 块', () => {
  const src = '---\nname: a\ndescription: d\n---\nbody';
  const r = stampText(src, { by: 'claude', at: AT });
  assert.equal(r.text, `---\nname: a\ndescription: d\nmetadata:\n  last_edited_by: claude\n  modified: ${ISO}\n---\nbody`);
});

test('CRLF 与 BOM 照留', () => {
  const src = '\uFEFF---\r\nname: a\r\nmetadata:\r\n  type: user\r\n  last_edited_by: agy\r\n---\r\n正文\r\n';
  const r = stampText(src, { by: 'claude', at: AT });
  assert.equal(r.text, `\uFEFF---\r\nname: a\r\nmetadata:\r\n  type: user\r\n  last_edited_by: claude\r\n  modified: ${ISO}\r\n---\r\n正文\r\n`);
});

test('已经对的不改；modified 太旧才算要改', () => {
  const ok = `---\nname: a\nmetadata:\n  last_edited_by: claude\n  modified: ${new Date(AT - STALE_MS + 1000).toISOString()}\n---\n`;
  assert.deepEqual(stampText(ok, { by: 'claude', at: AT }), { text: ok, changed: false, skip: 'same' });
  const old = `---\nname: a\nmetadata:\n  last_edited_by: claude\n  modified: ${new Date(AT - STALE_MS - 1000).toISOString()}\n---\n`;
  assert.equal(stampText(old, { by: 'claude', at: AT }).changed, true);
});

test('不碰：没有 frontmatter、行内写法、参数不对', () => {
  assert.equal(stampText('# 标题\n正文\n', { by: 'claude', at: AT }).skip, 'no-frontmatter');
  assert.equal(stampText('---\nname: a\nmetadata: { type: user }\n---\n', { by: 'claude', at: AT }).skip, 'flow-style');
  assert.equal(stampText('---\nname: a\n---\n', { by: 'Bad Name', at: AT }).skip, 'bad-args');
  assert.ok(isIndexName('MEMORY.md') && isIndexName('C:/x/MEMORY-claude.md') && !isIndexName('memory_note.md'));
});

test('applyStamp：内容和定下时一致才写；写完记成自己写的；索引与又被改过的不写', async () => {
  _resetSelfWrites();
  const f = path.join(tmp, 'n.md');
  const src = '---\r\nname: n\r\n---\r\nbody\r\n';
  writeFileSync(f, src);
  const moved = await applyStamp(f, { expectHash: 'nope', by: 'agy', at: AT });
  assert.equal(moved.reason, 'moved-on');
  assert.equal(readFileSync(f, 'utf8'), src);
  const r = await applyStamp(f, { expectHash: hashBuf(Buffer.from(src)), by: 'agy', at: AT });
  assert.equal(r.changed, true);
  const now = readFileSync(f, 'utf8');
  assert.equal(now, `---\r\nname: n\r\nmetadata:\r\n  last_edited_by: agy\r\n  modified: ${ISO}\r\n---\r\nbody\r\n`);
  assert.equal(r.hash, hashBuf(Buffer.from(now)));
  assert.ok(isSelfWrite(f, r.hash));
  assert.ok(!isSelfWrite(f, 'other'));
  const idx = path.join(tmp, 'MEMORY.md');
  writeFileSync(idx, '# 索引\n');
  assert.equal((await applyStamp(idx, { by: 'agy', at: AT })).reason, 'index');
  assert.equal((await applyStamp(path.join(tmp, 'gone.md'), { by: 'agy', at: AT })).reason, 'gone');
  noteSelfWrite(f, 'h1', 0);
  assert.ok(!isSelfWrite(f, 'h1', 20_000), '10 秒后过期');
});

test('审查：正文里恰好有两条 --- 分隔线（中间不像 YAML）→ 当没有 frontmatter，不往正文里插行', () => {
  for (const src of ['---\n这是一段说明文字\n---\n正文\n', '---\n\n---\n', '---\n- 列表\n# 注释\n---\n']) {
    const r = stampText(src, { by: 'claude', at: AT });
    assert.deepEqual([r.changed, r.skip], [false, 'no-frontmatter'], JSON.stringify(src));
  }
  assert.equal(stampText('---\nname: a\ndescription: |\n  多行\n  说明\ntags:\n  - x\n# 注释\n---\n', { by: 'claude', at: AT }).changed, true, '块标量、列表、注释都认');
});

test('审查：带引号的键 → 跳过（不插重复键）；体检据 frontmatterStyle 报写法不对', () => {
  const src = '---\nname: a\n"metadata":\n  "last_edited_by": agy\n---\n';
  assert.deepEqual([stampText(src, { by: 'claude', at: AT }).changed, stampText(src, { by: 'claude', at: AT }).skip], [false, 'quoted-keys']);
  assert.equal(frontmatterStyle(src), 'quoted');
  assert.equal(frontmatterStyle('---\nname: a\nmetadata: { type: user }\n---\n'), 'flow');
  assert.equal(frontmatterStyle('---\nname: a\n---\n'), 'ok');
  assert.equal(frontmatterStyle('# 没有\n'), 'none');
});

test('审查：modified 只写日期、和这次写入同一天 → 算合格，不每次改写', () => {
  const day = new Date(AT).toISOString().slice(0, 10);
  const src = `---\nname: a\nmetadata:\n  last_edited_by: claude\n  modified: ${day}\n---\n`;
  assert.equal(stampText(src, { by: 'claude', at: AT }).skip, 'same');
  assert.equal(stampText(src.replace(day, '2020-01-01'), { by: 'claude', at: AT }).changed, true);
});

test('审查：safeFile / applyStampSync 不顺着联接碰到记忆目录外面', { skip: process.platform !== 'win32' && 'junction 只在 Windows 上测' }, () => {
  const root = path.join(tmp, 'root');
  const outside = path.join(tmp, 'outside');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, 'x.md'), '---\nname: x\n---\n');
  symlinkSync(outside, path.join(root, 'lnk'), 'junction');
  const target = path.join(root, 'lnk', 'x.md');
  assert.deepEqual(safeFile(root, target), { ok: false, reason: 'link' });
  assert.deepEqual(hashFileSync(target, root), { unsafe: 'link' });
  const r = applyStampSync(target, { by: 'claude', at: AT, root });
  assert.equal(r.reason, 'unsafe:link');
  assert.equal(readFileSync(path.join(outside, 'x.md'), 'utf8'), '---\nname: x\n---\n');
  writeFileSync(path.join(root, 'ok.md'), '---\nname: ok\n---\n');
  assert.deepEqual(safeFile(root, path.join(root, 'ok.md')), { ok: true });
  assert.equal(applyStampSync(path.join(root, 'ok.md'), { by: 'claude', at: AT, root }).changed, true);
});

test('复核：键是中文、带点的照样认作 frontmatter（只有夹着正文那种才不认）', () => {
  const src = '---\nname: a\n标题: 记忆\nconfig.x: 1\nmetadata:\n  type: project\n---\n正文\n';
  const r = stampText(src, { by: 'claude', at: AT });
  assert.equal(r.changed, true);
  assert.match(r.text, /标题: 记忆\nconfig\.x: 1\nmetadata:\n  type: project\n  last_edited_by: claude\n/);
  assert.equal(frontmatterStyle(src), 'ok');
  assert.equal(stampText('---\nname: a\n这是一句正文\n---\n', { by: 'claude', at: AT }).skip, 'no-frontmatter');
});

test('复核三：frontmatter 里一个记忆认得的键（name / description / metadata / type / last_edited_by / modified）都没有 → 当没有 frontmatter', () => {
  const src = '---\ntitle: 部署配置\nversion: 2\n---\n正文\n';
  assert.deepEqual([stampText(src, { by: 'claude', at: AT }).changed, stampText(src, { by: 'claude', at: AT }).skip], [false, 'no-frontmatter']);
  assert.equal(frontmatterStyle(src), 'nokeys', '体检据此说「有 frontmatter、但没有记忆字段」');
  assert.equal(frontmatterStyle('# 标题\n正文\n'), 'none');
  assert.equal(readEditor('---\ntitle: x\nauthor: claude\n---\n'), '');
  // 有一个就认：只有顶层 last_edited_by / 只有 type
  assert.equal(readEditor('---\nlast_edited_by: agy\n---\n'), 'agy');
  assert.equal(stampText('---\ntype: project\n---\n正文\n', { by: 'codex', at: AT }).changed, true);
});
