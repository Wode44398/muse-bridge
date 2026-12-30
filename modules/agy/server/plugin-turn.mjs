// ctx.chat.run({ agent:'agy' }) 的执行器（核心 src/plugins/chat-engine.mjs 按扩展的 pluginTurn 钩子取用）。
// 走的就是对话页那条 runAgyChat，只是没有 SSE 响应：谁也没在看，要批准的直接拒、提问直接取消。
// 权限模式每轮都写死 default：不写的话，用户设置或会话侧车里存的 bypass 会让插件借用户的放行去跑命令、改文件。
import { realpathSync, statSync } from 'node:fs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { getLiveGens, genSubscribe } from '@bridge/core/runtime/gen.mjs';
import { isPathInside } from '@bridge/core/runtime/http-file.mjs';
import { acpHolding } from './acp/index.mjs';
import { runAgyChat } from './agents/agy.mjs';
import { collectExtraDirs, resolveContinueTarget, resolveNewTarget } from './agents/agy/work-dir.mjs';
import { uploadDirsForAttachments } from './agents/agy/attachment-dirs.mjs';
import { liveGen } from './collab/common.mjs';
import { agyGenKey } from './presence.mjs';
import { NOT_LENT } from './pool/lend.mjs';
import { hideAgySession, restoreAgySession } from './session-actions.mjs';
import { getSessionMeta } from './sessions.mjs';
import { backgroundWorking } from './subagent-monitor.mjs';
import { backgroundBusy, readSubagentTree } from './subagents.mjs';
import { loadAgySettings } from './settings.mjs';
import { refusalOf } from './tenants.mjs';

/** 这个身份为什么不能给插件跑 agy：{ title, message }（写给管理员看，讲清怎么办）；能跑回 null。 */
export function refusal(ctx) {
  if (boxed(ctx)) {
    return { title: '该账号运行在成员沙箱中，插件无法以其身份使用 Antigravity', message: '此服务器启用了成员沙箱，成员账号与服务账号都在沙箱中运行。请在插件设置中改选服务器主机（授权字段须写 allowHost: true）' };
  }
  const no = refusalOf(ctx);
  if (no === NOT_LENT) {
    return { title: '该账号不能使用服务器的 Antigravity', message: '请由服务器主机打开「向成员提供 Antigravity」，或在插件设置中改选服务账号' };
  }
  if (no) return no;
  return ctx?.allowAgy ? null : { title: '该账号未开通 Antigravity', message: '请由管理员为该账号勾选 Antigravity（未启用成员沙箱时，账号还须为完全信任），或在插件设置中改选服务账号' };
}

const failed = (text, extra = {}) => ({
  sessionId: null, text, isError: true, files: [], answer: text, notes: [], costUsd: 0, aborted: false, startupReason: '', ...extra,
});

// 成员只能附自己够得到的文件；管理员本来就能附任意路径
function checkAttachments(ctx, files, roots) {
  for (const file of files) {
    let real = '';
    try { real = realpathSync(file); if (!statSync(real).isFile()) real = ''; } catch {}
    if (!real) return '附件不存在：' + file;
    if (ctx.kind !== 'admin' && !roots.some((r) => r && isPathInside(real, r))) return '附件不在该账号的文件夹内：' + file;
  }
  return '';
}

/** 跑一轮，返回同 runtime/headless-turn.mjs。text 帧是增量，到一段发一段。 */
export async function run(ctx, o) {
  const no = refusal(ctx);
  if (no) return failed(`${no.title}。${no.message}`);
  const sid = o.resume || '';
  const settings = loadAgySettings(ctx.agyDir);
  const savedMeta = sid ? getSessionMeta(ctx.agyDir, sid) : null;
  if (sid && (!savedMeta || savedMeta.deleted)) return failed('会话已被删除', { startupReason: 'resume_target_not_found' });

  const target = sid ? await resolveContinueTarget(ctx, sid, { settings, savedMeta }) : resolveNewTarget(ctx, { parsed: { agyStandalone: true }, settings });
  if (target.error) return failed(target.error);
  // 设置里的默认附加目录不带给插件：那是用户给自己开的口子
  const dirs = collectExtraDirs(ctx, { settings, savedMeta }).dirs;
  const files = o.attachments || [];
  const bad = checkAttachments(ctx, files, [ctx.uploads, ctx.cwd, target.workDir, ...dirs]);
  if (bad) return failed(bad);
  dirs.push(...uploadDirsForAttachments(ctx, files, [target.workDir, ...dirs]));
  if (o.signal?.aborted) return failed('已取消', { aborted: true });

  const family = { origin: { kind: 'plugin', plugin: o.plugin || '', label: o.title || '' } };
  let sessionId = sid || null;
  const note = (id) => { sessionId = id; try { o.onInit?.(id); } catch {} };
  const done = runAgyChat(null, null, {
    message: o.prompt, promptNote: o.append,
    sessionId: sid || null, cwd: target.workDir, projectId: target.projectId || null,
    model: o.model || undefined, thoughtLevel: o.effort || undefined, mode: 'default',
    additionalDirectories: dirs, attachments: files, family, unattended: true, background: o.background === true && !sid, ctx, onSession: note,
  });
  // runAgyChat 在第一个 await 之前就登记了 gen；没登记 = 当场拒了（进程起不来、同会话已有一轮），没有响应可回
  const gen = getLiveGens(agyGenKey(ctx.key || 'admin')).find((g) => g.family === family);
  if (!gen) { await done.catch(() => {}); return failed(sid && liveGen(ctx, sid) ? '该会话正在运行，请稍后再试' : 'Antigravity 暂时不可用，请稍后再试', { sessionId }); }
  follow(gen, (evt) => {
    if (evt.type === 'text' && evt.text) o.onEvent?.({ type: 'text', text: evt.text });
    else if (evt.type === 'tool') o.onEvent?.({ type: 'tool', name: evt.tool?.name || evt.tool?.title || '', input: evt.tool?.args || {} });
  });
  const stop = () => { try { gen.abort.abort(); } catch {} };
  o.signal?.addEventListener('abort', stop, { once: true });
  if (o.signal?.aborted) stop();
  try { await Promise.all([gen.settled, done]); }
  catch (err) { return failed(err?.message || 'Antigravity 出错', { sessionId }); }
  finally { o.signal?.removeEventListener('abort', stop); }

  const end = gen.events.findLast((e) => e.type === 'done' || e.type === 'error' || e.type === 'interrupted');
  const result = String(end?.result || '');
  const ok = end?.type === 'done';
  const aborted = !!o.signal?.aborted || end?.type === 'interrupted';
  // 失败时把原因当正文交回去：插件读到的 result.text 就是它
  const text = ok ? result : end?.message || result || (aborted ? '已停止' : 'Antigravity 没有返回结果');
  return {
    sessionId: end?.sessionId || sessionId, text, isError: !ok, files: end?.attachments || [],
    answer: text, notes: [], costUsd: 0, aborted, startupReason: '',
  };
}

// 把 gen 的事件流当成一个订阅者读：形状同 HTTP 响应，只收 data 帧
function follow(gen, onEvt) {
  genSubscribe(gen, {
    writableEnded: false,
    write(s) {
      if (!String(s).startsWith('data: ')) return true;
      try { onEvt(JSON.parse(String(s).slice(6))); } catch {}
      return true;
    },
    end() { this.writableEnded = true; },
    on() { return this; },
  });
}

// 隐藏会发 session/close，正在跑的一轮和还在干活的后台子代理会被一起停掉（collab/manage.mjs 的归档同样只在空闲时做）。
// 已经干完、只是没回收的子代理不算：算的话，用过子代理的会话就再也归档不了
const working = (ctx, sid) => !!liveGen(ctx, sid) || backgroundWorking(ctx.key || 'admin', sid)
  || acpHolding(ctx, sid).some((c) => backgroundBusy(readSubagentTree(c.dataDir, sid)));

/** 归档 / 恢复：agy 的归档就是隐藏（侧栏「已隐藏」里能找回）。返回是否成了；会话正在运行时不归档。 */
export async function archive(ctx, sid, on) {
  const meta = getSessionMeta(ctx.agyDir, sid);
  if (!meta || meta.deleted || (on && working(ctx, sid))) return false;
  if (on) await hideAgySession(ctx, sid); else restoreAgySession(ctx, sid);
  return !!getSessionMeta(ctx.agyDir, sid)?.hidden === on;
}

/** 这个身份名下、由这个插件开的会话吗。 */
export const opened = (ctx, sid, plugin) => { const o = getSessionMeta(ctx.agyDir, sid)?.origin; return o?.kind === 'plugin' && o.plugin === plugin; };

export const agyPluginTurn = { refusal, run, opened, archive };
