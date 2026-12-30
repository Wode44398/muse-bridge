import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataRoot = mkdtempSync(path.join(os.tmpdir(), 'cx-art-data-'));
const vaultDir = mkdtempSync(path.join(os.tmpdir(), 'cx-art-vault-'));
writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({
  port: 18993,
  token: 'codex-artifact-test-token-012345',
  vaultPath: vaultDir,
}, null, 2));
process.env.BRIDGE_DATA_ROOT = dataRoot;
process.env.VAULT_PATH = vaultDir;
process.env.BRIDGE_NO_AUTH = '1';
process.env.BRIDGE_MODULES_SKIP = 'studio,agy,dimensio';

const { loadModules } = await import('@bridge/core/modules/registry.mjs');
await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerCodexHistoryRoutes } = await import('./codex.mjs');
const codexHist = await import('../codex-history.mjs');
const codexProjects = await import('../codex-projects.mjs');
const { contextFor } = await import('@bridge/core/runtime/identity.mjs');

async function startServer() {
  const router = createRouter();
  registerCodexHistoryRoutes(router, { authOk: () => true, identify: () => ({ kind: 'admin' }) });
  const server = http.createServer((req, res) => router.dispatch(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

test('/api/codex/artifact：支持相对路径按项目根解析，并守住越界与缺失', async (t) => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'cx-art-work-'));
  const outside = mkdtempSync(path.join(os.tmpdir(), 'cx-art-out-'));
  const { server, base } = await startServer();
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
    rmSync(work, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    rmSync(vaultDir, { recursive: true, force: true });
    rmSync(dataRoot, { recursive: true, force: true });
  });

  const ctx = contextFor({ kind: 'admin' });
  const proj = codexProjects.createProject(ctx.codexProjects, ctx, { path: work, name: 'scene2' });
  const sid = '01a2879a-1f9e-7390-9a0e-f4e7b40c424e';
  codexHist.ensureConversation(sid, ctx.codexHist, { projectId: proj.id, projectName: proj.name });

  const rel = 'step2/hero/key18/sample.mp4';
  const target = path.join(work, ...rel.split('/'));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, '0123456789abcdef');

  mkdirSync(ctx.uploads, { recursive: true });
  writeFileSync(path.join(ctx.uploads, 'up.txt'), 'upload-ok');

  const outsideFile = path.join(outside, 'secret.txt');
  writeFileSync(outsideFile, 'nope');

  await t.test('无项目的相对路径按各自目录解析，不允许翻到另一条对话的目录', async () => {
    const chat = '01a2879a-1f9e-7390-9a0e-f4e7b40c424f';
    codexHist.ensureConversation(chat, ctx.codexHist, { projectId:'projectless', workspacePath:outside });
    const url = base + '/api/codex/artifact?id=' + chat + '&path=';
    assert.equal(await (await fetch(url + 'secret.txt')).text(), 'nope');
    assert.equal((await fetch(url + encodeURIComponent(path.relative(outside, target)))).status, 403);
  });

  // 1) 相对路径 + Range → 206
  const rRel = await fetch(`${base}/api/codex/artifact?id=${sid}&path=${encodeURIComponent(rel)}`, {
    headers: { Range: 'bytes=0-3' },
  });
  assert.equal(rRel.status, 206);
  assert.equal(await rRel.text(), '0123');

  const artifact = base + '/api/codex/artifact?id=' + sid + '&path=';
  const broken = await fetch(artifact + encodeURIComponent(rel) + '&thumb=1');
  assert.equal(broken.status, 404);
  assert.notEqual(await broken.text(), '0123456789abcdef');

  await t.test('视频封面支持极短片、上传目录和同名覆盖后的缓存校验', async t => {
    if (spawnSync('ffmpeg', ['-version']).error) return t.skip('未安装 ffmpeg');
    const clip = path.join(ctx.uploads, '短片 #1.mp4');
    const render = color => {
      const result = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
        'color=c=' + color + ':s=640x360:r=25', '-frames:v', '1', '-c:v', 'mpeg4', clip]);
      assert.equal(result.status, 0, result.stderr.toString());
    };
    render('red');
    const url = base + '/api/codex/artifact?path=' + encodeURIComponent(clip) + '&thumb=1';
    const first = await fetch(url);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'image/webp');
    const bytes = Buffer.from(await first.arrayBuffer());
    const sharp = (await import('sharp')).default;
    assert.equal((await sharp(bytes).metadata()).width, 320);
    const headers = { 'If-None-Match': first.headers.get('etag') };
    assert.equal((await fetch(url, { headers })).status, 304);
    render('blue');
    const fresh = await fetch(url, { headers });
    assert.equal(fresh.status, 200);
    assert.notDeepEqual(Buffer.from(await fresh.arrayBuffer()), bytes);
    const grid = await fetch(artifact + encodeURIComponent(clip) + '&thumb=grid');
    assert.equal((await sharp(Buffer.from(await grid.arrayBuffer())).metadata()).width, 640);
  });

  await t.test('回答正文里相对路径的图片：preview 档回缩小的 webp，做不出来回原图', async () => {
    const sharp = (await import('sharp')).default;
    writeFileSync(path.join(work, 'Compare.png'), await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'red' } }).png().toBuffer());
    const shown = await fetch(artifact + 'Compare.png&thumb=preview');
    assert.equal(shown.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await shown.arrayBuffer())).metadata()).width, 1280);
    const small = await fetch(artifact + 'Compare.png&thumb=grid');
    assert.equal(small.headers.get('content-type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await small.arrayBuffer())).metadata()).width, 640);
    for (const name of ['bad.png', 'move.gif']) {
      writeFileSync(path.join(work, name), 'raw');
      assert.equal(await (await fetch(artifact + name + '&thumb=preview')).text(), 'raw');
    }
  });

  // 2) 绝对路径照常 → 200
  const rAbs = await fetch(`${base}/api/codex/artifact?id=${sid}&path=${encodeURIComponent(target)}`);
  assert.equal(rAbs.status, 200);
  assert.equal(await rAbs.text(), '0123456789abcdef');

  // 管理员线程看过的项目外图片（绝对路径）→ 200；不带会话的请求照旧只给上传目录。成员的越界由 moved-images.test.mjs 守着
  const shot = path.join(outside, 'Motion.png');
  writeFileSync(shot, 'png');
  assert.equal(await (await fetch(artifact + encodeURIComponent(shot))).text(), 'png');
  assert.equal((await fetch(`${base}/api/codex/artifact?path=${encodeURIComponent(shot)}`)).status, 403);

  // 项目外的网页只挂它所在的目录，页面里写多少层 ../ 都抬不上去
  const page = path.join(outside, 'deep', 'page.html');
  mkdirSync(path.dirname(page), { recursive: true });
  writeFileSync(page, '<img src="../../../../x.png">');
  const { url: mounted } = await (await fetch(artifact + encodeURIComponent(page) + '&site=1')).json();
  assert.match(mounted, /^\/api\/hv\/[^/]+\/page\.html$/);

  await t.test('locate=1：说出文件落在工作区的哪里，取不到的照样不给', async () => {
    const locate = async (p) => { const r = await fetch(artifact + encodeURIComponent(p) + '&locate=1'); return r.status === 200 ? (await r.json()).nav : r.status; };
    const root = realpathSync(work);
    assert.deepEqual(await locate(rel), { ws: root, rel: 'step2/hero/key18', open: 'sample.mp4' }, '项目里的以项目为根');
    assert.deepEqual(await locate(path.dirname(target)), { ws: root, rel: 'step2/hero/key18' }, '文件夹停在它自己');
    writeFileSync(path.join(vaultDir, 'note.md'), '#');
    assert.deepEqual(await locate(path.join(vaultDir, 'note.md')), { ws: ctx.cwd, rel: '', open: 'note.md' }, '工作空间里的以工作空间为根');
    assert.deepEqual(await locate(outsideFile), { ws: realpathSync(outside), rel: '', open: 'secret.txt' }, '再外面的以所在文件夹为根');
    assert.equal(await locate(path.relative(work, outsideFile)), 403);
    assert.equal(await locate('step2/missing.mp4'), 404);
  });

  // 3) 相对路径越界 → 403
  const trav = path.relative(work, outsideFile);
  const rTrav = await fetch(`${base}/api/codex/artifact?id=${sid}&path=${encodeURIComponent(trav)}`);
  assert.equal(rTrav.status, 403);

  // 4) 不存在的文件 / 不存在的会话 → 404
  const rMiss = await fetch(`${base}/api/codex/artifact?id=${sid}&path=${encodeURIComponent('step2/missing.mp4')}`);
  assert.equal(rMiss.status, 404);
  const rBadId = await fetch(`${base}/api/codex/artifact?id=01a2879a-0000-0000-0000-000000000000&path=${encodeURIComponent(rel)}`);
  assert.equal(rBadId.status, 404);

  // 5) 不传 id，相对路径命中 uploads → 200
  const rUp = await fetch(`${base}/api/codex/artifact?path=up.txt`);
  assert.equal(rUp.status, 200);
  assert.equal(await rUp.text(), 'upload-ok');

  // 6) 相对路径命中本仓库某真实文件但不在项目根/uploads 内 → 不回落到进程 cwd（绝不能 200）
  const rCwd = await fetch(`${base}/api/codex/artifact?path=package.json`);
  assert.notEqual(rCwd.status, 200);
});
