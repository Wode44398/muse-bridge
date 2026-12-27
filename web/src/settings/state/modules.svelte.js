// 分页扩展装没装、有没有等重启的（/api/modules，只给管理员）。根页列哪几个分页、「重启后生效」都读这一份。
// 快照的键和旧外壳用同一个，两套外壳谁先拉到都算数。
import { api } from '../../lib/api.js';
import { me } from '../../lib/state.svelte.js';
import { recall, remember } from '../../lib/lastKnown.js';
import { asked } from '../../lib/latestRead.js';
import { t } from '../../lib/i18n.js';

const LK = 'settings.modules';
export const mods = $state({ list: recall(LK)?.modules || [], restart: false });

let going = null;
export function loadModules() {
  if (me.kind !== 'admin') return Promise.resolve(false);
  return (going ||= asked(api.get('/api/modules')).then((r) => {
    mods.list = r?.modules || []; mods.restart = !!r?.restartNeeded;
    remember(LK, { modules: mods.list.map((m) => ({ id: m.id, label: m.label, installed: m.installed, builtin: m.builtin, pending: m.pending || null, remote: m.remote ? { action: m.remote.action, size: m.remote.size } : null })) });
    return true;
  }, () => false).finally(() => { going = null; }));
}
/** 没装、但这台服务器认得的扩展：根页照样列出，进去就能装 */
export const installable = () => mods.list.filter((m) => !m.installed && !m.builtin).map((m) => m.id);
/** 装一个扩展。后台下载的，等它排进待生效，每 1.5 秒看一眼，最多两分钟；失败抛出去 @param {string} id */
export async function installModule(id) {
  const now = () => mods.list.find((m) => m.id === id);
  await api.post('/api/modules/install', { id });
  await loadModules();
  for (let i = 0; i < 80 && !now()?.pending; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    await loadModules();
    const job = now()?.job;
    if (job?.phase === 'error') throw new Error(job.error || t('安装失败'));
  }
  if (!now()?.pending) throw new Error(t('安装仍在进行，请稍后查看'));
}
