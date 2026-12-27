// 项目对话的概览接口（运行档位 › 项目，runtime/project-mode.mjs；前端 SessionRail 的项目卡片）：
//   GET  /api/claude/project?session=<项目对话>                 → { instructions, paused, memory:[{name,size,at}], limits:{ maxLive, daily, dailyLeft } }
//   POST /api/claude/project        { session, instructions?, paused? } → 同上（暂停 = 停下项目对话和它所有在跑的讨论串、不再开新的；恢复 = 把攒着的汇报送进去）
//        （12-04 前还收 threadModel / threadEffort，已删：讨论串的模型、档位由协调者按难度逐条定，旧客户端发来的忽略）
//   POST /api/claude/project/resolve { session, thread, resolved }      → { ok, resolved }（讨论串标为已解决 / 重新打开）
//   GET  /api/claude/project/memory?session=&name=             → { name, content }
//   POST /api/claude/project/memory { session, name, content | null }   → { ok, memory }（null = 删掉）
// 讨论串列表本身走会话信息面板那份（/api/claude/session-rail 的 family，项目对话里多带 waiting / resolved / at）。
// 变化经总线推 {type:'project', sessionId}，别的设备上的概览跟着重拉。身份门同会话工具：管理员与有 shell 的身份。
import { statSync, openSync, readSync, closeSync } from 'node:fs';
import { readBody } from '../runtime/body.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { ID_RE } from '../jsonfile.mjs';
import { policyFor } from '../runtime/dispatch-policy.mjs';
import { dispatchScopes } from '../runtime/claude-turn-settings.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { findGenBySession } from '../runtime/gen.mjs';
import { cancelNetResume } from '../runtime/net-resume.mjs';
import * as claudeProjects from '../claude-projects.mjs';
import { childrenOf, familyLink, wakeSoon, sessionTitleOf, defuseEnvelopes, envelopeNonce, agentOf } from '../runtime/session-family.mjs';
import { getDriver, driverAvailable, labelOf } from '../collab/drivers.mjs';
import { isProjectSession, projectState, updateProject, projectSettings, dailyThreadsLeft, memoryList, memoryRead, memoryWrite, memoryNameOk, INSTRUCTIONS_MAX } from '../runtime/project-mode.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

// —— 转成项目（档位菜单里普通对话的「转成项目」，routes/chat.mjs 调）——
// 新的项目对话以原会话为背景：首条消息前面附一张「原会话」卡（<session-message relation="source" kind="brief">）。
// 主机管理员给原会话 transcript 的路径，协调者自己用 Read / Grep 去读；沙箱身份的 transcript 在自己的配置目录里（围栏外读不到），
// 改附一份最近对话的摘录。拿不到原会话返回 ''（照普通项目对话开）。
const DIGEST_MAX = 12000;
function transcriptDigest(file) {
  let lines = [];
  try {
    const size = statSync(file).size, len = Math.min(size, 4 * 1024 * 1024);
    const fd = openSync(file, 'r'); const buf = Buffer.alloc(len);
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
    lines = buf.toString('utf8').split('\n');
  } catch { return ''; }
  const out = [];
  for (const s of lines) {
    if (!s.includes('"message"')) continue;
    let o; try { o = JSON.parse(s); } catch { continue; }
    if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta) continue;
    const c = o.message && o.message.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
    if (text.trim()) out.push((o.type === 'user' ? '用户：' : 'Claude：') + text.trim());
  }
  const all = out.join('\n\n');
  return all.length > DIGEST_MAX ? '…\n' + all.slice(-DIGEST_MAX) : all;
}
export async function projectSourceNote(ctx, srcSid) {
  const p = claudeProjects.locateSessionPaths(ctx.claudeProjects, claudeProjects.identityCtx(ctx), srcSid);
  if (!p || !p.file) return '';
  const title = String(await sessionTitleOf(ctx, srcSid) || '').replace(/"/g, "'").slice(0, 80);
  let body;
  if (ctx.kind === 'admin' && !ctx.sandbox) {
    body = `这条项目对话是从会话「${title || srcSid.slice(0, 8)}」转来的。原会话的完整记录在 ${p.file}（JSONL，每行一条消息，正文在 message.content 里）：先用 Read 读它（文件大就分段读、用 Grep 找关键处），弄清目标、已经做了什么、还剩什么。`;
  } else {
    const d = transcriptDigest(p.file);
    if (!d) return '';
    body = `这条项目对话是从会话「${title || srcSid.slice(0, 8)}」转来的，下面是原会话最近的对话摘录：\n\n${d}`;
  }
  return `<session-message from="${srcSid}" name="" title="${title}" relation="source" kind="brief" nonce="${envelopeNonce()}">\n${defuseEnvelopes(body)}\n</session-message>`;
}

function viewOf(ctx, sid) {
  const st = projectState(ctx, sid);
  const { maxLive, daily } = projectSettings(ctx);
  let auto = false;
  try { auto = dispatchScopes(policyFor(ctx)).session; } catch {}
  return {
    instructions: st.instructions, paused: st.paused, memory: memoryList(ctx, sid),
    // 讨论串的模型 / 档位不再定死（12-04）：auto = 子 agent 调用策略的「发起新会话」范围开着（协调者按难度写 auto:<档>）；
    // 否则协调者自己按难度挑，不给就跟协调者。概览里只读显示这一句
    thread: { auto },
    limits: { maxLive, daily, dailyLeft: Math.max(0, dailyThreadsLeft(ctx)), instructionsMax: INSTRUCTIONS_MAX },
  };
}
// 暂停：项目对话和它在跑的讨论串当场停下（硬停，同输入框的停止）。
// 别家的讨论串（Antigravity / Codex / dimensio，协作第 4 期 7.5 第 1 条）：gen 表里查不到它们的轮，改调那一家驱动的 stop
//（驱动声明了 caps.stop、这个身份能用才调；每家最多等 STOP_WAIT_MS，等不到按没停算）。返回停下了几个。
const STOP_WAIT_MS = 5000;
async function stopForeign(ctx, agent, id) {
  const d = getDriver(agent);
  if (!d || !(d.caps && d.caps.stop) || typeof d.stop !== 'function' || !driverAvailable(ctx, d)) return false;
  let timer = null;
  try {
    const r = await Promise.race([
      Promise.resolve().then(() => d.stop(ctx, id)),
      new Promise((res) => { timer = setTimeout(() => res(null), STOP_WAIT_MS); if (timer.unref) timer.unref(); }),
    ]);
    if (!r) console.warn(`[project] 暂停时没停下 ${labelOf(agent)} 讨论串 ${String(id).slice(0, 8)}：那一家没答`);
    return !!(r && r.ok && r.wasRunning !== false);
  } catch (e) {
    console.warn(`[project] 暂停时停 ${labelOf(agent)} 讨论串出错：`, (e && e.message) || e);
    return false;
  } finally { if (timer) clearTimeout(timer); }
}
async function stopAll(ctx, sid) {
  let n = 0;
  const foreign = [];
  for (const id of [sid, ...childrenOf(ctx, sid).map((c) => c.id)]) {
    const agent = id === sid ? 'claude' : agentOf(ctx, id);
    if (agent !== 'claude') { foreign.push(stopForeign(ctx, agent, id)); continue; }
    cancelNetResume(ctx.key, id);   // 在等网络恢复的也别再自己开跑
    const g = findGenBySession(ctx.key, id);
    if (!g || g.done) continue;
    try { if (typeof g.hardStop === 'function') g.hardStop(); else g.abort.abort(); n++; } catch {}
  }
  for (const ok of await Promise.all(foreign)) if (ok) n++;
  return n;
}
// 讨论串 id 的格式按那一家的 caps.idRe 认（第 12 节第 6 条：别家的会话不一定是十六进制 UUID）：Claude 仍是 ID_RE
const LOOSE_SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
function threadIdOk(ctx, tid) {
  if (!LOOSE_SID_RE.test(tid)) return false;
  const agent = agentOf(ctx, tid);
  if (agent === 'claude') return ID_RE.test(tid);
  let re = null;
  try { re = getDriver(agent)?.caps?.idRe; } catch { re = null; }
  return re instanceof RegExp ? re.test(tid) : true;
}

export function registerProjectModeRoutes(router, { identify }) {
  const projCtx = (req, res) => {
    const who = identify(req);
    if (!who || who.kind === 'none' || who.kind === 'share') { json(res, 401, { error: 'unauthorized' }); return null; }
    const ctx = contextFor(who);
    if (ctx.snap || !(ctx.kind === 'admin' || ctx.shell)) { json(res, 403, { error: 'forbidden' }); return null; }
    return ctx;
  };
  const bodyOf = async (req, res) => { try { return JSON.parse(await readBody(req, 256 * 1024)); } catch { json(res, 400, { error: 'bad json' }); return null; } };
  // 只认这个身份自己的项目对话
  const projectSid = (ctx, res, v) => {
    const sid = String(v || '');
    if (!ID_RE.test(sid)) { json(res, 400, { error: 'bad session' }); return null; }
    if (!isProjectSession(ctx, sid)) { json(res, 404, { error: '此对话不是项目对话' }); return null; }
    return sid;
  };
  const changed = (ctx, sid, extra = {}) => busPublish(ctx.key, { type: 'project', sessionId: sid, at: Date.now(), ...extra });

  router.on('GET', '/api/claude/project', (req, res, url) => {
    const ctx = projCtx(req, res); if (!ctx) return;
    const sid = projectSid(ctx, res, url.searchParams.get('session')); if (!sid) return;
    json(res, 200, viewOf(ctx, sid));
  });

  router.on('POST', '/api/claude/project', async (req, res) => {
    const ctx = projCtx(req, res); if (!ctx) return;
    const b = await bodyOf(req, res); if (!b) return;
    const sid = projectSid(ctx, res, b.session); if (!sid) return;
    const before = projectState(ctx, sid);
    const patch = {};
    if (typeof b.instructions === 'string') {
      if (b.instructions.length > INSTRUCTIONS_MAX) return json(res, 400, { error: `项目说明最多 ${INSTRUCTIONS_MAX} 字` });
      patch.instructions = b.instructions;
    }
    if (typeof b.paused === 'boolean') patch.paused = b.paused;
    updateProject(ctx, sid, patch);
    let stopped = 0;
    if (patch.paused === true && !before.paused) stopped = await stopAll(ctx, sid);
    if (patch.paused === false && before.paused) wakeSoon(ctx, sid);
    changed(ctx, sid);
    json(res, 200, { ok: true, stopped, ...viewOf(ctx, sid) });
  });

  router.on('POST', '/api/claude/project/resolve', async (req, res) => {
    const ctx = projCtx(req, res); if (!ctx) return;
    const b = await bodyOf(req, res); if (!b) return;
    const sid = projectSid(ctx, res, b.session); if (!sid) return;
    const tid = String(b.thread || '');
    if (!LOOSE_SID_RE.test(tid) || familyLink(ctx, tid)?.parent !== sid || !threadIdOk(ctx, tid)) return json(res, 404, { error: '该讨论串不属于此项目' });
    const st = updateProject(ctx, sid, { resolve: { id: tid, value: b.resolved === true } });
    changed(ctx, sid, { thread: tid });
    json(res, 200, { ok: true, resolved: st.resolved[tid] === true });
  });

  router.on('GET', '/api/claude/project/memory', (req, res, url) => {
    const ctx = projCtx(req, res); if (!ctx) return;
    const sid = projectSid(ctx, res, url.searchParams.get('session')); if (!sid) return;
    const name = String(url.searchParams.get('name') || '');
    if (!memoryNameOk(name)) return json(res, 400, { error: 'bad name' });
    const content = memoryRead(ctx, sid, name);
    if (content === null) return json(res, 404, { error: '未找到该篇记忆' });
    json(res, 200, { name, content });
  });

  router.on('POST', '/api/claude/project/memory', async (req, res) => {
    const ctx = projCtx(req, res); if (!ctx) return;
    const b = await bodyOf(req, res); if (!b) return;
    const sid = projectSid(ctx, res, b.session); if (!sid) return;
    const r = memoryWrite(ctx, sid, String(b.name || ''), b.content === null ? null : String(b.content ?? ''));
    if (!r.ok) return json(res, 400, { error: r.error });
    changed(ctx, sid, { memory: true });
    json(res, 200, { ok: true, memory: memoryList(ctx, sid) });
  });
}
