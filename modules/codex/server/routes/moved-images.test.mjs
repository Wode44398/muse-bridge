// 从别的服务器迁来的成员：旧会话生成的图片放在 orphans/moved-<账号ID>，本人看得到，别人和伪造侧车的都拿不到。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'cx-moved-'))), data = path.join(root, 'data'), users = path.join(root, 'users');
const put = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); return f; };
put(path.join(data, 'config.json'), { port: 18994, token: 'codex-moved-test-token-0123456', usersRoot: users, features: { multiUser: true }, defaultsVersion: 2 });
const account = (id) => ({ id, name: id, salt: 'x', hash: 'x', created: 1, disabled: false, tier: 'pro', trustAck: 1, agents: ['claude', 'codex'] });
put(path.join(users, '_system/users.json'), { lin: account('lin'), zhou: account('zhou') });
Object.assign(process.env, { BRIDGE_DATA_ROOT: data, CODEX_HOME: path.join(root, 'codex-home'), BRIDGE_MODULES_SKIP: 'studio,agy,dimensio', CODEX_BIN: process.execPath });   // 没装 Codex 的机器上这一页是关着的；这里只读文件，不会真去跑它
delete process.env.BRIDGE_USERS_ROOT; delete process.env.BRIDGE_SYSTEM_DIR;

const his = '01a2879a-1f9e-7390-9a0e-f4e7b40c4001', theirs = '01a2879a-1f9e-7390-9a0e-f4e7b40c4002', switched = '01a2879a-1f9e-7390-9a0e-f4e7b40c4003', at = 1;
put(path.join(data, 'codex/threads.json'), { v: 1, threads: { [his]: { owner: 'u:lin', accountId: 'moved-lin', at }, [theirs]: { owner: 'u:zhou', accountId: 'moved-zhou', at }, [switched]: { owner: 'u:lin', accountId: 'cx-shared', at } } });
put(path.join(data, 'codex/accounts.json'), { v: 1, activeId: 'local', accounts: [{ id: 'cx-shared', label: '共享', kind: 'chatgpt', shared: true }] });
const side = (who, id) => put(path.join(users, who, '.bridge/codex-history', id + '.json'), { id, title: 'x', turns: [{ role: 'user', text: '画一张' }, { role: 'assistant', text: '好' }] });
const pic = (who, id) => put(path.join(data, 'codex/orphans/moved-' + who, 'generated_images', id, 'a.png'), 'PNG-' + id);
side('lin', his); side('lin', switched); side('zhou', theirs); side('lin', theirs);   // 最后一条是伪造的：拿着别人会话的编号
const fresh = put(path.join(data, 'codex/homes/cx-shared/generated_images', switched, 'b.png'), 'PNG-new');
const pics = { [his]: pic('lin', his), [switched]: pic('lin', switched), [theirs]: pic('zhou', theirs) };

const { loadModules } = await import('@bridge/core/modules/registry.mjs'); await loadModules();
const { createRouter } = await import('@bridge/core/runtime/router.mjs');
const { registerCodexHistoryRoutes } = await import('./codex.mjs');
const router = createRouter(); registerCodexHistoryRoutes(router, { authOk: () => true, identify: (req) => ({ kind: 'user', user: req.headers['x-who'], name: req.headers['x-who'], tier: 'pro', agents: ['claude', 'codex'] }) });
const server = http.createServer((req, res) => router.dispatch(req, res)); await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
const get = async (who, url) => { const r = await fetch('http://127.0.0.1:' + server.address().port + url, { headers: { 'x-who': who } }); return { status: r.status, text: await r.text() }; };
const image = (who, id, file) => get(who, '/api/codex/artifact?id=' + id + '&path=' + encodeURIComponent(file));

test('本人看得到自己旧会话的图片，会话换过号也看得到', async () => {
  for (const id of [his, switched]) {
    const chat = JSON.parse((await get('lin', '/api/codex/session?id=' + id)).text); assert.deepEqual(chat.messages.at(-1).attachments.map((a) => a.path).sort(), (id === switched ? [fresh, pics[id]] : [pics[id]]).sort());
    assert.deepEqual(await image('lin', id, pics[id]), { status: 200, text: 'PNG-' + id });
  }
  assert.deepEqual(await image('lin', switched, fresh), { status: 200, text: 'PNG-new' }, '换号以后新画的也在');
  const where = await get('lin', '/api/codex/artifact?id=' + his + '&locate=1&path=' + encodeURIComponent(pics[his]));
  assert.equal(where.status, 200); assert.equal(JSON.parse(where.text).nav, null, '图在自己空间外面：看得到，但不给工作区一个打不开的目录');
});

test('拿着别人会话的编号、或拿自己的会话去要别人的图，都不给', async () => {
  assert.equal((await image('zhou', theirs, pics[theirs])).status, 200, '主人自己是拿得到的');
  const forged = JSON.parse((await get('lin', '/api/codex/session?id=' + theirs)).text); assert.deepEqual(forged.messages.at(-1).attachments, []);
  assert.equal((await image('lin', theirs, pics[theirs])).status, 403); assert.equal((await image('lin', his, pics[theirs])).status, 403); assert.ok((await image('zhou', his, pics[his])).status >= 400);
  assert.equal((await image('lin', his, put(path.join(root, 'elsewhere/shot.png'), 'PNG-host'))).status, 403, '管理员能看的项目外图片，成员看不到');
  if (process.platform === 'win32') assert.equal((await image('lin', his, '\\\\127.0.0.1\\cx-none\\a.png')).status, 403, '网络共享路径不去查存在（查了会是 404）');
});
