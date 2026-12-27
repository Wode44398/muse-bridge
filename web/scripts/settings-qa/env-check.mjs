#!/usr/bin/env node
// 设置页拨测环境的自检：起本工作树的两个一次性实例，走一遍登录与配对，确认启停 MCP 服务器和插件没碰到本机的 Antigravity。
//   node web/scripts/settings-qa/env-check.mjs [--keep]      --keep：跑完不停实例，接着在浏览器里看
// 只查环境本身，不查设置页；改了 ../preview-qa 的实例脚本后跑一遍。
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HERE as PQA, instDir, parseArgs, pidFile, readJson } from '../preview-qa/lib/paths.mjs';
import { instanceName, sameRepo } from '../preview-qa/lib/instance.mjs';

const a = parseArgs(process.argv.slice(2));
const DEV = path.join(PQA, 'dev.mjs');
let bad = 0;
const check = (name, ok, note = '') => { if (!ok) bad++; console.log(`${ok ? ' ✓' : ' ✗'} ${name}${note ? '  ' + note : ''}`); };

// 本机正在用的 agy：读它自己的清单，和界面上读到的是同一份。没装就不比
const agy = (...args) => { const r = spawnSync('agy', args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 }); return r.error ? null : r.stdout + r.stderr; };
const hostAgy = () => { const mcp = agy('mcp', 'list'); return mcp == null ? null : { mcp, plugins: agy('plugin', 'list') }; };

const dev = (...args) => execFileSync(process.execPath, [DEV, ...args], { encoding: 'utf8', windowsHide: true });
function up(auth) {
  dev('start', ...(auth ? ['--auth'] : []), '--ttl', '30');
  const name = instanceName({ auth });
  const info = readJson(pidFile(name));
  check(`${auth ? '带登录' : '免鉴权'}的实例起来了，名字跟工作树走`, info && sameRepo(info.repo) && info.name === name, name);
  // 经 vite 走、写请求带上 Origin：浏览器里就是这样发的，直连后端查不出代理那一层的毛病
  return { ...info, api: info.url.replace(/\/$/, ''), auth: auth ? readJson(info.auth) : null };
}
// token 走 Bearer；jar 收下发的 cookie。redirect 自己处理：外部登录的几跳要逐个看
async function req(base, p, { token, body, cookie } = {}) {
  const r = await fetch(p.startsWith('http') ? p : base + p, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(body ? { Origin: base } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}) } });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, location: r.headers.get('location'), cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}

async function checkAuth(I) {
  const { api, auth } = I;
  const who = async (o) => (await req(api, '/api/auth', o)).json || {};
  const guest = await req(api, '/api/auth');
  check('未登录：回 401，开着多用户', guest.status === 401 && guest.json.kind === 'none' && guest.json.features.multiUser === true);
  check('未登录：读不到管理接口', (await req(api, '/api/admin/users')).status === 404);

  const adm = await req(api, '/api/login', { token: auth.admin.token, body: {} });
  const admin = adm.json?.token;
  check('管理员：访问令牌登录，换成单独的会话', adm.status === 200 && admin && admin !== auth.admin.token && (await who({ token: admin })).kind === 'admin');
  const login = async (role) => (await req(api, '/api/login', { body: { username: auth[role].name, password: auth[role].password } })).json?.token;
  const member = await login('member'), trusted = await login('trusted');
  const m = await who({ token: member }), t = await who({ token: trusted });
  check('成员：账号密码登录', m.kind === 'user' && m.tier === 'user', `${m.user} · ${m.tier}`);
  check('完全信任：账号密码登录', t.kind === 'user' && t.tier === 'pro', `${t.user} · ${t.tier}`);
  check('成员读不到管理接口', (await req(api, '/api/admin/users', { token: member })).status === 404);
  check('密码不对：拒绝', (await req(api, '/api/login', { body: { username: auth.member.name, password: 'wrong-password' } })).status === 401);

  const list = (await req(api, '/api/auth/providers')).json?.providers || [];
  check('登录页列出假的外部登录', list.some((p) => p.key === auth.provider));
  const go = await req(api, '/api/auth/ext/start?p=' + auth.provider);
  const back = go.location ? await req(api, go.location) : {};
  check('外部登录：跳一圈回来是成员，仍在原来的地址', back.status === 302 && String(go.location).startsWith(api) && (await who({ cookie: back.cookie })).user === auth.member.name);

  for (const [who2, token, kind] of [['管理员', admin, 'admin'], ['成员', member, 'user']]) {
    const c = (await req(api, '/api/pair/connect', { token, body: {} })).json || {};
    check(`${who2}出得来配对码`, /^\d{4}\D?\d{4}$/.test(c.codeText || '') && /^<svg/.test(c.svg || ''), c.error || '');
    const r = (await req(api, '/api/pair/redeem', { body: { code: c.code } })).json || {};
    check(`${who2}的配对码换得到登录`, r.ok && (await who({ token: r.token })).kind === kind);
  }
  const web = (await req(api, '/api/pair/new', { body: {} })).json || {};
  await req(api, '/api/pair/scan', { token: member, body: { id: web.id, key: web.key } });
  await req(api, '/api/pair/approve', { token: member, body: { id: web.id, key: web.key } });
  const got = (await req(api, '/api/pair/claim', { body: { id: web.id, claim: web.claim } })).json || {};
  check('扫码登录：手机确认后网页拿到登录', got.ok && got.user === m.uid);

  const second = (await req(api, '/api/login', { token: auth.admin.token, body: {} })).json.token;
  const sess = (await req(api, '/api/admin/admin-sessions', { token: second })).json;
  await req(api, '/api/admin/admin-sessions/revoke', { token: admin, body: { id: sess.current } });
  check('吊销登录后那一端确实退出，别的不受影响', (await who({ token: second })).kind === 'none' && (await who({ token: admin })).kind === 'admin');
  return admin;
}

// 真的增、停、启一个 MCP 服务器和一个插件：改动只许落在实例自己的用户目录里
async function checkAgy(I, token) {
  // 登录在系统凭据管理器里，不随用户目录走，要单独查。进程答过一次请求，状态里才看得出有没有登录
  const get = async (p) => (await req(I.api, '/api/agy/' + p, { token })).json || {};
  await get('sessions?refresh=1');
  const st = await get('status'), quota = await get('quota?force=1');
  check('实例里的 agy 没有登录，读不到本机的账号与额度', st.authState === 'logged_out' && st.account?.authed === false && !st.account.email && !quota.buckets?.length,
    st.running ? '' : 'agy 没在运行');
  const post = async (p, body) => (await req(I.api, '/api/agy/' + p, { token, body })).json || {};
  if ((await post('mcp/add', { name: 'qa-probe', command: 'node', args: ['-v'] })).error) { check('实例里能执行 agy', false, '多半是没装 agy'); return; }
  const off = await post('mcp/toggle', { name: 'qa-probe', enabled: false }), on = await post('mcp/toggle', { name: 'qa-probe', enabled: true });
  check('MCP 服务器在实例里停得掉、启得回', off.items?.[0]?.enabled === false && on.items?.[0]?.enabled === true);
  const plg = mkdtempSync(path.join(os.tmpdir(), 'qa-plugin-'));
  try {
    writeFileSync(path.join(plg, 'plugin.json'), JSON.stringify({ name: 'qa-plugin', version: '1.0.0', description: 'probe' }));
    mkdirSync(path.join(plg, 'commands'));
    writeFileSync(path.join(plg, 'commands', 'probe.md'), 'probe\n');
    const inst = await post('plugins/install', { target: plg });
    const poff = await post('plugins/toggle', { name: 'qa-plugin', enabled: false });
    check('插件在实例里装得上、停得掉', inst.ok && poff.items?.[0]?.enabled === false && String(poff.items[0].path).startsWith(instDir(I.name)), inst.error || '');
  } finally { rmSync(plg, { recursive: true, force: true }); }
  await post('plugins/uninstall', { name: 'qa-plugin' });
  await post('mcp/remove', { name: 'qa-probe' });
}

const before = hostAgy();
try {
  const open = up(false), closed = up(true);
  check('免鉴权：任何请求都是管理员', (await req(open.api, '/api/auth')).json?.kind === 'admin');
  await checkAgy(open);
  await checkAgy(closed, await checkAuth(closed));
} finally {
  if (!a.keep) { dev('stop'); dev('stop', '--auth'); }
}
if (before) check('本机 agy 的 MCP 与插件清单前后一样', JSON.stringify(before) === JSON.stringify(hostAgy()));
else console.log(' · 本机没有 agy，跳过前后对照');
console.log(bad ? `失败 ${bad} 项` : '全过');
process.exitCode = bad ? 1 : 0;
