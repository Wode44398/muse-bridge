// 控制台「用户」页里和账号生命周期、开放范围有关的接口（开源路线 S2-2 / S2-3 / S2-4）。
// 由 routes/admin.mjs 在用户管理那一段里挂上，闸门、审计、改完推 me.changed 都复用那边的。
//
//   GET  /api/admin/access            「给别人用」开关：运行中 / 已保存（重启后）的取值、部署形态、隔离等级与可放心发的档位、
//                                     待确认的完全信任账号
//   POST /api/admin/access            { multiUser } 写进 config.json 的 features.multiUser（与 S1-7「给谁用」是同一个设置），
//                                     重启后生效——FEATURES 启动时冻结，运行中切换会让一半的路由看到旧值
//                                     部署方接管时（见 audienceManaged）一律拒绝，GET 带 managed:{ hint }，控制台只读显示
//   POST /api/admin/access/box        { enabled, confirm? } 成员沙箱（runtime/member-box.mjs）开关，重启后生效。关闭前成员若登录过自己的账号，
//                                     先回 needConfirm：没有沙箱时有命令行的成员读得到服务器上的文件，那些凭据必须一起删掉
//   POST /api/admin/access/box/agent  { agent, open } 成员沙箱里放不放开 Codex / Antigravity，重启后生效：正在跑的进程与登录状态由重启一并收走
//   POST /api/admin/access/box/check  重新自检，回最新状态
//   POST /api/admin/user/trust-ack    { name } 确认保留完全信任（N12：老账号逐个确认，不自动降级）
//   POST /api/admin/user/rename       { name, newName } 改登录名（账号 id、目录、会话、设备都不动）
//   POST /api/admin/invite/revoke     { code } 作废一张还没用的邀请码
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import * as cfg from '../config/index.mjs';
import { BOX_DEFAULT_AGENTS } from '../config/agents.mjs';
import { fleetAllows, fleetManaged } from '../config/fleet.mjs';
import { moduleOffered } from '../modules/registry.mjs';
import * as users from '../users.mjs';
import { isolationInfo } from '../runtime/isolation.mjs';
import { boxAgents, boxReady, boxSetting, boxState, checkBox, withBoxAgent, withBoxEnabled } from '../runtime/member-box.mjs';
import { dropAllMembers, membersWithOwn, ownAdapters } from '../runtime/member-accounts.mjs';
import { ownerKey } from '../runtime/principal.mjs';
import { forgetAccounts } from '../runtime/status.mjs';
import { supervisor } from '../runtime/service-control.mjs';

const { FEATURES, CONFIG_PATH } = cfg;

function readConfigRaw() {
  const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^﻿/, ''));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('config.json 不是一个 JSON 对象');
  return raw;
}

// config.json 里 features.multiUser 显式写的值；没写 null。
function savedMultiUser() {
  try { const f = readConfigRaw().features; return f && typeof f.multiUser === 'boolean' ? f.multiUser : null; } catch { return null; }
}

// 只改 features.<name> 这一个键，其余原样；读不出来就拒绝（绝不拿空对象覆盖整份配置）。临时档 + 改名，防写一半。
export function writeFeature(name, value) {
  let raw;
  try { raw = readConfigRaw(); } catch (e) { return { error: '无法读取 config.json，未作任何更改：' + (e?.message || e) }; }
  raw.features = { ...(raw.features && typeof raw.features === 'object' ? raw.features : {}), [name]: value };
  return saveConfig(raw);
}
function saveConfig(raw) {
  try {
    const tmp = CONFIG_PATH + '.tmp';
    writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
    renameSync(tmp, CONFIG_PATH);
  } catch (e) { return { error: '写入 config.json 失败：' + (e?.message || e) }; }
  return { ok: true };
}

// 「给谁用」由部署方接管（2026-10-27，Muse 同步第 20 条）：部署脚本自己管多人 / 单人（比如 Muse Bridge 的 bootstrap.sh
// set-users 直接改 features.multiUser，界面上改了会被下次 install / update 盖掉），就声明一句「该怎么切换」：
//   环境变量 BRIDGE_AUDIENCE_HINT（写在服务单元里，同 BRIDGE_UPDATE_HINT），其次 config.json 的 "audienceHint"。
// 值是给管理员看的一句中文原话（如「要切换，在 Muse 里说『改成多人用』或『改成自己用』。」），英文界面由前端字典 tr() 翻译。
// 声明了：GET 带 managed:{ hint }，控制台把开关换成徽标 + 这句话；POST 拒绝改动。没声明 = null，照旧可切换。
export function audienceManaged({ env = process.env, config = null } = {}) {
  let hint = String(env.BRIDGE_AUDIENCE_HINT || '').trim();
  if (fleetManaged(env)) return { hint: hint || '此实例的使用范围由托管平台管理。' };
  if (!hint) {
    let c = config;
    if (!c) { try { c = readConfigRaw(); } catch { c = {}; } }
    hint = typeof c.audienceHint === 'string' ? c.audienceHint.trim() : '';
  }
  return hint ? { hint } : null;
}

// 成员沙箱：现在的状态与自检逐项结果、存着的开关（和现在跑着的不一致 = 待重启）
function boxView() {
  const st = boxState();
  let saved; try { saved = readConfigRaw().memberBox; } catch {}
  const s = boxSetting(saved), now = boxAgents(), next = boxAgents(saved ?? false);
  // 没开多用户时沙箱恒为不开（boxWanted），存着「启用」也不算待重启
  const agents = BOX_DEFAULT_AGENTS.filter((id) => fleetAllows(id) && moduleOffered(id)).map((id) => ({ id, open: next.includes(id), pendingRestart: now.includes(id) !== next.includes(id) }));   // open：存着的，重启后生效
  return { state: st.state, reason: st.reason, checks: st.checks.map((c) => ({ id: c.id, ok: c.ok, detail: c.detail })), at: st.at, enabled: s.saved, locked: s.locked, supported: process.platform === 'linux', own: membersWithOwn(), agents, pendingRestart: (FEATURES.multiUser && !s.locked && s.saved !== (st.state !== 'off')) || (st.state !== 'off' && agents.some((a) => a.pendingRestart)) };
}
function writeBox(change) {
  let raw;
  try { raw = readConfigRaw(); } catch (e) { return { error: '无法读取 config.json，未作任何更改：' + (e?.message || e) }; }
  raw.memberBox = change(raw.memberBox);
  return saveConfig(raw);
}

export function accessState() {
  const saved = savedMultiUser();
  const deploy = cfg.DEPLOY || null;
  const fallback = deploy && typeof deploy.multiUserDefault === 'boolean' ? deploy.multiUserDefault : FEATURES.multiUser;
  const next = fleetManaged() ? FEATURES.multiUser : typeof saved === 'boolean' ? saved : fallback;
  const pending = users.listUsers().filter((u) => u.trustPending).map((u) => ({ id: u.id, name: u.name }));
  return {
    multiUser: FEATURES.multiUser,            // 现在生效的
    next,                                     // 重启后生效的
    pendingRestart: next !== FEATURES.multiUser,
    saved,
    deploy: deploy ? { profile: deploy.profile, label: deploy.label, labelEn: deploy.labelEn } : null,
    isolation: isolationInfo({ boxed: boxReady() }),
    box: boxView(),
    trustPending: pending,
    supervisor: supervisor() || null,
    managed: audienceManaged(),               // 部署方接管时 { hint }，否则 null
  };
}

// userAction / touched 来自 routes/admin.mjs：闸门 + 解析请求体 + 审计（成功的动作按路由名落 _system/audit）；改完推 me.changed。
export function registerAccountAdminRoutes(router, { gate, userAction, touched }) {
  const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };

  router.on('GET', '/api/admin/access', (req, res) => {
    if (!gate(req, res)) return;
    J(res, 200, accessState());
  });

  router.on('POST', '/api/admin/access', userAction((b) => {
    const m = audienceManaged();
    if (m) return { error: '多用户设置由部署方管理，此处无法修改：' + m.hint, managed: m };
    if (typeof b.multiUser !== 'boolean') return { error: '缺少 multiUser（true / false）' };
    const w = writeFeature('multiUser', b.multiUser);
    if (w.error) return w;
    return { ok: true, ...accessState() };
  }));

  router.on('POST', '/api/admin/access/box', userAction((b) => {
    if (typeof b.enabled !== 'boolean') return { error: '缺少 enabled（true / false）' };
    if (boxSetting().locked) return { error: '成员沙箱由部署环境变量 BRIDGE_MEMBER_BOX 指定，此处无法修改' };
    const members = b.enabled ? 0 : membersWithOwn();
    if (members && b.confirm !== true) return { ok: false, needConfirm: true, members };
    const w = writeBox((v) => withBoxEnabled(v, b.enabled));
    if (w.error) return w;
    if (members) { forgetAccounts(dropAllMembers()); for (const u of users.listUsers()) for (const [agent, a] of ownAdapters()) Promise.resolve(a.released({ kind: 'user', user: u.id, key: ownerKey('user', u.id) })).catch((e) => console.error(`[member-box] ${agent} 的成员进程没收干净：`, e?.code || e?.name || 'Error')); }
    return { ok: true, ...accessState() };
  }));
  router.on('POST', '/api/admin/access/box/agent', userAction((b) => {
    if (!BOX_DEFAULT_AGENTS.includes(b.agent) || typeof b.open !== 'boolean') return { error: '缺少 agent 或 open（true / false）' };
    const w = writeBox((v) => withBoxAgent(v, b.agent, b.open));
    return w.error ? w : { ok: true, ...accessState() };
  }));
  router.on('POST', '/api/admin/access/box/check', userAction(async () => { await checkBox(); return { ok: true, ...accessState() }; }));

  router.on('POST', '/api/admin/user/trust-ack', userAction((b) => touched(b, users.ackTrust(String(b.name || '')))));

  router.on('POST', '/api/admin/user/rename', userAction((b) => {
    const r = users.renameUser(String(b.name || ''), String(b.newName || ''));
    // owner 键认的是 id，改名不换键：推一条 me.changed 让他在线的页面刷新显示的名字。
    if (!r.error) touched({ name: r.id }, r);
    return r;
  }));

  router.on('POST', '/api/admin/invite/revoke', userAction((b) => users.revokeInvite(String(b.code || ''))));
}
