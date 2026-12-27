// 适配层 · 重启：清单里的行要重启时引这里的键，数据和对话框在 ../restart.svelte.js。
import { me } from '../../lib/state.svelte.js';
import { askRestart, loadPending, pendingItems } from '../restart.svelte.js';
import { ready } from './cell.js';

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'restart',
  load: () => loadPending().then(() => true),
  cell(key) {
    if (key === 'pending') return ready(me.kind === 'admin' ? pendingItems().length : 0);
    if (key === 'names') return ready(pendingItems().join(' · '));
    return undefined;
  },
  async act(key) { if (key === 'ask') askRestart(); },
};
