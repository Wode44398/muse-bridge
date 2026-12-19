import { onMount } from 'svelte';
import { api } from '../api.js';
import { t, tr } from '../i18n.js';

const endpoint = '/api/codex/settings/desktop';

export function desktopController() {
  let data = $state(null);
  let groups = $state.raw(null);
  let busy = $state(false);
  let error = $state('');
  let result = $state('');
  let selected = $state.raw(new Set());

  async function run(fn) {
    if (busy) return;
    busy = true;
    error = result = '';
    try { await fn(); }
    catch (e) { error = tr(e.body?.error) || t('无法读取桌面端数据'); }
    finally { busy = false; }
  }
  async function scan() {
    const res = await api.get(endpoint + '/scan');
    groups = res.groups;
    data = res;
    selected = new Set();
  }
  const reload = () => run(async () => { data = await api.get(endpoint); });
  onMount(() => { reload(); });
  return {
    get data() { return data; }, get groups() { return groups; }, get busy() { return busy; },
    get error() { return error; }, get result() { return result; }, get selected() { return selected; },
    get note() { return t('每分钟同步已导入的对话和新增的工作空间、对话。未选择的已有对话不会自动导入。'); },
    reload, scan: () => run(scan),
    toggle: enabled => run(async () => { data = await api.post(endpoint,{ enabled }); }),
    select(ids, on) {
      const next = new Set(selected);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      selected = next;
    },
    submit: () => run(async () => {
      const r = await api.post(endpoint + '/import', { ids:[...selected] });
      result = t('新增 {p} 个工作空间，导入 {n} 条对话，更新 {u} 条', { p:r.projects, n:r.imported, u:r.updated });
      if (r.failed) result += t('，未完成 {n} 项，可重新选择后重试', { n:r.failed });
      await scan();
    }),
  };
}
