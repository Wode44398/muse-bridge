// 真的 Codex 程序走成员这一套（BRIDGE_CODEX_IT=1 才跑，不花额度、不联网）：占位登录它认不认、门上被拒它怎么收场、会话记录搬到
// 别的账号以后续不续得上、它还想连哪些地方。只有「进沙箱」那一步换成直接起；登录文件在沙箱里是一条链接，这里直接放进目录。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { addKey, addLogin, answer, chat, ctxOf, every, idOf, lend, loginDoc, memberDir, own, prefer, reset, seen, sse, useProgram, users, whoOf } from '../testing/member-harness.mjs';

const { appServerCommand } = await import('../runtime/binary.mjs');
const { threadAccount } = await import('../ownership.mjs');
const { getLiveGens } = await import('@bridge/core/runtime/gen.mjs');
const skip = process.env.BRIDGE_CODEX_IT === '1' && appServerCommand() ? false : '要 BRIDGE_CODEX_IT=1 和本机的 Codex 程序';

// 只记不通的代理：看它还想连谁，也保证一个字节都出不去
const outside = [];
const proxy = http.createServer((req, res) => { outside.push(req.url); res.writeHead(403); res.end(); });
proxy.on('connect', (req, socket) => { outside.push(req.url); socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'); });
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
proxy.unref();
const via = `http://127.0.0.1:${proxy.address().port}`;
useProgram((seat, auth) => {
  copyFileSync(auth, path.join(seat.home, 'auth.json'));
  return { ...appServerCommand(), env: { USERPROFILE: seat.home, HOME: seat.home, TEMP: process.env.TEMP, TMP: process.env.TMP, HTTPS_PROXY: via, HTTP_PROXY: via, NO_PROXY: '127.0.0.1,localhost' } };
});
beforeEach(async () => { await reset(); outside.length = 0; });

test('服务器的账号：占位登录它认，请求全从门走，凭据换成真的；搬到自己的 API Key 账号以后接着聊', { skip, timeout: 60_000 }, async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt', plan: 'plus' });
  const ctx = ctxOf('alice'), spent = users.usageWindow(idOf('alice')).today.tokens;
  const r = await chat(ctx, '第一句');
  assert.equal(r.text, '好', r.error);
  const calls = seen.filter((s) => s.method === 'POST');
  assert.deepEqual([calls.length, calls[0].url, whoOf(calls[0].token), calls[0].workspace], [1, '/responses', 'host', 'ws-host']);
  assert.equal(users.usageWindow(idOf('alice')).today.tokens - spent, 110);
  assert.deepEqual(outside, [], '一个外面的地址都没碰');
  assert.doesNotMatch(every(memberDir(idOf('alice'))), /refresh-host/);

  const key = addKey('alice', 'sk-alice-own-key-0001');
  prefer('alice', { source: 'own' });
  // 自己的 Key 直连官方：这里出不去，看得到它要去哪就停下，不等它一遍遍重试
  const job = chat(ctx, '第二句', r.sid);
  for (let i = 0; i < 400 && !outside.includes('api.openai.com:443'); i++) await new Promise((x) => setTimeout(x, 25));
  await new Promise((x) => setTimeout(x, 1500));   // 它先去预连，过一会儿才把这句话记下来
  for (const g of getLiveGens('codex:' + ctx.key)) g.abort.abort();
  const next = await job;
  assert.deepEqual([threadAccount(r.sid), next.switched.length], [key, 1]);
  assert.ok(outside.includes('api.openai.com:443'), String(outside));
  assert.equal(seen.filter((s) => s.method === 'POST').length, 1, '没有从门走');
  prefer('alice', { source: 'shared' });
  answer.with = (q) => (q.method === 'POST' ? { body: sse('接上了') } : null);
  const back = await chat(ctx, '第三句', r.sid);
  assert.equal(back.text, '接上了', back.error);
  const { zstdDecompressSync } = await import('node:zlib');
  const last = seen.findLast((s) => s.method === 'POST'), sent = (last.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(last.body) : last.body).toString('utf8');
  const said = JSON.parse(sent).input.filter((x) => x.role === 'user').flatMap((x) => x.content.map((c) => c.text)).filter((x) => /^第.句/.test(x));
  assert.deepEqual(said, ['第一句', '第二句', '第三句'], '搬了两次，前面聊的都在');
});

test('门上不给：当场收场并说出原因，不重试、不去官方续期；上游说额度用尽，原样报', { skip, timeout: 60_000 }, async () => {
  lend('cx-chat', loginDoc('host'), { kind: 'chatgpt' });
  const ctx = ctxOf('alice'), r = await chat(ctx, '你好');
  assert.equal(r.text, '好', r.error);
  answer.with = (q) => (q.method === 'POST' ? { status: 429, body: JSON.stringify({ error: { type: 'usage_limit_reached', message: 'limit', resets_at: 4102444800 } }) } : null);
  const n = seen.length, t0 = Date.now(), limited = await chat(ctx, '再来', r.sid);
  assert.match(limited.error, /usage limit/i);
  assert.equal(seen.slice(n).filter((s) => s.method === 'POST').length, 1);
  const { updateAccount } = await import('../pool/accounts.mjs');
  answer.with = (q) => { if (q.method === 'POST') updateAccount('cx-chat', { shared: false }); return null; };
  await chat(ctx, '最后一次', r.sid);
  addLogin('alice', 'alice');
  prefer('alice', { source: 'shared' });
  const gone = await chat(ctx, '还在吗', r.sid);
  assert.match(gone.error, /服务器未提供 Codex 账号/);
  assert.ok(Date.now() - t0 < 20_000, '没有一遍遍重试');
  assert.ok(!outside.some((h) => h.startsWith('auth.openai.com')), String(outside));
  assert.equal(own.ownAccounts(idOf('alice'), 'codex').length, 1);
});
