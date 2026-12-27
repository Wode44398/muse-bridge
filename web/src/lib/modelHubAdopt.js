// 把 dimensio 自建的模型服务搬进模型中心。模型中心是唯一的配置入口（2026-11-11）：dimensio 自己的服务不再在 dimensio 里改，
// 设置 › 模型中心 首页点它那一行、dimensio「模型服务」面板卡片上的铅笔，都走这里——确认 → 照抄成模型中心服务 → 删掉原来那份。
import { api } from './api.js';
import { hubPost, loadHub, adoptReach } from './modelHub.svelte.js';
import { ds, loadDimensio, catalog, setProvider } from './dimensioSettings.svelte.js';
import { uiConfirm, uiAlert } from './dialogs.js';
import { t, tr } from './i18n.js';

let running = false;

/**
 * { id, name, proto } = dimensio 的自定义服务（custom-<hex>）。
 * 返回 null（取消 / 失败，已提示）或 { service, newId }：service 是模型中心的新服务，newId 是它在 dimensio 里的新服务 id（没给 dimensio 时为空）。
 * dimensio 的默认服务正好是被搬走的那个时，默认跟到新服务上。confirm、alert：换一种问法、说法（新设置外壳），参数同 uiConfirm、uiAlert。
 */
export async function adoptDimensioService({ id, name, proto = '', confirm = uiConfirm, alert = uiAlert }) {
  if (running || !id) return null;
  running = true;
  try {
    // 文案与后端 adopt 实际做的一致（src/routes/model-hub.mjs）：Gemini 接口给不了 Claude，照抄过去仍只有 dimensio 能选
    const both = adoptReach('dimensio', proto) === 'both';
    const ok = await confirm(both ? t('将「{name}」改为 Claude 与 dimensio 共用？', { name }) : t('将「{name}」交由模型中心管理？', { name }), {
      okLabel: both ? t('改为共用') : t('交由模型中心管理'),
      detail: both
        ? t('将按原地址、型号与 Key 创建一个共用服务，Claude 中也可选用。原服务将从 dimensio 中删除，正在使用它的对话需重新选择模型。')
        : t('将按原地址、型号与 Key 创建一个模型中心服务；由于 Claude 不支持 Gemini 接口，模型仍仅供 dimensio 使用。原服务将从 dimensio 中删除，正在使用它的对话需重新选择模型。'),
    });
    if (!ok) return null;
    try { await loadDimensio({ quiet: true }); } catch { /* 读不到默认服务：不跟随，其余照做 */ }
    const wasDefault = ds.config?.provider === id;
    const res = await hubPost('adopt', { from: 'dimensio', id });
    // 原来那份经 dimensio 自己的接口删（它的注册表在 harness 进程里）；删不掉不算失败，模型中心的那份已经建好
    try { await api.post('/api/harness/api/custom-providers/' + encodeURIComponent(id) + '/delete', {}); }
    catch {
      await alert(t('模型中心服务已创建，但 dimensio 中的原服务删除失败'),
        { type: 'warning', detail: t('请在 dimensio 的「模型服务」中手动删除，以免出现重复的服务。') });
    }
    ds.rev++;
    try { await loadDimensio({ quiet: true }); } catch { /* 下面按拿得到的来 */ }
    await loadHub(true);
    const sid = res?.service?.id || '';
    const next = sid ? catalog().find((p) => p.custom?.ref === sid) : null;
    if (wasDefault && next) await setProvider(next.id);
    // 服务端的提醒（比如模型太多只先加了一部分）：说一声，再继续
    const warn = Array.isArray(res?.warnings) ? res.warnings.find((w) => typeof w === 'string' && w) : '';
    if (warn) await alert(tr(warn));
    return { service: res?.service || null, newId: next?.id || '' };
  } catch (e) {
    alert(e?.message || t('更新失败'), { type: 'error' });
    return null;
  } finally {
    running = false;
  }
}
