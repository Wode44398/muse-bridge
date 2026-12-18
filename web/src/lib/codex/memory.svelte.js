import { untrack } from 'svelte';
import { api } from '../api.js';
import { t, tr } from '../i18n.js';
import { uiConfirm } from '../dialogs.js';

const endpoint = '/api/codex/settings/memory';
const failure = e => tr(e?.body?.error || e?.message) || t('无法读取 Codex 记忆设置');

export function memoryController(onModal) {
  let busy = $state(false);
  let error = $state('');
  let cleared = $state(false);
  let data = $state(null);
  let blocks = $state(null);

  async function run(action) {
    if (busy) return;
    error = '';
    busy = true;
    cleared = false;
    try { await action(); }
    catch (e) { error = failure(e); }
    finally { busy = false; }
  }
  function reload() {
    return run(async () => { data = await api.get(endpoint); });
  }
  $effect(() => { untrack(reload); });
  function save(key, value) {
    return run(async () => { data = await api.post(endpoint, { patch: { [key]: value } }); });
  }
  function view() {
    if (blocks) { blocks = null; return; }
    return run(async () => { blocks = (await api.get(endpoint + '/view')).blocks; });
  }
  async function reset() {
    if (!data || busy) return;
    onModal?.(true);
    let ok;
    try {
      ok = await uiConfirm(t('删除本地主机上的全部 Codex 记忆？'), {
        detail: t('将删除本机 Codex 桌面端、Bridge 所有 Codex 账号的记忆及合并前备份。对话记录和协作空间记忆将保留。此操作无法撤销。'),
        okLabel: t('删除'), danger: true,
      });
    } finally { onModal?.(false); }
    if (ok) await run(async () => {
      blocks = null;
      await api.post(endpoint + '/reset', { confirmHost: true });
      cleared = true;
    });
  }
  return {
    get scope() { return t('本地主机上的 Codex 账号共享记忆。协作空间记忆独立管理。'); },
    get data() { return data; }, get busy() { return busy; },
    get error() { return error; }, get cleared() { return cleared; },
    get blocks() { return blocks; },
    get viewTitle() { return blocks ? t('收起记忆') : t('查看记忆'); },
    save, view, reset, reload,
  };
}

export function chatMemory(session, thread) {
  let data = $state(null);
  let busy = $state(false);
  let error = $state('');
  const url = endpoint + '/chat';
  async function request(patch) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      if (!session) {
        // 在第一条消息之前也允许关闭记忆，偏好跟随当前新对话草稿，不改主机默认值。
        const enabled = data?.effective.enabled ?? (await api.get(endpoint)).enabled;
        if (patch) thread.memoryDraft = patch.use === 'inherit' ? null : patch;
        const prefs = thread.memoryDraft || { use: 'inherit', generate: 'inherit' };
        data = { prefs, effective: { enabled, use: enabled && prefs.use !== 'off', generate: enabled && prefs.generate !== 'off' } };
      } else {
        data = patch ? await api.post(url, { session, patch })
          : await api.get(url + '?session=' + encodeURIComponent(session));
      }
    } catch (e) { error = failure(e); }
    finally { busy = false; }
  }
  $effect(() => { untrack(() => request()); });
  const inherit = $derived(data?.prefs.use === 'inherit' && data?.prefs.generate === 'inherit');
  return {
    get enabled() { return data?.effective.enabled; },
    get excluded() { return data?.excluded; },
    get busy() { return busy; }, get error() { return error; },
    get rows() {
      if (!data) return [];
      return [
        { key: 'inherit', label: t('跟随主机设置'), checked: inherit },
        { key: 'use', label: t('使用已有记忆'), checked: data.effective.use },
        { key: 'generate', label: t('从此对话生成记忆'), checked: data.effective.generate, disabled: data.excluded },
      ];
    },
    toggle(key) {
      const patch = { use: data.effective.use ? 'on' : 'off', generate: data.effective.generate ? 'on' : 'off' };
      if (key === 'inherit' && !inherit) patch.use = patch.generate = 'inherit';
      if (key !== 'inherit') patch[key] = data.effective[key] ? 'off' : 'on';
      return request(patch);
    },
    reload: () => request(),
  };
}
