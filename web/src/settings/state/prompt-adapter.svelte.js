// 系统提示词预设在分页首页那一行的概况，各家一份。预设本身由页面自己读写，见 panels/PromptPresets.svelte。
import { withTimeout } from '../../lib/adminUserChange.js';
import { t } from '../../lib/i18n.js';
import { me } from '../../lib/state.svelte.js';
import { ready } from '../adapters/cell.js';
import { checkLogin } from '../login.js';

/**
 * @param {{ id: string, ext?: string, store: { pp: any, loadPresets: () => Promise<any> }, when: () => string }} o when 改动何时生效，写在页名下面
 * @returns {import('../manifest/types').Adapter}
 */
export function createPromptAdapter({ id, ext, store: { pp, loadPresets }, when }) {
  let load = $state('idle');
  return {
    id, ...(ext ? { ext } : {}),
    // 接口只认主机管理员，别的身份不去问
    async load(force) {
      if (me.kind !== 'admin') return true;
      if (pp.loaded && !force) { load = 'ready'; return true; }
      if (load !== 'ready') load = 'loading';
      try { await withTimeout(loadPresets(), 30_000); load = 'ready'; return true; } catch (e) { checkLogin(e); load = pp.loaded ? 'stale' : 'failed'; return false; }
    },
    cell(key) {
      if (key === 'when') return ready('', { text: when() });
      if (key !== 'count') return undefined;
      if (!pp.loaded) return { value: undefined, state: 'ok', load: load === 'ready' ? 'loading' : load };
      const n = pp.list.filter((p) => !p.builtin).length;
      return ready(n, { text: n ? t('自建 {n} 套', { n }) : t('默认'), load: load === 'stale' ? 'stale' : 'ready' });
    },
  };
}
