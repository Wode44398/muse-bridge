// 成员能改的清单、侧车、设置文件，不能让他删写到自己目录之外，也不能借它们在服务器上执行命令
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'member-paths-')); after(() => rmSync(root, { recursive: true, force: true }));
process.env.BRIDGE_DATA_ROOT = path.join(root, 'data'); mkdirSync(process.env.BRIDGE_DATA_ROOT);
process.env.VAULT_PATH = path.join(root, 'users', 'u1'); mkdirSync(process.env.VAULT_PATH, { recursive: true });
const { VAULT, WALLPAPER_DIR } = await import('./config/index.mjs');
const { registerWallpaperRoutes } = await import('./routes/wallpapers.mjs');
const media = await import('./vertex-media.mjs');
const { rewindOptions } = await import('./agents/claude-rewind.mjs');
const { installCoreResolver } = await import('./modules/core-resolve.mjs'); installCoreResolver();   // 直接 node --test 也找得到 @bridge/core
assert.ok(path.resolve(VAULT).startsWith(path.resolve(root)), '测试没有落在临时目录里：' + VAULT);

const wp = path.join(VAULT, WALLPAPER_DIR), sys = path.join(root, 'users', '_system'); mkdirSync(wp, { recursive: true }); mkdirSync(sys);
const secret = path.join(sys, 'users.json'), index = path.join(wp, 'index.json');
const routes = {};
registerWallpaperRoutes({ on: (m, p, fn) => { routes[p] = fn; } }, { identify: () => ({ kind: 'admin', user: null }) });
async function call(p, body = '', query = '') {
  const res = Object.assign(new Writable({ write(c, e, cb) { res.body += c; cb(); } }), { body: '', status: 0, writeHead(s) { this.status = s; } });
  const done = new Promise((r) => { res.on('finish', r); });
  routes[p](Object.assign(Readable.from([Buffer.from(body)]), { headers: {}, method: 'POST', url: p + query }), res, new URL('http://x' + p + query));
  await done;
  return { status: res.status, json: (() => { try { return JSON.parse(res.body); } catch { return null; } })() };
}
const list = (...items) => writeFileSync(index, JSON.stringify({ items }));

test('壁纸清单里手写的 ../：删不到、也写不到自己目录之外', async () => {
  const up = '../../_system/';
  for (const it of [{ id: up + 'users', ext: 'json' }, { id: 'up-a', ext: 'x/../' + '../' + up + 'users.json' }, { id: 'up-b', ext: 'jpg', hasDepth: true, depthExt: 'x/../' + '../' + up + 'users.json' }]) {
    writeFileSync(secret, '{}'); mkdirSync(path.join(wp, 'up-a.x'), { recursive: true }); mkdirSync(path.join(wp, 'up-b.depth.x'), { recursive: true });
    list(it);
    assert.equal((await call('/api/wallpaper/delete', JSON.stringify({ id: it.id }))).status, 404, JSON.stringify(it));
    assert.ok(existsSync(secret), JSON.stringify(it));
  }
  list({ id: up + 'evil', ext: 'jpg' });
  assert.equal((await call('/api/wallpaper/depth', 'PNG', '?name=a.png&id=' + encodeURIComponent(up + 'evil'))).status, 404);
  assert.deepEqual(readdirSync(sys), ['users.json']);
});

test('正常的壁纸照旧：上传、附深度图、换格式、列出、删除；坏条目不连累好的', async () => {
  list({ id: '../x', ext: 'jpg' }, null, { id: 7, ext: 'jpg' });
  const { json } = await call('/api/wallpaper/upload', 'JPG', '?name=' + encodeURIComponent('山.JPG')); assert.equal(json.ok, true);
  const id = json.item.id;
  for (const n of ['d.png', 'd.webp']) assert.equal((await call('/api/wallpaper/depth', 'D', `?id=${id}&name=${n}`)).json.ok, true);
  assert.deepEqual(readdirSync(wp).filter((f) => f.startsWith(id)).sort(), [id + '.depth.webp', id + '.jpg']);
  assert.deepEqual((await call('/api/wallpaper/list')).json.items.map((x) => x.id), [id]);
  assert.equal((await call('/api/wallpaper/delete', JSON.stringify({ id }))).json.ok, true);
  assert.deepEqual(readdirSync(wp).filter((f) => f.startsWith(id)), []);
});

test('媒体侧车里手写的 ext：删作品时删不到目录之外，正常的照删', () => {
  const dir = path.join(VAULT, '.bridge', 'media'), bad = randomUUID(), good = randomUUID(); mkdirSync(path.join(dir, bad + '.x'), { recursive: true });
  writeFileSync(secret, '{}');
  writeFileSync(path.join(dir, bad + '.json'), JSON.stringify({ id: bad, ext: 'x/../../../../_system/users.json' }));
  assert.equal(path.resolve(media.mediaPath(bad, 'x/../../../../_system/users.json', dir)), path.resolve(secret), '这条测试的路径要真能指到外面');
  assert.equal(media.remove(bad, dir), true); assert.ok(existsSync(secret)); assert.ok(!existsSync(path.join(dir, bad + '.json')));
  writeFileSync(path.join(dir, good + '.png'), 'x'); writeFileSync(path.join(dir, good + '.json'), JSON.stringify({ id: good, ext: 'png' }));
  assert.equal(media.remove(good, dir), true); assert.ok(!existsSync(path.join(dir, good + '.png')));
});

test('侧车冒充另一件作品、扩展名带路径：另存写不到目录之外，读也读不到', async () => {
  const { saveAsset } = await import('../modules/studio/server/assets.mjs');
  const dir = path.join(VAULT, '.bridge', 'media'), A = randomUUID(), B = randomUUID(), other = path.join(root, 'users', 'u2', '.claude'); mkdirSync(other, { recursive: true }); mkdirSync(path.join(VAULT, 'x'), { recursive: true });
  writeFileSync(path.join(dir, B + '.png'), '{"hooks":{}}'); writeFileSync(path.join(dir, B + '.json'), JSON.stringify({ id: B, kind: 'image', ext: 'png' }));
  const ctx = { cwd: VAULT, media: dir };
  for (const ext of ['x/../../u2/.claude/settings.json', '/../../u2/.claude/settings.json', '../../u2/.claude/settings.json']) {
    writeFileSync(path.join(dir, A + '.json'), JSON.stringify({ id: B, kind: 'image', ext, created: 1 }));
    for (const name of [undefined, 'x']) { try { saveAsset(ctx, A, { dir: '.', name }); } catch (e) { assert.equal(e.status, 404); } }
    assert.deepEqual(readdirSync(other), [], ext);
    assert.equal(media.get(A, dir).id, A); assert.equal(media.get(A, dir).ext, undefined);
    assert.ok(media.listRecords(dir).every((r) => !/[\\/.]/.test(String(r.ext || ''))));
  }
  const { wsPath } = saveAsset(ctx, B, { dir: '另存', name: '图' });
  assert.equal(wsPath, '另存/图.png'); assert.ok(existsSync(path.join(VAULT, wsPath)));
});

test('坏侧车只丢它自己：图像会话、作品列表照常打开', () => {
  const dir = path.join(root, 'bad-media'), ok = randomUUID(); mkdirSync(dir);
  writeFileSync(path.join(dir, ok + '.png'), 'x'); writeFileSync(path.join(dir, ok + '.json'), JSON.stringify({ kind: 'image', ext: 'png', prompt: '山', created: 5 }));
  for (const bad of ['null', '[]', '7', '"x"', '{', '{"kind":"image","ext":"png","created":{"toString":1},"prompt":{"toString":1},"model":{"toString":1,"valueOf":1}}']) {
    const id = randomUUID(); writeFileSync(path.join(dir, id + '.png'), 'x'); writeFileSync(path.join(dir, id + '.json'), bad);
  }
  assert.ok(media.listImageChats(dir).some((c) => c.id === ok && c.title === '山'));
  assert.equal(media.loadImageChat(ok, dir).turns[0].imageId, ok);
  assert.ok(media.list('image', dir).some((r) => r.id === ok));
  assert.ok(media.listRecords(dir).every((r) => Number.isFinite(r.created) && ['prompt', 'model'].every((k) => r[k] === undefined || typeof r[k] === 'string')));
  assert.equal(media.removeImageChat(ok, dir), true); assert.ok(!existsSync(path.join(dir, ok + '.png')));
});

test('回滚文件起的 CLI：成员的不读目录里的设置（那里能写钩子），管理员照旧', () => {
  const base = { sessionId: 's', cwd: VAULT, engineEnv: {}, abort: new AbortController() };
  assert.deepEqual(rewindOptions({ ...base, ctx: { sandbox: true } }).settingSources, []);
  assert.ok(!('settingSources' in rewindOptions({ ...base, ctx: { sandbox: false } })));
  assert.ok(readFileSync(new URL('./agents/claude-rewind.mjs', import.meta.url), 'utf8').includes('options: rewindOptions('));
});
