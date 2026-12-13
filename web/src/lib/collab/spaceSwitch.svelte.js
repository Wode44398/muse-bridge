// 四个分页侧栏里「文件夹（项目 / 工作空间）菜单」的协作空间开关 · 状态与动作。
// 判断在 spaceSwitchCore.js（纯函数）；这里接上总览（hub.workspaces）、发请求、关之前的确认框、失败时给一句话。
// 画法不在这里：每一页用自己的菜单组件、图标与措辞接这两个函数（Claude 的行菜单、Antigravity 的长按菜单、
// Codex 的弹层、dimensio 的 Popover——dimensio 经宿主端口 harness/web/src/lib/collab-host.svelte.ts 拿到）。
//
//   spaceSwitch(agent, folder)      → 这一项此刻的状态（响应式：放进 $derived / 模板里跟着总览变）；不该出这一项回 null
//   runSpaceSwitch(agent, folder)   → 点下去：Promise<{ ok: true, state } | { ok: false, cancelled: true } | { ok: false, error: '一句话' }>
// 成功之后立刻重拉总览（行尾的标识、输入框的芯片随之出现 / 消失），不等 collab.space 事件绕一圈。
import { hub, collabOn, refreshOverview } from './hub.svelte.js';
import { setSpace, getSpaces } from './api.js';
import { errorKind } from './spaceErrors.js';
import { switchState, switchBody, switchNeedsConfirm, registeredPath } from './spaceSwitchCore.js';
import { pathKey } from './pagesCore.js';
import { uiConfirm } from '../dialogs.js';
import { t } from '../i18n.js';

// 请求在路上的那几个文件夹（键 = pathKey(请求里的路径)）：这期间这一项置灰，不接第二下
const inflight = $state({});

/**
 * 这个文件夹的开关状态：{ state: 'off' | 'on' | 'out', path, name, folder, own, agents, busy }。
 * 这套功能对当前身份没开（服务端没有协作接口、被 401 / 403 / 404 挡回来）、文件夹没有目录：回 null，菜单里不出这一项。
 */
export function spaceSwitch(agent, folder) {
  if (!collabOn()) return null;
  const st = switchState(hub.workspaces, agent, folder);
  if (!st) return null;
  return { ...st, busy: !!inflight[pathKey(st.path)] };
}

/** 服务端拒绝 → 一句中性的说明（原话只拿来判类，不上界面）。on = 这一发是开 / 加入（false = 取消）。 */
export function switchErrorText(e, on = true) {
  switch (errorKind(e)) {
    case 'outside': return t('所选文件夹不在你的工作空间内');
    case 'system': return t('不能使用系统目录');
    case 'data': return t('不能使用数据目录');
    case 'root': return t('不能使用磁盘根目录');
    case 'network': return t('不能使用网络路径');
    case 'missing': return t('文件夹不存在');
    case 'notdir': return t('所选项目不是文件夹');
    case 'full': return t('协作空间数量已达上限');
    case 'denied': return t('没有修改权限');
    case 'offline': return t('网络连接失败');
    default: {
      const code = Number(e && e.status) || 0;
      if (on) return code ? t('未能设为协作空间（{code}）', { code }) : t('未能设为协作空间');
      return code ? t('未能取消协作空间（{code}）', { code }) : t('未能取消协作空间');
    }
  }
}

/**
 * 点下去。取消之前先确认（同设置 ›「协作」里的开关：参与的 agent、上限与记忆目录的设置一并清除，记忆文件保留）；
 * 协作空间是上级目录时，确认框里写明关掉的是哪一个。deps 只给单测换掉确认框与请求。
 */
export async function runSpaceSwitch(agent, folder, deps = null) {
  const st = spaceSwitch(agent, folder);
  if (!st) return { ok: false, error: '' };
  if (st.busy) return { ok: false, cancelled: true };
  const confirm = (deps && deps.confirm) || uiConfirm;
  const send = (deps && deps.send) || setSpace;
  const list = (deps && deps.spaces) || getSpaces;
  const key = pathKey(st.path);
  const on = st.state !== 'on';
  if (switchNeedsConfirm(st)) {
    const keep = t('参与的 agent、上限与记忆目录的设置将一并清除，记忆文件保留。');
    const ok = await confirm(t('关闭「{name}」的协作？', { name: st.name }), {
      detail: st.own ? keep : t('「{folder}」位于协作空间「{name}」内。', { folder: st.folder, name: st.name }) + keep,
      okLabel: t('关闭协作'), danger: true,
    });
    if (!ok) return { ok: false, cancelled: true };
  }
  inflight[key] = true;
  try {
    // 取消 / 加入作用在已有的协作空间上：总览里那一条的路径在 worktree 归主仓库时可能不是登记的目录（服务端按路径逐字认），
    // 先向登记对一次；这条接口没有（老服务端）或没拿到就照总览里的发
    let exact = '';
    if (st.state !== 'off') { try { exact = registeredPath(st, (await list())?.spaces); } catch {} }
    await send(switchBody(st, exact));
    // 不等：总览重拉自己去重、两次之间至少隔 1 秒；collab.space 事件到了 hub 还会再拉一次
    refreshOverview('space-switch');
    return { ok: true, state: on ? 'on' : 'off' };
  } catch (e) {
    return { ok: false, error: switchErrorText(e, on) };
  } finally {
    delete inflight[key];
  }
}
