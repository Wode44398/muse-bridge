// 每一类条目能做的事。actionsOf 列出来（第一个是回车的默认动作），perform 去执行。
// perform 回 { receipt?: { text, undo?, err? }, result?: { title, text }, leave?: true, flow?: 命令（进分步填参数） } 或 null；可以是异步的。
// 这里只接线：真正干活的是各分页现成的函数和操作表里的操作（经 runOp）。
import { ui, screenOn } from '../state.svelte.js';
import { api } from '../api.js';
import { layout } from '../layout.svelte.js';
import { t, tc, tr } from '../i18n.js';
import { agentName, AGENT_ORDER, screenOf } from '../collab/agents.js';
import { openAgentSession } from '../collab/open.js';
import { renameSession } from '../library.svelte.js';
import { setArchivedIds } from '../sessionArchive.svelte.js';
import { soloUrl } from '../solo.js';
import { handleWsx } from '../uiReport.js';
import { attachDescriptorToAgent } from '../fileDrag.js';
import { handoffToClaude, gotoScreen } from '../claudeHandoff.js';
import { openExternalUrl } from '../pluginUi.svelte.js';
import { writeText } from '../selection/actions.js';
import { runOp } from './api.js';
import { gotoSetting } from './settings.js';
import { openPageItem, canWindow, windowPageItem } from './pages.js';
import { noteFile, manualChapter } from './extras.svelte.js';

const A = (id, label, icon, more = {}) => ({ id, label, icon, ...more });
// 系统级小窗没有分页、设置和工作空间：要离开面板去那些地方的动作，交给主窗口做（那边由 relay.js 接）
const away = (m, msg) => { m.relay?.(msg); return { leave: true }; };
const ag = (s) => (s.agent === 'claude' ? {} : { agent: s.agent });

// —— 会话 ——
export const canSplit = (s) => s.agent === 'claude' && ui.screen === 'claude' && layout.w >= 900;
export const canWindowSession = (s) => s.agent === 'claude' && (!!window.BridgeDesktop?.window?.openChat || (!window.BridgeDesktop && !window.AndroidStore));
export const canArchive = () => true;
const canRename = () => true;

function openChatWindow(s) {
  const url = soloUrl(s.id);
  const width = 800, height = Math.max(560, Math.min(920, (window.screen?.availHeight || 900) - 60));
  const x = Math.round(window.screenX + 120), y = Math.round(window.screenY + 80);
  const bd = window.BridgeDesktop;
  if (bd?.window?.openChat) {
    let bg = '';
    try { bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); } catch {}
    return Promise.resolve(bd.window.openChat({ url, key: s.id, title: s.title, x, y, width, height, bg })).then(() => true, () => false);
  }
  let w = null;
  try { w = window.open(url, 'bridge-chat-' + s.id, `popup=yes,width=${width},height=${height},left=${x},top=${y}`); } catch {}
  try { w?.focus(); } catch {}
  return Promise.resolve(!!w);
}

async function setArchived(s, on) {
  if (s.agent === 'claude') return setArchivedIds([s.id], on);
  if (s.agent === 'agy') return api.post(on ? '/api/agy/session/delete' : '/api/agy/session/restore', { id: s.id });
  if (s.agent === 'codex') return api.post('/api/codex/thread/' + (on ? 'archive' : 'unarchive'), { session: s.id });
  return api.post('/api/harness/api/sessions/' + encodeURIComponent(s.id) + '/archive', { on });
}
async function rename(s, title) {
  if (s.agent === 'claude') return renameSession(s.id, title);
  if (s.agent === 'agy') return api.post('/api/agy/session/rename', { id: s.id, title });
  if (s.agent === 'codex') return api.post('/api/codex/thread/rename', { session: s.id, name: title });
  return api.post('/api/harness/api/sessions/' + encodeURIComponent(s.id) + '/rename', { title });
}
/** 这条会话此刻在等的那一项审批（操作 chat.pending）；没有回 null。 */
async function pendingApproval(s) {
  const d = await runOp('chat.pending', { ...ag(s), sessionId: s.id });
  return (d?.pending || []).find((p) => p && (p.kind === 'approval' || p.type === 'approval')) || null;
}

function sessionActions(m, s) {
  const out = [A('open', t('打开'), 'open', { keys: '↵' })];
  if (s.st === 'need' && s.need?.kind === 'approve') out.push(A('approve', t('批准'), 'check', { keys: 'Ctrl ↵' }), A('reject', t('拒绝'), 'x'));
  else if (canSplit(s)) out.push(A('split', t('分屏打开'), 'split', { keys: 'Ctrl ↵' }));
  if (s.st === 'need' && s.need?.kind === 'approve' && canSplit(s)) out.push(A('split', t('分屏打开'), 'split'));
  if (canWindowSession(s)) out.push(A('window', t('在新窗口打开'), 'window'));
  if (s.st !== 'need') out.push(A('say', t('发送消息…'), 'bubble'));
  if (s.st === 'run') out.push(A('stop', t('停止'), 'stop'));
  if (canRename(s)) out.push(A('rename', t('重命名…'), 'pencil'));
  out.push(s.archived ? A('unarchive', t('取消归档'), 'box') : A('archive', t('归档'), 'box'));
  return out;
}

/** 对一条会话做一件事（面板、一句话解析出来的计划都走这里）。sig：面板中途收起就中止，之后不再把人带走。 */
export async function sessionAct(m, s, act, sig = null) {
  if (m.sys && (act === 'open' || act === 'split' || act === 'window')) return away(m, { kind: 'session', act, ref: { agent: s.agent, id: s.id, title: s.title || '', projectId: s.projectId || null } });
  switch (act) {
    case 'open': m.leave(); await openAgentSession({ agent: s.agent, sessionId: s.id, signal: sig, ...m.whence() }); return { leave: true };
    case 'split': {
      m.close();
      // Claude 页接住了（放得下两格）就开在另一格；没接住就照常打开
      const taken = !window.dispatchEvent(new CustomEvent('bridge:split-open', { cancelable: true, detail: { id: s.id, projectId: s.projectId || null } }));
      if (!taken) await openAgentSession({ agent: s.agent, sessionId: s.id });
      return { leave: true };
    }
    case 'window': { m.close(); const ok = await openChatWindow(s); return ok ? { leave: true } : { receipt: { text: t('无法打开新窗口'), err: true } }; }
    case 'approve': case 'reject': {
      const p = await pendingApproval(s);
      if (!p) return sig?.aborted ? null : sessionAct(m, s, 'open', sig);   // 这一项不是面板里批得了的（计划、提问）：进会话处理
      await runOp('chat.answer', { ...ag(s), id: p.id, decision: act === 'approve' ? 'once' : 'deny' });
      m.reloadSoon();
      return { receipt: { text: act === 'approve' ? t('已批准 · {what}', { what: s.need?.what || s.title }) : t('已拒绝 · {what}', { what: s.need?.what || s.title }) } };
    }
    case 'stop': await runOp('chat.stop', { ...ag(s), sessionId: s.id }); m.reloadSoon(); return { receipt: { text: t('已停止 · {title}', { title: s.title }) } };
    case 'archive': case 'unarchive': {
      const on = act === 'archive';
      await setArchived(s, on);
      m.reloadSessions();
      return { receipt: { text: on ? t('已归档 · {title}', { title: s.title }) : t('已取消归档 · {title}', { title: s.title }), undo: async () => { await setArchived(s, !on); m.reloadSessions(); } } };
    }
    case 'say': return { flow: {
      id: 'session.say', label: t('发送消息'), icon: 'bubble', target: s.title,
      params: [{ id: 'text', label: t('内容'), free: true }],
      run: async (mm, a) => { await runOp('chat.send', { ...ag(s), sessionId: s.id, message: a.text }); mm.reloadSoon(); return { receipt: { text: t('已发送到 {title}', { title: s.title }) } }; },
    } };
    case 'rename': return { flow: {
      id: 'session.rename', label: t('重命名'), icon: 'pencil', target: s.title,
      params: [{ id: 'title', label: t('新标题'), free: true, hint: s.title }],
      run: async (mm, a) => { const prev = s.rawTitle || s.title; await rename(s, a.title); mm.reloadSessions(); return { receipt: { text: t('已重命名 · {title}', { title: a.title }), undo: async () => { await rename(s, prev); mm.reloadSessions(); } } }; },
    } };
  }
  return null;
}

// —— 文件 ——
const attachTarget = () => (ui.screen === 'agy' && screenOn('agy') ? 'agy' : 'claude');
async function fileAct(m, f, act) {
  const rel = f.rel, dir = rel.split('/').slice(0, -1).join('/');
  const id = 'pal:' + Date.now();
  noteFile(rel);
  if (m.sys && act !== 'copy') return away(m, { kind: 'file', act, rel });
  switch (act) {
    case 'preview': m.close(); await handleWsx({ op: 'preview', id, at: Date.now(), rel, ws: '' }); return { leave: true };
    case 'reveal': m.leave(); if (ui.screen !== 'files') { await gotoScreen('files'); await new Promise((r) => setTimeout(r, 120)); } await handleWsx({ op: 'goto', id, at: Date.now(), rel: dir, ws: '' }); return { leave: true };
    case 'attach': { const to = attachTarget(); const ok = await attachDescriptorToAgent({ rels: [rel] }, to); return { receipt: ok ? { text: t('已添加到 {agent} 输入框 · {name}', { agent: agentName(to), name: rel.split('/').pop() }) } : { text: t('添加文件失败'), err: true } }; }
    case 'copy': await writeText(rel); return { receipt: { text: t('已复制路径') } };
  }
  return null;
}

// —— 汇总 ——
export function actionsOf(m, it) {
  switch (it.kind) {
    case 'session': return sessionActions(m, it.ref);
    case 'file': return [A('preview', t('预览'), 'eye', { keys: '↵' }), ...(screenOn('claude') || screenOn('agy') ? [A('attach', t('添加到 {agent} 输入框', { agent: agentName(attachTarget()) }), 'clip', { keys: 'Ctrl ↵' })] : []), A('reveal', t('在工作空间定位'), 'folder'), A('copy', t('复制路径'), 'copy')];
    case 'setting': {
      const d = it.ref;
      if (d.ctl === 'toggle') return [A('toggle', d.get() ? t('关闭') : t('开启'), 'switch', { keys: '↵' }), A('goto', t('打开对应设置页'), 'open')];
      if (d.ctl === 'go') return [A('goto', t('打开'), 'open', { keys: '↵' })];
      // 两三个值的：回车换到下一个；多个值的：回车进下一步选
      if (d.ctl === 'seg') { const i = d.options.findIndex((o) => o[0] === d.get()), nx = d.options[(i + 1) % d.options.length]; return [A('set:' + nx[0], t('切换为 {v}', { v: nx[1] }), 'switch', { keys: '↵' }), A('goto', t('打开对应设置页'), 'open')]; }
      return [A('choose', t('选择…'), 'right', { keys: '↵' }), A('goto', t('打开对应设置页'), 'open')];
    }
    case 'cmd': return [A('run', it.ref.params?.length ? t('继续') : t('执行'), it.ref.danger ? 'warn' : 'play', { keys: '↵', danger: !!it.ref.danger && !it.ref.params?.length })];
    case 'page': return [A('open', t('打开'), 'open', { keys: '↵' }), ...(canWindow(it.ref) ? [A('window', t('在新窗口打开'), 'window', { keys: 'Ctrl ↵' })] : [])];
    case 'routine': return [A('fire', t('立即运行'), 'play', { keys: '↵' }), A('pause', it.ref.enabled ? t('暂停') : tc('claude', '恢复'), 'pause'), A('manage', t('打开定时任务'), 'open')];
    case 'manual': return [A('ask', t('由 Claude 解释'), 'send', { keys: '↵' }), A('copy', t('复制'), 'copy')];
    case 'ask': return [
      A('send', t('发送给 {agent} · 新对话', { agent: agentName(m.askAgent) }), 'send', { keys: '↵' }),
      // 有「细看」那一块时换 agent 在那里点（或按 Tab）；没有时列在动作里
      ...(m.narrow ? m.askAgents.filter((a) => a !== m.askAgent).map((a) => A('send:' + a, t('发送给 {agent}', { agent: agentName(a) }), 'agent', { agent: a })) : []),
    ];
    case 'nl': {
      const n = m.nl;
      if (n?.phase === 'plan' && !n.plan.empty) return [A('exec', t('执行'), n.plan.danger ? 'warn' : 'play', { keys: '↵', danger: !!n.plan.danger }), ...(m.canAsk ? [A('ask', t('改为发送给 {agent}', { agent: agentName(m.askAgent) }), 'send')] : [])];
      return m.canAsk ? [A('ask', t('发送给 {agent} · 新对话', { agent: agentName(m.askAgent) }), 'send', { keys: '↵' })] : [];
    }
    case 'ctx': return [A('do', it.title, it.icon, { keys: '↵' })];
    case 'opt': return [A('pick', t('选择'), 'check', { keys: '↵', danger: !!it.ref.danger })];
    case 'more': return [A('more', t('展开'), 'down', { keys: '↵' })];
  }
  return [];
}

export async function perform(m, it, id, sig = null) {
  switch (it.kind) {
    case 'session': return sessionAct(m, it.ref, id, sig);
    case 'file': return fileAct(m, it.ref, id);
    case 'setting': {
      const d = it.ref;
      if (id === 'goto') { if (m.sys) return away(m, { kind: 'setting', secId: d.secId }); m.close(); gotoSetting(d); return { leave: true }; }
      if (id === 'toggle') return m.changeSetting(d, !d.get());
      if (id.startsWith('set:')) return m.changeSetting(d, d.options.find((o) => String(o[0]) === id.slice(4))?.[0]);
      if (id === 'choose') return { flow: { id: 'settings.set:' + d.id, label: d.label, icon: 'sliders', setting: d,
        params: [{ id: 'v', label: d.label, options: () => d.options.map(([v, label]) => ({ id: String(v), label, on: d.get() === v, value: v })) }],
        run: (mm, a) => mm.changeSetting(d, d.options.find((o) => String(o[0]) === a.v)?.[0]) } };
      return null;
    }
    case 'cmd': return m.sys && it.ref.leaves ? away(m, { kind: 'cmd', id: it.ref.id }) : { flow: it.ref };
    case 'page': if (m.sys) return away(m, { kind: 'page', act: id, id: it.ref.id }); m.leave(); if (id === 'window') await windowPageItem(it.ref); else await openPageItem(it.ref, { ...m.whence(), signal: sig }); return { leave: true };
    case 'routine': {
      const r = it.ref;
      if (id === 'manage') { if (m.sys) return away(m, { kind: 'routine' }); m.leave(); if (screenOn('claude')) await gotoScreen('claude'); ui.routinesOpen = true; return { leave: true }; }
      if (id === 'fire') { await api.runRoutine(r.id); m.reloadSoon(); return { receipt: { text: t('已运行 · {name}', { name: r.name || '' }) } }; }
      if (id === 'pause') { const prev = !!r.enabled; await api.updateRoutine({ id: r.id, enabled: !prev }); m.reloadRoutines(); return { receipt: { text: prev ? t('已暂停 · {name}', { name: r.name || '' }) : t('已恢复 · {name}', { name: r.name || '' }), undo: async () => { await api.updateRoutine({ id: r.id, enabled: prev }); m.reloadRoutines(); } } }; }
      return null;
    }
    case 'manual': {
      const x = it.ref;
      const md = x.markdown || await manualChapter(x.id);
      if (id === 'copy') { await writeText(md); return { receipt: { text: t('已复制') } }; }
      if (sig?.aborted) return null;
      const ask = t('解释一下 bridge 手册里的这一节：{title}', { title: x.title }) + '\n\n' + md.slice(0, 6000);
      if (m.sys) return away(m, { kind: 'handoff', text: ask });
      m.close(); handoffToClaude(ask); return { leave: true };
    }
    case 'ask': return m.ask(it.title, id.startsWith('send:') ? id.slice(5) : m.askAgent, sig);
    case 'nl': {
      if (id === 'exec') { const plan = m.nl.plan; m.clearInput(); return plan.run(sig); }
      return m.ask(it.title, m.askAgent, sig);
    }
    case 'ctx': return m.ctxAct(it.act);
    case 'opt': return m.pickOption(it.ref);
    case 'more': m.expand(it.group); return null;
  }
  return null;
}

/** 一句话任务能发给谁：对这个身份开着的那几家（dimensio 只能从它自己的会话里收消息，不在此列）。 */
export const askAgents = () => AGENT_ORDER.filter((a) => a !== 'dimensio' && screenOn(screenOf(a)));
export { openExternalUrl, tr };
