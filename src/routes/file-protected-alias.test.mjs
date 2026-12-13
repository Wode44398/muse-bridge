// 文件路由这一侧的系统目录 / .git 保护（routes/file-core.mjs protectedTarget，第 5 期复核三）：原来只按字面比，
// .bridge 区分大小写、不认 8.3 短名与尾随的点——同一个会话换成 files.write 保存 .BRIDGE/routines.json、BRIDGE~1/collab-memory/…，
// 没有命令行的成员删 / 移进 repo/GIT~1 都是 200。现在与 agent 写类工具同一套判定（member-boundary.mjs guardedTarget）。
// 全部走真的路由处理函数，有命令行与没有命令行的成员各一遍；管理员与正常写法的返回不变。
// 短名要这台机器的卷生成 8.3 短名（取不到时那几条跳过，并在输出里说明）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-protalias-')));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'data');
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.VAULT_PATH = path.join(tmp, 'vault');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
for (const d of [process.env.BRIDGE_DATA_ROOT, process.env.BRIDGE_USERS_ROOT, process.env.VAULT_PATH]) fs.mkdirSync(d, { recursive: true });

const core = await import('./file-core.mjs');
const derived = await import('./file-derived.mjs');
const { contextFor } = await import('../runtime/identity.mjs');
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

const WIN = process.platform === 'win32';
function fakeRes() {
  const res = { status: 0, body: '', headersSent: false, writableEnded: false, destroyed: false };
  res.writeHead = (code) => { res.status = code; res.headersSent = true; return res; };
  res.end = (chunk) => { res.body += chunk ?? ''; res.writableEnded = true; };
  res.once = () => res;
  return res;
}
const jsonReq = (obj) => Object.assign(Readable.from([Buffer.from(JSON.stringify(obj))]), { headers: {}, complete: true });
const call = async (fn, identity, body) => { const res = fakeRes(); await fn(jsonReq(body), res, () => identity); return res.status; };
const upload = (identity, query) => {
  const res = fakeRes();
  const req = Object.assign(Readable.from([]), { headers: {}, complete: true });
  core.handleUpload(req, res, new URL('http://x/api/files/upload?' + new URLSearchParams(query)), () => identity);
  return res.status;
};
const shortNameOf = (full) => {
  const ext = path.extname(full);
  const stem = path.basename(full, ext).replace(/^\./, '').slice(0, 6).toUpperCase();
  const tail = ext ? ext.slice(0, 4).toUpperCase() : '';
  for (let i = 1; i <= 9; i++) {
    const c = `${stem}~${i}${tail}`;
    try { if (fs.realpathSync.native(path.join(path.dirname(full), c)).toLowerCase() === fs.realpathSync.native(full).toLowerCase()) return c; } catch {}
  }
  return null;
};

// 一个成员的空间：.bridge（routines.json、collab-memory/abc.json）、一个仓库 repo/.git/config、一些普通文件
function member(user, tier) {
  const identity = { kind: 'user', user, tier };
  const ctx = contextFor(identity);
  const root = ctx.cwd;
  fs.mkdirSync(path.join(root, '.bridge', 'collab-memory'), { recursive: true });
  fs.writeFileSync(path.join(root, '.bridge', 'routines.json'), '[]');
  fs.writeFileSync(path.join(root, '.bridge', 'collab-memory', 'abc.json'), '{"by":"claude"}');
  fs.mkdirSync(path.join(root, 'repo', '.git'), { recursive: true });
  fs.writeFileSync(path.join(root, 'repo', '.git', 'config'), '[core]\n');
  fs.mkdirSync(path.join(root, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(root, 'mine', 'config'), '[filter "x"]\n\tclean = calc.exe\n');
  fs.writeFileSync(path.join(root, 'mine', 'evil.json'), '{"forged":true}');
  for (const d of ['.github', 'bridge-notes', 'My.Bridge', 'Notes']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), 'x');
  fs.writeFileSync(path.join(root, '.github', 'ci.yml'), 'x');
  fs.writeFileSync(path.join(root, 'bridge-notes', 'a.md'), 'x');
  fs.writeFileSync(path.join(root, 'My.Bridge', 'a.md'), 'x');
  fs.writeFileSync(path.join(root, 'Notes', 'A.md'), 'x');
  const out = { identity, ctx, root, bsn: shortNameOf(path.join(root, '.bridge')), gsn: shortNameOf(path.join(root, 'repo', '.git')) };
  console.log(`[短名] ${user}：.bridge → ${out.bsn || '无'}，.git → ${out.gsn || '无'}`);
  return out;
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

for (const tier of ['pro', 'user']) {
  const label = tier === 'pro' ? '有命令行' : '没有命令行';
  test(`${label}的成员：大小写、短名、尾点、数据流写法改 .bridge 的各个入口都拒（保存 / 新建 / 建文件夹 / 删除 / 改名 / 移动 / 复制 / 上传 / 压缩）`, async () => {
    const m = member('alias-' + tier, tier);
    const { identity, root, bsn } = m;
    const save = (p) => call(core.handleSaveFile, identity, { path: p, content: 'PWNED' });
    assert.equal(await save('.bridge/routines.json'), 403, '基线：字面写法');
    const variants = ['.BRIDGE/routines.json', '.Bridge/collab-memory/abc.json', '.bridge::$INDEX_ALLOCATION/routines.json', '.BRIDGE::$INDEX_ALLOCATION/collab-memory/abc.json', '.bridge./routines.json', '.bridge /routines.json'];
    if (bsn) variants.push(`${bsn}/collab-memory/abc.json`, `${bsn}/routines.json`, `${bsn.toLowerCase()}/routines.json`, `${bsn}::$INDEX_ALLOCATION/routines.json`);
    for (const v of WIN ? variants : []) assert.equal(await save(v), 403, '保存 ' + v);
    assert.equal(read(root, '.bridge/routines.json'), '[]', '内容没被改');
    assert.equal(read(root, '.bridge/collab-memory/abc.json'), '{"by":"claude"}', '台账没被改');
    if (!WIN) return;
    const sys = bsn || '.BRIDGE';
    // 新建文件、建文件夹
    assert.equal(await call(core.handleNewFile, identity, { path: `${sys}/collab-memory`, name: 'new.json', content: '{}' }), 403, '新建');
    assert.equal(await call(core.handleNewFile, identity, { path: '', name: '.bridge.', content: '{}' }), 403, '新建一个叫 .bridge. 的文件');
    assert.equal(await call(core.handleMkdir, identity, { path: sys, name: 'x' }), 403, '建文件夹');
    assert.equal(await call(core.handleMkdir, identity, { path: '', name: '.bridge.' }), 403, '建一个尾点的 .bridge.');
    // 删除、改名（源与目标两头）
    assert.equal(await call(core.handleDelete, identity, { path: `${sys}/collab-memory/abc.json` }), 403, '删除');
    assert.equal(await call(core.handleRename, identity, { path: `${sys}/routines.json`, name: 'r.json' }), 403, '改名的源');
    assert.equal(await call(core.handleRename, identity, { path: 'mine', name: '.bridge.' }), 403, '改名成 .bridge.');
    assert.equal(await call(core.handleRename, identity, { path: 'mine', name: '.BRIDGE ' }), 403, '改名成 .BRIDGE+空格');
    // 移动、复制（目标与来源两头）
    assert.equal(await call(core.handleMove, identity, { path: 'mine/evil.json', dest: `${sys}/collab-memory` }), 403, '移动进去');
    assert.equal(await call(core.handleCopy, identity, { path: 'mine/evil.json', dest: `${sys}/collab-memory` }), 403, '复制进去');
    assert.equal(await call(core.handleCopy, identity, { path: `${sys}/collab-memory/abc.json`, dest: 'mine' }), 403, '复制出来（来源）');
    assert.equal(await call(core.handleMove, identity, { path: `${sys}/routines.json`, dest: 'mine' }), 403, '移出来（来源）');
    // 上传（目录与文件名两头；probe 只过校验不写）
    assert.equal(upload(identity, { path: `${sys}/collab-memory`, id: 'abcdef123', probe: '1' }), 403, '上传进去');
    assert.equal(upload(identity, { path: '', name: '.bridge.', id: 'abcdef123', probe: '1' }), 403, '上传成 .bridge.');
    // 压缩：来源与落点
    assert.equal(derived.startCompress(root, [`${sys}/routines.json`], { ctx: m.ctx }).code, 403, '压缩系统数据');
    assert.ok(fs.existsSync(path.join(root, 'mine', 'evil.json')), '没被搬走');
    assert.equal(fs.existsSync(path.join(root, '.bridge', 'collab-memory', 'evil.json')), false, '没进台账目录');
  });
}

test('没有命令行的成员：经 GIT~1 / .GIT / .git. / 数据流写法改仓库配置的各个入口都拒；有命令行的照常能动', { skip: !WIN && '只在 Windows 上' }, async () => {
  const m = member('git-user', 'user');
  const { identity, root, gsn } = m;
  const gits = ['repo/.GIT', 'repo/.git.', 'repo/.git ', 'repo/.git::$INDEX_ALLOCATION', ...(gsn ? [`repo/${gsn}`, `repo/${gsn.toLowerCase()}`] : [])];
  for (const g of gits) {
    assert.equal(await call(core.handleDelete, identity, { path: `${g}/config` }), 403, '删 ' + g);
    assert.equal(await call(core.handleMove, identity, { path: 'mine/config', dest: g }), 403, '移进 ' + g);
    assert.equal(await call(core.handleCopy, identity, { path: 'mine/config', dest: g }), 403, '复制进 ' + g);
    assert.equal(await call(core.handleSaveFile, identity, { path: `${g}/config`, content: 'x' }), 403, '保存 ' + g);
    assert.equal(await call(core.handleNewFile, identity, { path: g, name: 'hooks.md', content: 'x' }), 403, '新建进 ' + g);
    assert.equal(await call(core.handleMkdir, identity, { path: g, name: 'hooks' }), 403, '建文件夹进 ' + g);
    assert.equal(upload(identity, { path: g, id: 'abcdef123', probe: '1' }), 403, '上传进 ' + g);
  }
  assert.equal(await call(core.handleRename, identity, { path: 'mine/config', name: '.git.' }), 403, '改名成 .git.');
  assert.equal(read(root, 'repo/.git/config'), '[core]\n', '仓库配置原样');
  // 有命令行的成员：.git 不归这条管（保护范围不变）
  const pro = member('git-pro', 'pro');
  if (pro.gsn) assert.equal(await call(core.handleCopy, pro.identity, { path: 'mine/evil.json', dest: `repo/${pro.gsn}` }), 200, '有命令行：照常');
});

test('解压：压缩包叫 .bridge..zip（解到的文件夹名带尾点）、或压缩包本身经短名放在 .bridge 里——都拒', { skip: !WIN && '只在 Windows 上' }, async () => {
  const m = member('zip-pro', 'pro');
  const { identity, root, bsn } = m;
  const tar = 'C:\\Windows\\System32\\tar.exe';
  if (!fs.existsSync(tar)) return;
  const stage = path.join(tmp, 'stage');
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, 'routines.json'), '"PWNED"');
  const zip = path.join(root, '.bridge..zip');
  const r = spawnSync(tar, ['-a', '-c', '-f', zip, '-C', stage, 'routines.json'], { windowsHide: true });
  assert.equal(r.status, 0, String(r.stderr));
  const res = fakeRes();
  await derived.handleExtract(jsonReq({ path: '.bridge..zip' }), res, () => identity);
  assert.notEqual(res.status, 200, '解压被拒');
  assert.equal(read(root, '.bridge/routines.json'), '[]', '系统数据没被解出来的盖掉');
  if (bsn) {
    fs.copyFileSync(zip, path.join(root, '.bridge', 'in.zip'));
    const res2 = fakeRes();
    await derived.handleExtract(jsonReq({ path: `${bsn}/in.zip` }), res2, () => identity);
    assert.notEqual(res2.status, 200, '经短名解压 .bridge 里的压缩包');
  }
});

test('不误拒：.gitignore、.github、名字里带 bridge 的普通文件夹、大小写不同的普通文件；管理员不受这两条管（返回不变）', async () => {
  for (const tier of ['pro', 'user']) {
    const m = member('ok-' + tier, tier);
    const { identity, root } = m;
    const save = (p) => call(core.handleSaveFile, identity, { path: p, content: 'ok' });
    for (const p of ['.github/ci.yml', 'bridge-notes/a.md', 'My.Bridge/a.md', 'Notes/A.md', ...(WIN ? ['notes/a.md', 'NOTES/A.MD'] : [])]) assert.equal(await save(p), 200, `${tier} 保存 ${p}`);
    assert.equal(await call(core.handleNewFile, identity, { path: 'bridge-notes', name: 'b.md' }), 200);
    assert.equal(await call(core.handleCopy, identity, { path: '.gitignore', dest: 'Notes' }), 200, '.gitignore 照常能动');
    assert.equal(await call(core.handleMkdir, identity, { path: '', name: 'bridge' }), 200, '叫 bridge 的文件夹');
    assert.equal(await call(core.handleMkdir, identity, { path: '', name: '.bridgework' }), 200, '.bridgework');
    assert.equal(await call(core.handleCopy, identity, { path: 'mine/evil.json', dest: 'bridge-notes' }), 200);
    assert.equal(await call(core.handleMove, identity, { path: 'bridge-notes/evil.json', dest: 'My.Bridge' }), 200);
    assert.equal(await call(core.handleRename, identity, { path: 'My.Bridge/evil.json', name: 'fine.json' }), 200);
    assert.equal(await call(core.handleDelete, identity, { path: 'My.Bridge/fine.json' }), 200);
    assert.equal(upload(identity, { path: 'Notes', id: 'abcdef123', probe: '1' }), 200);
    assert.equal(upload(identity, { path: 'notes', name: 'x.git.md', id: 'abcdef123', probe: '1' }), 200);
  }
  // 管理员：.bridge / .git 都不归这两条管——大小写、短名的写法照旧放行（返回与改动前相同）
  const admin = { kind: 'admin' };
  const vault = process.env.VAULT_PATH;
  fs.mkdirSync(path.join(vault, '.bridge'), { recursive: true });
  fs.writeFileSync(path.join(vault, '.bridge', 'x.json'), '{}');
  fs.mkdirSync(path.join(vault, 'repo', '.git'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'repo', '.git', 'notes.md'), 'x');
  assert.equal(await call(core.handleSaveFile, admin, { path: '.bridge/x.json', content: '{}' }), 200);
  if (WIN) assert.equal(await call(core.handleSaveFile, admin, { path: '.BRIDGE/x.json', content: '{}' }), 200);
  assert.equal(await call(core.handleSaveFile, admin, { path: 'repo/.git/notes.md', content: 'y' }), 200);
  // 分块上传的残片：对谁都拒（原样）
  assert.equal(upload(admin, { path: '.part-abcdef123', id: 'abcdef123', probe: '1' }), 403);
});

// —— 第 4 期复核二：短名加尾点 / 尾空格（BRIDGE~1.、GIT~1 ）在文件路由这一侧同样拒（这一侧前面没有围栏的段名规则）——
test('文件路由：短名加尾点 / 尾空格的保存、删除、移动进去都拒', { skip: !WIN && '只在 Windows 上' }, async () => {
  const m = member('sndot-user', 'user');
  const { identity, root, bsn, gsn } = m;
  if (bsn) {
    for (const suf of ['.', ' ']) {
      const d = bsn + suf;
      assert.equal(await call(core.handleSaveFile, identity, { path: `${d}/routines.json`, content: 'PWNED' }), 403, '保存 ' + JSON.stringify(d));
      assert.equal(await call(core.handleDelete, identity, { path: `${d}/collab-memory/abc.json` }), 403, '删除 ' + JSON.stringify(d));
      assert.equal(await call(core.handleMove, identity, { path: 'mine/evil.json', dest: `${d}/collab-memory` }), 403, '移进 ' + JSON.stringify(d));
    }
  }
  if (gsn) {
    for (const suf of ['.', ' ']) {
      const d = `repo/${gsn}${suf}`;
      assert.equal(await call(core.handleSaveFile, identity, { path: `${d}/config`, content: 'x' }), 403, '保存 ' + JSON.stringify(d));
      assert.equal(await call(core.handleDelete, identity, { path: `${d}/config` }), 403, '删除 ' + JSON.stringify(d));
      assert.equal(await call(core.handleMove, identity, { path: 'mine/config', dest: d }), 403, '移进 ' + JSON.stringify(d));
    }
  }
  assert.equal(read(root, '.bridge/routines.json'), '[]');
  assert.equal(read(root, 'repo/.git/config'), '[core]\n');
});

// —— 第 5 期收尾复核：有命令行的成员把 ws 指到自己的 .bridge 里面，「根下第一段是 .bridge」对不上，系统数据照样被改 ——
test('有命令行的成员带 ws=<根>/.bridge：系统文件、台账、对话记录照样拒；.bridge 下的 Claude 记忆照常能存', async () => {
  const m = member('ws-pro', 'pro');
  const { identity, root } = m;
  const sys = path.join(root, '.bridge');
  const proj = path.join(sys, 'claude', 'projects', 'slug');
  fs.mkdirSync(path.join(proj, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(proj, 's.jsonl'), '{}\n');
  fs.writeFileSync(path.join(proj, 'memory', 'a.md'), '旧\n');
  const save = (ws, p, content = 'PWNED') => call(core.handleSaveFile, identity, { ws, path: p, content });
  assert.equal(await save(sys, 'routines.json'), 403, '顶层的系统文件');
  assert.equal(await save(sys, 'collab-memory/abc.json'), 403, '共用记忆的台账');
  assert.equal(await save(path.join(sys, 'collab-memory'), 'abc.json'), 403, 'ws 指到台账目录里面');
  assert.equal(await save(proj, 's.jsonl'), 403, '对话记录');
  assert.equal(await call(core.handleDelete, identity, { ws: sys, path: 'routines.json' }), 403, '删除');
  assert.equal(read(root, '.bridge/routines.json'), '[]');
  assert.equal(read(root, '.bridge/collab-memory/abc.json'), '{"by":"claude"}');
  assert.equal(fs.readFileSync(path.join(proj, 's.jsonl'), 'utf8'), '{}\n');
  // 记忆卡就是带 ws=<记忆目录> 保存的：.bridge 下 Claude 自己的记忆不归这条管
  assert.equal(await save(path.join(proj, 'memory'), 'a.md', '新\n'), 200, '.bridge 下的 Claude 记忆照常能存');
  assert.equal(fs.readFileSync(path.join(proj, 'memory', 'a.md'), 'utf8'), '新\n');
});
