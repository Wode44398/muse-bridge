// 面板里的命令，三个来源并成一张表：
//   ① 常用的几条（下面的 LOCAL）：有专门的分步填法，底下调的仍是操作表里那条操作或界面上现成的函数；
//   ② 操作表（GET /api/palette/ops）：给 agent 用的那一张，登记一次、这里自动多一条。必填参数按类型一步步问；
//      必填参数是对象 / 数组的那几条面板里填不了，不列（agent 照用）；
//   ③ 插件登记的面板命令（ctx.ui.command 的 palette: true）。
//
// 一条命令：{ id, group, label, keys, icon, danger?, params?: [{ id, label, hint?, free?, options?(m, args) }], run(m, args) }
//   run 可以是异步的；回 { receipt?: { text, undo? }, result?: { title, text }, leave?: true（离开面板去了别处） }
import { ui, me, screenOn, toggleTheme } from '../state.svelte.js';
import { api } from '../api.js';
import { t, tr } from '../i18n.js';
import { agentName, AGENT_ORDER, screenOf } from '../collab/agents.js';
import { paletteCommands, runPluginUi } from '../pluginUi.svelte.js';
import { handoffToClaude, gotoScreen } from '../claudeHandoff.js';
import { newConversation } from '../chat.svelte.js';
import { openSettings } from '../settingsNav.svelte.js';
import { schedText } from '../routineText.js';
import { parseSchedule } from './schedule.js';
import { listOps, runOp } from './api.js';
import { CMD_KEYS, WHEN_PRESETS } from './aliases.js';

export const cmds = $state({ ops: [], loadedAt: 0 });
let inflight = null;
/** 取操作表（一分钟内不重取：它跟着身份和插件开关变，但不常变）。 */
export function loadOps() {
  if (inflight || me.kind === 'none') return inflight || Promise.resolve();
  if (cmds.loadedAt && Date.now() - cmds.loadedAt < 60_000) return Promise.resolve();
  inflight = listOps().then((ops) => { cmds.ops = ops; cmds.loadedAt = Date.now(); }).finally(() => { inflight = null; });
  return inflight;
}


const confirm = (yes) => () => [{ id: 'yes', label: yes, danger: true }, { id: 'no', label: t('取消') }];
const routineAgents = () => ['claude', 'dimensio'].filter((a) => screenOn(screenOf(a))).map((a) => ({ id: a, label: agentName(a), agent: a }));

function local(m) {
  const L = [];
  if (screenOn('claude')) L.push({ id: 'chat.new', group: t('会话'), label: t('新建 Claude 对话'), icon: 'plus', leaves: true,
    run: async () => { await gotoScreen('claude'); try { newConversation(); } catch {} return { leave: true }; } });
  L.push({ id: 'sessions.stopAll', group: t('会话'), label: t('停止全部运行中的会话'), icon: 'stop', danger: true,
    params: [{ id: 'ok', label: t('确认'), options: () => confirm(t('停止 {n} 个会话', { n: m.sessions.filter((s) => s.st === 'run').length }))() }],
    run: async (mm, a) => {
      if (a.ok !== 'yes') return {};
      const run = mm.sessions.filter((s) => s.st === 'run');
      const r = await Promise.allSettled(run.map((s) => runOp('chat.stop', { ...(s.agent === 'claude' ? {} : { agent: s.agent }), sessionId: s.id })));
      const n = r.filter((x) => x.status === 'fulfilled').length;
      return { receipt: { text: t('已停止 {n} 个会话', { n }) } };
    } });
  if (routineAgents().length) {
    L.push({ id: 'routine.create', group: t('定时任务'), label: t('新建定时任务'), icon: 'clock',
      params: [
        { id: 'when', label: t('时间'), free: true, hint: t('例如：每天 9:00'), options: () => WHEN_PRESETS.map((x) => ({ id: x, label: schedText(parseSchedule(x)) })) },
        { id: 'agent', label: t('执行 agent'), options: routineAgents },
        { id: 'prompt', label: t('内容'), free: true, hint: t('触发时发送的消息') },
      ],
      run: async (mm, a) => {
        const schedule = parseSchedule(a.when);
        if (!schedule) throw new Error(t('无法识别该时间'));
        const r = await api.createRoutine({ name: String(a.prompt).slice(0, 40), prompt: a.prompt, schedule, enabled: true, agent: a.agent });
        mm.reloadRoutines();
        const id = r?.routine?.id;
        return { receipt: { text: t('已创建定时任务 · {when}', { when: schedText(schedule) }), undo: id ? async () => { await api.deleteRoutine(id); mm.reloadRoutines(); } : null } };
      } });
    L.push({ id: 'routine.open', group: t('定时任务'), label: t('打开定时任务'), icon: 'clock', leaves: true,
      run: async () => { if (screenOn('claude')) await gotoScreen('claude'); ui.routinesOpen = true; return { leave: true }; } });
  }
  L.push({ id: 'theme.toggle', group: t('外观'), label: t('切换浅色 / 深色'), icon: 'halfmoon',
    run: () => { toggleTheme(); return { receipt: { text: t('外观 · {v}', { v: ui.theme === 'dark' ? t('深色') : t('浅色') }), undo: () => toggleTheme() } }; } });
  L.push({ id: 'usage.show', group: t('账户'), label: t('查看用量'), icon: 'gauge', preview: 'usage', leaves: true,
    run: () => { openSettings('me/account#usage'); return { leave: true }; } });
  L.push({ id: 'update.check', group: t('软件更新'), label: t('检查更新'), icon: 'refresh', leaves: true,
    run: () => { openSettings(window.BridgeDesktop || window.AndroidStore ? 'device/update' : 'tail/about'); return { leave: true }; } });   // 网页没有「软件更新」这一页
  return L;
}

// —— 操作表里的一条 → 命令 ——
const ICON = { chat: 'bubble', sessions: 'bubble', projects: 'folder', files: 'doc', routines: 'clock', collab: 'nodes', media: 'image', studio: 'image', studio_config: 'image',
  settings: 'sliders', hub: 'sliders', dispatch: 'sliders', devices: 'phone', ui: 'grid', plugins: 'grid', modules: 'grid', server: 'power', keys: 'person', feedback: 'pulse' };
const HIDE = new Set(['manual', 'whoami']);   // 面板里另有入口（手册范围）或没有意义的
function paramSteps(schema) {
  const props = schema?.properties || {}, req = Array.isArray(schema?.required) ? schema.required : [];
  const steps = [];
  for (const k of req) {
    const p = props[k];
    if (!p || p.type === 'object' || p.type === 'array' || p.type === 'any') return null;
    // 参数只有键名和一句说明：说明短就拿它当这一步的名字，长的放进提示里
    const desc = tr(String(p.description || ''));
    const short = Array.from(desc).length <= 14;
    const label = desc && short ? desc : k, hint = short ? '' : desc.slice(0, 60);
    if (Array.isArray(p.enum)) steps.push({ id: k, label, hint, options: () => p.enum.map((v) => ({ id: String(v), label: String(v) })) });
    else if (p.type === 'boolean') steps.push({ id: k, label, hint, options: () => [{ id: 'true', label: t('是') }, { id: 'false', label: t('否') }], cast: (v) => v === 'true' });
    else steps.push({ id: k, label, hint, free: true, cast: p.type === 'integer' || p.type === 'number' ? Number : String });
  }
  return steps;
}
function fromOp(op) {
  if (HIDE.has(op.name)) return null;
  const steps = paramSteps(op.params);
  if (!steps) return null;
  const danger = op.access === 'danger';
  const params = [...steps, ...(danger ? [{ id: '__ok', label: t('确认'), options: confirm(tr(op.title)) }] : [])];
  return {
    id: 'op:' + op.name, op: op.name, group: tr(op.groupTitle || op.group), label: tr(op.title), keys: op.name.replace(/[._]/g, ' '), icon: ICON[op.group] || 'cmd', danger,
    params: params.length ? params : null,
    run: async (m, a) => {
      if (danger && a.__ok !== 'yes') return {};
      const args = {};
      for (const s of steps) args[s.id] = s.cast ? s.cast(a[s.id]) : a[s.id];
      const data = await runOp(op.name, args, { confirmed: danger });
      const text = data == null ? '' : typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      return { receipt: { text: t('已执行 · {name}', { name: tr(op.title) }) }, result: text ? { title: tr(op.title), text: text.slice(0, 6000) } : null };
    },
  };
}

function plugin() {
  return paletteCommands().map((c) => ({
    id: 'plg:' + c.plugin + '/' + c.name, group: c.pluginName || c.plugin, label: '/' + c.name + (c.description ? ' · ' + tr(c.description) : ''),
    keys: [c.pluginName, c.plugin, c.name].filter(Boolean).join(' '), icon: 'cmd',
    run: async () => {
      // 面板旁边没有输入框：模板命令把模板交给 Claude（开新对话填好不发），动作命令跑完的 insert 同样走交接
      if (c.mode === 'action') await runPluginUi(c, 'command', { args: '' }, { handoff: true });
      else handoffToClaude(String(c.template || ''));
      return { leave: true };
    },
  }));
}

/** 全部命令。 */
export function commandItems(m) {
  if (me.kind === 'none') return [];
  const mine = local(m);
  const taken = new Set(['routines.create']);   // 上面有专门填法的，不再按通用的列一遍
  const ops = cmds.ops.filter((o) => !taken.has(o.name)).map(fromOp).filter(Boolean);
  return [...mine.map((x) => ({ ...x, keys: CMD_KEYS[x.id] || '' })), ...plugin(), ...ops];
}

export { AGENT_ORDER };
