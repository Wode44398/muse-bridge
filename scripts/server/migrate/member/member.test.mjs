// 搬进另一台多用户服务器：用真的服务端进程验——旧对话打得开、附件看得到、本人能设密码登录，别的成员一样都看不到。
// 打包、改写、核对这些两种目标共用的部分由 fleet/move.test.mjs 覆盖。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs, { chownSync, cpSync, existsSync, lstatSync, renameSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { encodeCwd } from '../../../../src/users-migrate.mjs';
import { exportMember } from './export.mjs';
import { grants, importMember, targetOf, undoImport } from './import.mjs';
import { newAccountAgents } from '../../../../src/config/agents.mjs';
import { server } from './layouts.mjs';
import { names, roots } from './locate.mjs';
import { PNG, makeMember } from './sample.mjs';
import { archiveEnd, entryHead, entryTail } from './tar.mjs';
import { unpack } from './unpack.mjs';

const REPO = path.join(import.meta.dirname, '../../../..'), tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-member-')), quiet = () => {};
const live = new Set(); after(async () => { for (const c of live) await c.stop(); rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRIDGE_|CLAUDE|ANTHROPIC_|VERTEX_|GEMINI_|CODEX_|VAULT_PATH|PORT$|NODE_)/.test(k)));

async function place(name) {
  const data = path.join(tmp, name, 'srv data'), users = path.join(tmp, name, 'members'), home = path.join(tmp, name, 'home'), port = await freePort(); for (const d of [data, users, home]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(data, 'config.json'), JSON.stringify({ token: 'drill-token-for-tests', usersRoot: users, port, bindHost: '127.0.0.1', defaultsVersion: 2, features: { multiUser: true } }));
  mkdirSync(path.join(users, '_system'), { recursive: true });
  const where = { dataRoot: data, codexHome: path.join(home, '.codex'), log: quiet, yes: true };
  return { data, users, home, port, where, target: targetOf(roots(where)), S: path.join(users, '_system') };
}
async function run(p) {
  const child = spawn(process.execPath, ['src/server.mjs'], { cwd: REPO, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...clean, BRIDGE_DATA_ROOT: p.data, PORT: String(p.port), BRIDGE_HOST: '127.0.0.1', HOME: p.home, USERPROFILE: p.home, CLAUDE_CONFIG_DIR: path.join(p.home, '.claude'), BRIDGE_MODULES_SKIP: 'all', BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_ROUTINES: '1', BRIDGE_APK_PREFETCH: '0' } });
  let out = ''; for (const s of [child.stdout, child.stderr]) s.on('data', b => (out += b)); const gone = new Promise(r => child.once('close', r)), me = { stop: async () => { live.delete(me); child.kill(); await gone; } }; live.add(me);
  me.call = async (token, url, body) => { const r = await fetch('http://127.0.0.1:' + p.port + url, { method: body ? 'POST' : 'GET', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), buf = Buffer.from(await r.arrayBuffer()); let json; try { json = JSON.parse(buf); } catch {} return { status: r.status, json, buf, text: buf.toString() }; };
  for (let i = 0; ; i++) { try { if ((await me.call('', '/healthz')).status === 200) return me; } catch {} if (i > 150 || child.exitCode !== null) throw new Error('服务端没起来：' + out.slice(-800)); await new Promise(r => setTimeout(r, 100)); }
}
const src = makeMember(path.join(tmp, 'old'), { name: 'linshen' }), out = path.join(tmp, 'out'), pack = (target, name = 'out') => exportMember({ user: src.id, target, out: path.join(tmp, name), dataRoot: src.D, codexHome: path.join(tmp, 'none') });
const tree = dir => readdirSync(dir, { recursive: true }).map(String).sort();
// 搬走那一刻有一条在排队、一条在等上游：都不能在那边自己跑起来
const queuedJobs = path.join(src.D, 'studio-providers/users/lin-a1b2/jobs.json'); mkdirSync(path.dirname(queuedJobs), { recursive: true });
writeFileSync(queuedJobs, JSON.stringify({ jobs: [{ id: 'j-queued', state: 'queued', prompt: '排着', by: 'p1', spec: { v: 1, autoSave: true }, charge: { user: 'lin-a1b2', kind: 'media', n: 1, day: '2026-01-01' } }, { id: 'j-running', state: 'running', by: 'p1', resume: { via: 'ark', id: 'cgt-1' } }] }));

test('搬过去以后：本人用设置码进得来、旧对话附件都在；另一个成员什么都看不到', async () => {
  const p = await place('new'); let s = await run(p);
  assert.equal((await s.call('drill-token-for-tests', '/api/admin/user/create', { name: 'zhouyu', password: 'zhou-password-1', tier: 'user' })).status, 200);
  const made = await pack(p.target); await assert.rejects(importMember({ ...p.where, pack: made.target }), { code: 'RUNNING' }, '服务端开着不许导');
  await s.stop();
  const users = readFileSync(path.join(p.S, 'users.json')), r = await importMember({ ...p.where, pack: made.target });
  assert.deepEqual(JSON.parse(readFileSync(path.join(p.data, 'studio-providers/users/lin-a1b2/jobs.json'))).jobs, [{ id: 'j-queued', state: 'queued', prompt: '排着' }, { id: 'j-running', state: 'running' }]);
  assert.deepEqual([r.id, r.name, r.tier, r.agents], ['lin-a1b2', 'linshen', 'user', newAccountAgents(process.platform)], '档位和分页不沿用原来的，和这台上新建的成员一样');
  s = await run(p);

  const call = (t, u, b) => s.call(t, u, b), enter = (username, password) => call('', '/api/login', { username, password }), form = { username: 'linshen', password: 'lin-password-1', password2: 'lin-password-1', invite: r.code };
  assert.equal((await enter('linshen', '')).status, 401); assert.equal((await enter('linshen', 'SECRET-hash')).status, 401);
  assert.equal((await call('', '/api/register', { ...form, username: 'someone' })).status, 400, '设置码不能拿去建新账号'); assert.equal((await call('', '/api/register', { ...form, username: 'zhouyu' })).status, 400, '也不能改别人的密码');
  const lin = (await call('', '/api/register', form)).json.token; assert.ok(lin); assert.equal((await call('', '/api/register', form)).status, 400, '只能用一次'); assert.equal((await enter('linshen', 'lin-password-1')).status, 200);
  const zhou = (await enter('zhouyu', 'zhou-password-1')).json.token; assert.ok(zhou);

  const { a, b, c } = src.sessions, M = path.join(p.users, 'lin-a1b2'), pic = path.basename(src.pic);
  const mine = (await call(lin, '/api/sessions')).json.sessions.map(x => x.id); assert.deepEqual([a, b, c].filter(x => !mine.includes(x)), [], JSON.stringify([mine, a, b, c, src.sessions.d]));
  for (const id of [a, b, c]) assert.equal((await call(lin, '/api/session?id=' + id)).status, 200);
  const first = JSON.parse(readFileSync(path.join(M, '.bridge/claude/projects', encodeCwd(M), a + '.jsonl'), 'utf8').split('\n')[0]); assert.equal(first.cwd, M); assert.ok(existsSync(first.message.content.slice('看看这张图 '.length)));
  assert.deepEqual((await call(lin, '/api/file?path=' + encodeURIComponent('repo/.claude/settings.json'))).status, 200);
  assert.deepEqual((await call(lin, '/api/routines')).json.routines.map(x => [x.name, x.enabled]), [['每日早报', false], ['停着的', false]]);
  assert.deepEqual((await call(lin, '/api/my-extensions')).json.items.map(x => x.name), ['weekly']); assert.ok(existsSync(path.join(p.data, 'extensions/members', readdirSync(path.join(p.data, 'extensions/members'))[0], 'runtime/claude-plugin/skills/weekly/SKILL.md')));
  assert.ok(existsSync(path.join(M, '空项目/里层')));
  const row = (await call('drill-token-for-tests', '/api/admin/users')).json.users.find(x => x.name === 'linshen'); assert.deepEqual(row.quota, { dayTurns: 7 });
  assert.deepEqual(JSON.parse(readFileSync(path.join(p.S, 'admin-access.json'))).consents, { 'lin-a1b2': { view: true, assist: false, device: false, at: 5 } });

  // 另一个成员：同一个地址，先证明本人拿得到，再证明他拿不到。不然接口本来就不通，也会显得「没泄露」
  const words = ['linshen', 'lin-a1b2', a, b, '看看这张图', '每日早报', 'weekly', '笔记.md', '写在 '], leak = got => words.filter(w => got.text.includes(w)).concat(got.buf.includes(PNG) ? ['原图'] : []);
  for (const url of ['/api/sessions', '/api/claude/projects', '/api/routines', '/api/my-extensions', '/api/files?path=', '/api/claude/search?q=' + encodeURIComponent('看看'), ...[a, b, c].map(x => '/api/session?id=' + x), '/api/upload/raw?name=' + encodeURIComponent(pic), '/api/file?path=' + encodeURIComponent('笔记.md')]) {
    const own = await call(lin, url), other = await call(zhou, url); assert.equal(own.status, 200, url); assert.ok(leak(own).length || url.includes(c), url + ' 本人这边就没有内容，这条测不出东西'); assert.deepEqual(leak(other), [], url);
    if (/session\?id|raw\?name|file\?path/.test(url)) assert.ok(other.status >= 400, url + ' 应当拒绝，实际 ' + other.status);
  }
  for (const f of [path.join(M, '笔记.md'), '../lin-a1b2/笔记.md', src.pic.replace(src.M, M)]) for (const u of ['/api/file?path=', '/api/files?path=']) { const got = await call(zhou, u + encodeURIComponent(f)); assert.ok(got.status >= 400 && !got.buf.includes(PNG) && !got.text.includes('写在 '), u + f); }
  await s.stop();

  // Codex 认归属台账，不认谁手里有侧车
  const probe = `const o = await import('./modules/codex/server/ownership.mjs'), who = (kind, id) => ({ kind, key: kind === 'admin' ? 'admin' : 'u:' + id, codexHist: process.argv[1].replace('ID', id) }), t = process.argv[2]; console.log(JSON.stringify([o.ownsThread(who('user', 'lin-a1b2'), t), o.ownsThread(who('user', 'zhou'), t), o.canImportThread(who('admin'), t), o.threadAccount(t)]));`;
  const said = execFileSync(process.execPath, ['--import', './src/modules/register.mjs', '--input-type=module', '-e', probe, path.join(p.users, 'ID/.bridge/codex-history'), src.sessions.t], { cwd: REPO, encoding: 'utf8', env: { ...clean, BRIDGE_DATA_ROOT: p.data, HOME: p.home, USERPROFILE: p.home } });
  assert.deepEqual(JSON.parse(said.trim().split('\n').pop()), [true, false, false, 'moved-lin-a1b2'], '本人的、不是别人的、管理员收不走');
  assert.ok(!Object.hasOwn(JSON.parse(readFileSync(path.join(p.data, 'codex/threads.json'))).threads, src.sessions.theirs));
  assert.ok(JSON.parse(users).zhouyu && JSON.parse(readFileSync(path.join(p.S, 'users.json'))).zhouyu.hash === JSON.parse(users).zhouyu.hash, '原有账号不动');
  if (process.platform !== 'win32') assert.equal(statSync(M).mode & 0o777, 0o700);
});

test('占用就拒绝，不合并；中途失败全部退回；撤销后能再导入', async () => {
  const p = await place('two'); mkdirSync(p.S, { recursive: true }); const write = (f, v) => writeFileSync(path.join(p.S, f), JSON.stringify(v)), made = await pack(p.target, 'out2'), go = (o = {}) => importMember({ ...p.where, pack: made.target, ...o });
  write('users.json', { linshen: { id: 'x-1', name: 'linshen' } }); await assert.rejects(go(), /用户名.*占用/);
  write('users.json', { other: { id: 'lin-a1b2', name: 'other' } }); await assert.rejects(go(), /账号 ID.*占用/);
  write('users.json', { zhou: { id: 'zhou-1', name: 'zhou' } }); write('retired-accounts.json', [{ id: 'lin-a1b2' }]); await assert.rejects(go(), /删除过/); write('retired-accounts.json', []);
  writeFileSync(path.join(p.S, 'users.json'), '{坏的'); await assert.rejects(go(), { code: 'SYSTEM_UNREADABLE' }); assert.equal(readFileSync(path.join(p.S, 'users.json'), 'utf8'), '{坏的'); write('users.json', { zhou: { id: 'zhou-1', name: 'zhou' } });
  await assert.rejects(go({ tier: 'full' }), /完全信任/); await assert.rejects(go({ agents: ['codex'] }), /只能给/); await assert.rejects(go({ agents: ['nope'] }), /没有这个分页/);
  assert.equal(await go({ yes: false }), null, '不带 --yes 只看不动');

  const was = [tree(p.users), tree(p.data)], at = path.join(p.data, 'claude-providers/users/lin-a1b2'); mkdirSync(at, { recursive: true }); await assert.rejects(go(), { code: 'TAKEN' }); rmSync(path.join(p.data, 'claude-providers'), { recursive: true });
  mkdirSync(path.join(p.S, 'admin-access.json')); await assert.rejects(go(), { code: 'SYSTEM_UNREADABLE' }, '挪到一半才出错'); rmSync(path.join(p.S, 'admin-access.json'), { recursive: true });
  assert.deepEqual([tree(p.users).filter(f => f !== '_incoming'), tree(p.data).filter(f => statSync(path.join(p.data, f)).isFile())], [was[0], was[1].filter(f => statSync(path.join(p.data, f)).isFile())], '退回到原样');

  const first = await go({ tier: 'full', ackFull: true, agents: ['claude', 'codex'] }); assert.equal(JSON.parse(readFileSync(path.join(p.S, 'users.json'))).linshen.tier, 'pro'); const orphan = path.join(p.data, 'codex/orphans/moved-lin-a1b2/sessions/2026/12/20'); assert.equal(readdirSync(orphan).length, 1);
  await assert.rejects(go(), { code: 'REPEAT' }); const undone = await undoImport({ ...p.where, ref: 'linshen' });
  assert.ok(!existsSync(path.join(p.users, 'lin-a1b2'))); assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(p.S, 'users.json')))), ['zhou']); assert.ok(!Object.hasOwn(JSON.parse(readFileSync(path.join(p.S, 'invites.json'))), first.code)); assert.ok(existsSync(path.join(undone.aside, 'index.json')));
  assert.ok(!existsSync(orphan)); assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(p.data, 'codex/threads.json'))).threads), [], '正文收走了，台账才删');
  assert.equal((await go()).id, 'lin-a1b2');
  // 导入之后才长出来的也要一起收走
  const grown = path.join(p.data, 'studio-providers/users/lin-a1b2/providers.json'); mkdirSync(path.dirname(grown), { recursive: true }); writeFileSync(grown, '{}');
  const t = src.sessions.t, filed = path.join(p.data, 'codex/homes/acc9/archived_sessions'), theirs = path.join(filed, 'rollout-2026-12-20T08-00-00-' + src.sessions.a + '.jsonl'), his = path.join(filed, 'rollout-2026-12-20T08-00-00-' + t + '.jsonl'); mkdirSync(filed, { recursive: true }); for (const f of [theirs, his]) writeFileSync(f, '{}'); rmSync(path.join(p.data, 'codex/orphans/moved-lin-a1b2/sessions'), { recursive: true });
  await undoImport({ ...p.where, ref: 'lin-a1b2' }); assert.ok(!existsSync(grown) && !existsSync(his) && existsSync(theirs), '换过号、归过档的也收走，别人的不动'); assert.equal((await go()).id, 'lin-a1b2');
});

test('设置码：管理员重置过密码就作废；关着注册也有入口可填；服务端换了端口也认得出没停', async () => {
  const p = await place('codes'), made = await pack(p.target, 'out5'); writeFileSync(path.join(p.data, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(path.join(p.data, 'config.json'))), registration: false })); const r = await importMember({ ...p.where, pack: made.target }), s = await run(p), admin = 'drill-token-for-tests';
  await s.call(admin, '/api/admin/policy', { register: false }); assert.equal((await s.call('', '/api/auth')).json.features.register, true, '还有设置码没用，入口要在');
  assert.equal((await s.call(admin, '/api/admin/user/reset', { name: 'linshen', password: 'by-admin-1234' })).status, 200);
  assert.equal((await s.call('', '/api/register', { username: 'linshen', password: 'stolen-1234', password2: 'stolen-1234', invite: r.code })).status, 403); assert.equal((await s.call('', '/api/login', { username: 'linshen', password: 'by-admin-1234' })).status, 200);
  assert.equal((await s.call('', '/api/auth')).json.features.register, false); await s.stop();
  const q = { ...p, port: await freePort() }, moved = await run(q); process.env.PORT = String(q.port); try { await assert.rejects(undoImport({ ...p.where, ref: 'linshen' }), { code: 'RUNNING' }); } finally { delete process.env.PORT; await moved.stop(); }
});

test('目录对不上、导给别处的包都拒绝；坏包不留东西', async () => {
  const p = await place('three'), q = await place('four'), made = await pack(p.target, 'out3'); await assert.rejects(importMember({ ...q.where, pack: made.target }), { code: 'TARGET' });
  const inst = await exportMember({ user: src.id, target: { ...server(p.target, src.id), target: { kind: '别的' } }, out: path.join(tmp, 'out4'), dataRoot: src.D, codexHome: path.join(tmp, 'none') }); await assert.rejects(importMember({ ...p.where, pack: inst.target }), { code: 'TARGET' });
  const cut = path.join(tmp, 'bridge-member-cut.tar.gz'); cpSync(made.target, cut); writeFileSync(cut, readFileSync(cut).subarray(0, -400)); await assert.rejects(importMember({ ...p.where, pack: cut }), { code: 'ARCHIVE_BROKEN' }); assert.deepEqual(tree(path.join(p.users, '_incoming')), []);
  const odd = async (parts, re) => { const f = path.join(tmp, 'odd.tar.gz'), to = mkdtempSync(path.join(tmp, 'odd-')); writeFileSync(f, gzipSync(Buffer.concat(parts))); await assert.rejects(unpack(f, to), re); };
  const link = entryHead({ name: 'x', size: 0 }); link[156] = 50; link.write(link.reduce((n, v, i) => n + (i >= 148 && i < 156 ? 32 : v), 0).toString(8).padStart(6, '0'), 148, 'latin1');
  await odd([entryHead({ name: '../out', size: 0 }), archiveEnd()], /路径/); await odd([link, archiveEnd()], /链接/); await odd([entryHead({ name: 'a', size: 9 }), Buffer.from('abc')], /不完整/); await odd([entryHead({ name: 'a', size: 1 }), Buffer.from('a'), entryTail(1), entryHead({ name: 'a', size: 0 }), archiveEnd()], /EEXIST/);
});

test('档位默认取低的，分页和新建的成员一样；点名把只属于完全信任的分页给普通档会被拒', () => {
  assert.deepEqual(grants({}, 'win32'), { tier: 'user', agents: [] }); assert.deepEqual(grants({}, 'linux'), { tier: 'user', agents: newAccountAgents('linux') });
  assert.throws(() => grants({ agents: ['claude', 'codex'] }, 'linux'), /完全信任/);
  assert.deepEqual(grants({ tier: 'full', ackFull: true, agents: ['claude', 'codex'] }), { tier: 'pro', agents: ['claude', 'codex'] });
});

test('归属台账读坏：先用它的备份，备份也坏就不导', async () => {
  const s = makeMember(path.join(tmp, 'ledger'), { name: 'linshen' }), f = path.join(s.D, 'codex/threads.json'), target = (await place('five')).target, go = () => exportMember({ user: s.id, target, dataRoot: s.D, codexHome: path.join(tmp, 'none'), check: true });
  cpSync(f, f + '.bak'); writeFileSync(f, '坏'); assert.deepEqual((await go()).info.facts.codexForeign, [s.sessions.theirs]); writeFileSync(f + '.bak', '坏'); await assert.rejects(go(), /台账.*读不出来/);
});

// 只留核对用得到的一点数据，几个测试共用
const small = (dir, id, name) => { const s = makeMember(path.join(tmp, dir), { id, name }); return { ...s, pack: (target, codexHome = path.join(tmp, 'none')) => exportMember({ user: s.id, target, out: path.join(tmp, dir + '-out'), dataRoot: s.D, codexHome }) }; };
const J = f => JSON.parse(readFileSync(f, 'utf8')), W = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
/** 让读某些文件时出错，跑完还原 */
async function broken(name, hit, fn) { const was = fs[name]; fs[name] = (f, ...a) => { if (hit(String(f))) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }); return was(f, ...a); }; syncBuiltinESMExports(); try { return await fn(); } finally { fs[name] = was; syncBuiltinESMExports(); } }

test('撤销认人：改过名也不会撤到另一个；名字对得上几个就列出来不动手', async () => {
  const p = await place('who'), one = small('bob1', 'bob-1111', 'bob'), two = small('bob2', 'bob-2222', 'bob'), users = path.join(p.S, 'users.json'), packs = new Map([[one, await one.pack(p.target)], [two, await two.pack(p.target)]]), go = s => importMember({ ...p.where, pack: packs.get(s).target }), undo = ref => undoImport({ ...p.where, ref });
  await go(one); const { bob, ...rest } = J(users); W(users, { ...rest, bobby: { ...bob, name: 'bobby' } });
  await assert.rejects(undo('bob'), e => e.code === 'NONE' && /bob-1111（现在的用户名 bobby）/.test(e.message), '没人叫 bob 了，告诉他那一位现在叫什么');
  await go(two); assert.equal((await undo('bob')).id, 'bob-2222'); assert.deepEqual(Object.keys(J(users)), ['bobby']); assert.ok(existsSync(path.join(p.users, 'bob-1111')));
  // 账号没登记上的（导入到一半断了）只剩导入时的名字可认，和现在叫这个名字的分不清
  await go(two); const now = J(users); W(users, { bob: now.bob }); await assert.rejects(undo('bob'), e => e.code === 'AMBIGUOUS' && /bob-1111/.test(e.message) && /bob-2222/.test(e.message)); assert.ok(existsSync(path.join(p.users, 'bob-2222')));
  assert.equal((await undo('bob-1111')).id, 'bob-1111'); assert.equal((await undo('BOB')).id, 'bob-2222');
});

test('读错不等于没有：账号表、台账、目录读不出来就停下，原文件一个字节不动', async () => {
  const p = await place('eio'), s = small('eio-src', 'eio-1111', 'eio'), made = await s.pack(p.target), users = path.join(p.S, 'users.json'), threads = path.join(p.data, 'codex/threads.json'), keep = JSON.stringify({ zhou: { id: 'zhou-1', name: 'zhou' } }), ledger = JSON.stringify({ v: 1, threads: { x: { owner: 'u:zhou-1' } } }), go = () => importMember({ ...p.where, pack: made.target });
  W(users, keep); W(threads, ledger);
  for (const f of [users, threads]) { await assert.rejects(broken('lstatSync', x => x === f, go), /EIO/); assert.deepEqual([readFileSync(users, 'utf8'), readFileSync(threads, 'utf8'), existsSync(path.join(p.users, 'eio-1111'))], [keep, ledger, false]); }
  await assert.rejects(broken('readdirSync', x => x === path.join(s.D, 'codex/homes'), () => s.pack(p.target)), /EIO/, '源端列不出账号目录，会悄悄少搬一批会话');
  assert.equal((await go()).id, 'eio-1111'); assert.ok(J(users).zhou);
});

test('同时导入两个人：第二个当场拒绝，等第一个做完再来，两份记录都在', async () => {
  const p = await place('both'), one = small('b1', 'amy-1111', 'amy'), two = small('b2', 'ben-2222', 'ben'), packs = [await one.pack(p.target), await two.pack(p.target)], go = m => importMember({ ...p.where, pack: m.target });
  const got = await Promise.allSettled(packs.map(go)); assert.deepEqual(got.map(r => r.status).sort(), ['fulfilled', 'rejected']); const late = got.findIndex(r => r.status === 'rejected'); assert.equal(got[late].reason.code, 'BUSY');
  await go(packs[late]); assert.deepEqual(Object.keys(J(path.join(p.S, 'moved-in.json'))).sort(), ['amy-1111', 'ben-2222']); assert.deepEqual(Object.keys(J(path.join(p.S, 'users.json'))).sort(), ['amy', 'ben']);
  // 另一个进程占着锁也一样；它没了锁就放开
  const hold = spawn(process.execPath, ['-e', "const d=new (require('node:sqlite').DatabaseSync)(process.argv[1]);d.exec('BEGIN IMMEDIATE');console.log('ok');setInterval(()=>{},1e3)", path.join(p.S, 'moved-in.lock')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); await new Promise(r => hold.stdout.once('data', r));
  await assert.rejects(undoImport({ ...p.where, ref: 'amy' }), { code: 'BUSY' }); hold.kill(); await new Promise(r => hold.once('close', r)); assert.equal((await undoImport({ ...p.where, ref: 'amy' })).id, 'amy-1111');
});

test('导入记录被改过、路上有链接：不挪数据目录以外的东西', async () => {
  const p = await place('units'), s = small('units-src', 'uni-1111', 'uni'), file = path.join(p.S, 'moved-in.json'), away = path.join(tmp, 'elsewhere'), undo = () => undoImport({ ...p.where, ref: 'uni' }); W(path.join(away, '要紧.txt'), 'x'); W(path.join(p.data, 'codex/threads.json'), { v: 1, threads: { [s.sessions.theirs]: { owner: 'u:other' } } });
  await importMember({ ...p.where, pack: (await s.pack(p.target)).target }); const good = J(file);
  for (const bad of [away, p.S, 'member/../_system', 'data/config.json', 'data/claude-providers/users/other', '../elsewhere', 'data/codex/memory-preferences/' + s.sessions.theirs + '.json']) { W(file, { 'uni-1111': { ...good['uni-1111'], units: [...good['uni-1111'].units, bad] } }); await assert.rejects(undo(), { code: 'LEDGER' }); assert.ok(existsSync(path.join(away, '要紧.txt')) && existsSync(p.S)); }
  W(file, good); const mid = path.join(p.data, 'claude-providers/users'), aside = path.join(away, 'users'); renameSync(mid, aside); symlinkSync(aside, mid, 'junction'); await assert.rejects(undo(), { code: 'PLACE' }); assert.ok(existsSync(path.join(aside, 'uni-1111'))); fs.rmSync(mid, { recursive: false, force: true }); renameSync(aside, mid);
  // 数据根整个换过位置，照样撤得了
  const was = p.data; fs.renameSync(p.data, was + '-moved'); assert.equal(await undoImport({ ...p.where, dataRoot: was + '-moved', ref: 'uni', yes: false }), null); fs.renameSync(was + '-moved', was);
  // 整个成员目录已经换成链接的：只挪链接
  const M = path.join(p.users, 'uni-1111'); renameSync(M, path.join(away, 'real')); symlinkSync(path.join(away, 'real'), M, 'junction'); await undo(); assert.ok(!existsSync(M) && existsSync(path.join(away, 'real/笔记.md')));
});

test('撤销 Codex：正文没找到，只收走了图片和偏好，归属登记就留着', async () => {
  const p = await place('codex'), s = small('codex-src', 'cod-1111', 'cod'), t = s.sessions.t, threads = path.join(p.data, 'codex/threads.json'), box = path.join(p.data, 'codex/orphans/moved-cod-1111'), pref = path.join(p.data, 'codex/memory-preferences', t + '.json');
  W(path.join(s.D, 'codex/homes/acc1/generated_images', t, 'a.png'), 'PNG'); W(path.join(s.D, 'codex/memory-preferences', t + '.json'), {}); await importMember({ ...p.where, pack: (await s.pack(p.target)).target }); assert.ok(existsSync(path.join(box, 'generated_images', t, 'a.png')) && existsSync(pref));
  rmSync(path.join(box, 'sessions'), { recursive: true }); const r = await undoImport({ ...p.where, ref: 'cod-1111' }); assert.equal(J(threads).threads[t]?.owner, 'u:cod-1111'); assert.deepEqual(r.kept, [t]); assert.ok(!existsSync(pref));
});

test('撤销 Codex：迁移目录自己换成了链接，里面的正文不算收到', async () => {
  const p = await place('boxlink'), s = small('boxlink-src', 'box-1111', 'box'), box = path.join(p.data, 'codex/orphans/moved-box-1111'), away = path.join(tmp, 'boxlink-away'); await importMember({ ...p.where, pack: (await s.pack(p.target)).target });
  renameSync(box, away); symlinkSync(away, box, 'junction'); assert.deepEqual((await undoImport({ ...p.where, ref: 'box' })).kept, [s.sessions.t]); assert.ok(J(path.join(p.data, 'codex/threads.json')).threads[s.sessions.t]); assert.ok(existsSync(path.join(away, 'sessions')));
});

test('跨盘挪动：复制好了、原件却删不掉，不算没挪；真失败时一处不落地退回', async () => {
  const p = await place('xdev'), s = small('xdev-src', 'xde-1111', 'xde'), made = await s.pack(p.target), said = [], M = path.join(p.users, 'xde-1111'), api = path.join(p.data, 'claude-providers/users/xde-1111'), go = () => importMember({ ...p.where, log: x => said.push(x), pack: made.target }), undo = () => undoImport({ ...p.where, log: x => said.push(x), ref: 'xde' });
  const swap = async (over, fn) => { const was = {}; for (const [k, f] of Object.entries(over)) { was[k] = fs[k]; fs[k] = (...a) => f(was[k], ...a); } syncBuiltinESMExports(); try { return await fn(); } finally { Object.assign(fs, was); syncBuiltinESMExports(); } };
  const err = code => Object.assign(new Error(code), { code }), half = f => /\.moving-[0-9a-f]{8}$/.test(String(f)), apart = (real, a, b) => { if (!half(a) && !half(b) && !/\.tmp$|report\.md$/.test(a)) throw err('EXDEV'); return real(a, b); };
  // 数据根和成员根都当成跨盘；成员目录那份原件删不掉
  let n = 0; const sticky = part => (real, f, o) => { if (String(f).endsWith(part) && !half(f) && !n++) throw err('EPERM'); return real(f, o); };
  await swap({ renameSync: apart, rmSync: sticky(path.sep + 'member') }, go); assert.ok(existsSync(path.join(M, '笔记.md')) && J(path.join(p.S, 'users.json')).xde); assert.ok(!existsSync(path.join(p.users, '_incoming')) || !readdirSync(path.join(p.users, '_incoming')).length);
  n = 0; said.length = 0; const keep = readFileSync(path.join(p.S, 'users.json'), 'utf8'), files = tree(M), served = tree(api);
  // 撤销：自带服务那份复制走了、原件只剩残留，随后成员目录失败，要把完整的一份放回来
  let hit = 0; const fail = (real, a, b, o) => { if (String(a) === M) { hit++; throw err('EIO'); } return real(a, b, o); };
  await assert.rejects(swap({ renameSync: apart, rmSync: sticky(path.join('claude-providers/users/xde-1111')), cpSync: fail }, undo), /EIO/); assert.ok(hit); assert.deepEqual(tree(M), files); assert.equal(readFileSync(path.join(p.S, 'users.json'), 'utf8'), keep); assert.deepEqual(tree(api), served);
  assert.ok(!said.some(x => x.includes('没能删干净，') || /没能删干净（/.test(x)), '已经放回去了，不能再叫人去删那个位置'); assert.ok(said.some(x => /残留改名为 .*\.moving-/.test(x)));
  const r = await undo(); assert.ok(!existsSync(M) && !readdirSync(path.dirname(api)).length, '残留也一起收走'); assert.equal(J(path.join(r.aside, 'index.json')).account.tier, 'user');
  // 撤销成功、只是原件没删干净：这时才提醒；正文原件还在的，归属登记也留着
  await go(); const t = s.sessions.t, home = path.join(p.data, 'codex/homes/acc9'), roll = path.join(home, 'sessions/rollout-2026-12-21T08-00-00-' + t + '.jsonl'), kv = path.join(p.data, 'plugin-data/notes/kv', names('xde-1111').kv + '.moving-0123abcd'); W(roll, '{}'); W(kv, '{}'); said.length = 0;
  const partly = await swap({ renameSync: apart, rmSync: (real, f, o) => { if (String(f).startsWith(home)) throw err('EPERM'); return real(f, o); } }, undo); assert.deepEqual(partly.kept, [t]); assert.ok(J(path.join(p.data, 'codex/threads.json')).threads[t]); assert.ok(said.some(x => x.includes(roll) && /请手工删掉/.test(x))); assert.ok(!existsSync(kv), '插件设置的残留也收走'); rmSync(roll);
  // 写表失败、退回时又有一张写不进去：账号表照样要回来
  await go(); const accounts = readFileSync(path.join(p.S, 'users.json'), 'utf8'); let full = 0;
  let kept = 0; await assert.rejects(swap({ writeFileSync: (real, f, ...a) => { if (/index\.json\.[0-9a-f]+\.tmp$/.test(f) && kept++) { if (typeof a[0] === 'string') real(f, a[0].slice(0, 5), a[1]); throw err('ENOSPC'); } if (kept > 1 && /users\.json\.[0-9a-f]+\.tmp$/.test(f)) throw err('ENOSPC'); return real(f, ...a); } }, undo), e => { const f = /见 (.*index\.json)/.exec(e.message)?.[1]; assert.equal(J(f).account.name, 'xde', '报错让人去看的那份要真有内容'); return /不含密码/.test(e.message); }); W(path.join(p.S, 'users.json'), accounts);
  await assert.rejects(swap({ writeFileSync: (real, f, ...a) => { if (/moved-in\.json\.[0-9a-f]+\.tmp$/.test(f) || (full && /invites\.json\.[0-9a-f]+\.tmp$/.test(f))) { full++; throw err('ENOSPC'); } return real(f, ...a); } }, undo), /ENOSPC.*没能写回原样.*invites\.json/s); assert.equal(readFileSync(path.join(p.S, 'users.json'), 'utf8'), accounts); assert.deepEqual(tree(M), files); await undo();
  // 导入中途失败又删不掉的：记录留着，照提示能撤销
  await assert.rejects(swap({ renameSync: apart, cpSync: (real, a, b, o) => { if (String(b).startsWith(M + '.moving')) throw err('EIO'); return real(a, b, o); }, rmSync: (real, f, o) => { if (String(f) === api) throw err('EPERM'); return real(f, o); } }, go), /undo id:xde-1111/);
  assert.ok(existsSync(api) && !existsSync(M)); await undoImport({ ...p.where, ref: 'id:xde-1111' }); assert.ok(!existsSync(api)); assert.equal((await go()).id, 'xde-1111');
});

test('账号目录单独放、还没有过成员的服务器，照样导得进', async () => {
  const p = await place('split'), sys = path.join(tmp, 'split', 'accounts'), s = small('split-src', 'spl-1111', 'spl'); rmSync(p.users, { recursive: true }); mkdirSync(sys); W(path.join(p.data, 'config.json'), { ...J(path.join(p.data, 'config.json')), systemDir: sys });
  const target = targetOf(roots(p.where)); assert.equal(target.system, sys); assert.equal((await importMember({ ...p.where, pack: (await s.pack(target)).target })).id, 'spl-1111'); assert.ok(existsSync(path.join(p.users, 'spl-1111/笔记.md')) && J(path.join(sys, 'users.json')).spl);
});

test('导出：共用目录读不了要写进清单，共用表读错就停；同名不同内容的图都带上', async () => {
  const p = await place('blind'), s = small('blind-src', 'bli-1111', 'bli'), t = s.sessions.t, day = path.join(s.D, 'codex/homes/acc1/sessions/2026/12/20'), look = () => exportMember({ user: s.id, target: p.target, dataRoot: s.D, codexHome: path.join(tmp, 'none'), check: true });
  const got = await broken('readdirSync', x => x === day, look); assert.ok(got.info.lost.some(l => /共用的目录/.test(l.to) && l.why === 'EIO')); assert.ok(!got.text.includes(day), '共用目录的位置不写给成员');
  W(path.join(s.D, 'plugin-data/other/cache/locked/x'), 'x'); W(path.join(s.D, 'plugin-data/odd/kv'), '有插件把 kv 当文件名用'); W(path.join(s.D, 'plugin-data/notes/kv', names(s.id).kv), {}); const far = await broken('readdirSync', x => x.includes(path.join('other', 'cache')), look); assert.equal(far.info.lost.length, 0, '别的插件自己的目录读不了，不相干'); assert.ok(far.info.items.some(i => i.to.includes('plugin-data/notes/kv/')));
  await assert.rejects(broken('readFileSync', x => x === path.join(s.S, 'admin-access.json'), look), /admin-access\.json 读取失败/);
  for (const [a, v] of [['acc1', '一'], ['acc2', '二'], ['acc3', '一']]) W(path.join(s.D, 'codex/homes', a, 'generated_images', t, 'a.png'), v); const imgs = (await look()).info.items.filter(i => i.to.includes('generated_images')); assert.equal(imgs.length, 2); assert.equal(new Set(imgs.map(i => i.to)).size, 2);
});

test('撤销 Codex：.codex 是指向号池里某个号的链接，同一个文件只挪一次', async () => {
  const p = await place('linked'), s = small('linked-src', 'lnk-1111', 'lnk'), t = s.sessions.t; await importMember({ ...p.where, pack: (await s.pack(p.target)).target });
  const home = path.join(p.data, 'codex/homes/acc9'), roll = path.join(home, 'sessions/2026/12/21/rollout-2026-12-21T08-00-00-' + t + '.jsonl'); W(roll, '{}'); W(path.join(home, 'generated_images', t, 'b.png'), 'PNG'); symlinkSync(home, path.join(p.home, '.codex'), 'junction');
  await undoImport({ ...p.where, ref: 'lnk-1111' }); assert.ok(!existsSync(roll)); assert.deepEqual(Object.keys(J(path.join(p.data, 'codex/threads.json')).threads), []);
});

test('导出 Codex：.codex 是链接时图片只搬一份，不会因为撞在一起而导不出来', async () => {
  const p = await place('linkout'), s = small('linkout-src', 'lko-1111', 'lko'), link = path.join(tmp, 'linkout-codex'); W(path.join(s.D, 'codex/homes/acc1/generated_images', s.sessions.t, 'a.png'), 'PNG'); symlinkSync(path.join(s.D, 'codex/homes/acc1'), link, 'junction');
  assert.equal((await s.pack(p.target, link)).info.items.filter(i => i.to.endsWith('/a.png')).length, 1);
});

// 归属和权限只有 Linux 上的 root 才改得动，别处跑不出这个毛病。/dev/shm 当另一块盘
const root = process.platform === 'linux' && process.getuid() === 0;
test('root 跨盘撤销：成员换进来的链接不跟，外面的文件归属和权限都不变', { skip: !root && '要在 Linux 上以 root 跑' }, async t => {
  const p = await place('root'), s = small('root-src', 'roo-1111', 'roo'), shm = mkdtempSync('/dev/shm/bridge-member-'); t.after(() => rmSync(shm, { recursive: true, force: true })); assert.notEqual(statSync(shm).dev, statSync(p.users).dev, '两处要在不同的盘上才测得出');
  // 数据根在另一块盘上：撤销要从那边挪到成员根这边
  const data = path.join(shm, 'data'); cpSync(p.data, data, { recursive: true }); chownSync(p.users, 1000, 1000); const where = { ...p.where, dataRoot: data }, target = targetOf(roots(where)), owned = f => { const x = lstatSync(f); return [x.uid, x.gid, x.mode & 0o777]; };
  await importMember({ ...where, pack: (await s.pack(target)).target }); const api = path.join(data, 'claude-providers/users/roo-1111'), skills = path.join(data, 'extensions/members', readdirSync(path.join(data, 'extensions/members'))[0]);
  for (const f of readdirSync(api, { recursive: true, withFileTypes: true })) assert.equal(lstatSync(path.join(f.parentPath, f.name)).uid, 1000);
  const secret = path.join(tmp, 'root-only.txt'), vault = path.join(tmp, 'root-dir'); W(secret, 'x'); W(path.join(vault, 'in.txt'), 'x'); fs.chmodSync(secret, 0o644); fs.chmodSync(vault, 0o755); const was = [secret, vault, path.join(vault, 'in.txt')].map(owned); assert.deepEqual(was[0], [0, 0, 0o644]);
  // 三种换法：整处换成指向文件的链接、整处换成指向目录的链接、目录里面夹着链接
  rmSync(api, { recursive: true }); symlinkSync(secret, api); const studio = path.join(data, 'studio-providers/users/roo-1111'); mkdirSync(path.dirname(studio), { recursive: true }); symlinkSync(vault, studio); symlinkSync(secret, path.join(skills, 'f')); symlinkSync(vault, path.join(skills, 'd')); execFileSync('mkfifo', [path.join(skills, 'pipe')]);
  const r = await undoImport({ ...where, ref: 'roo' }); assert.deepEqual([secret, vault, path.join(vault, 'in.txt')].map(owned), was, '外面的一点没变'); assert.equal(readFileSync(secret, 'utf8'), 'x');
  const got = readdirSync(r.aside).map(n => path.join(r.aside, n)); assert.equal(got.filter(f => lstatSync(f).isSymbolicLink()).length, 2, '挪走的是链接本身'); for (const f of [r.aside, ...got]) assert.deepEqual(owned(f).slice(0, 2), [1000, 1000]);
  const inner = got.find(f => existsSync(path.join(f, 'registry.json'))); assert.deepEqual(owned(path.join(inner, 'registry.json')).slice(0, 2), [1000, 1000]); assert.ok(lstatSync(path.join(inner, 'd')).isSymbolicLink());
});
