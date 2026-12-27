// 适配层 · dimensio 只存在此设备上的一项。单独一份：不用等它起来，搜索结果里也能直接改。
import { feed, setFeedDetail } from '../../../lib/dimensioSettings.svelte.js';
import { ready } from '../../adapters/cell.js';

/** @type {import('../../manifest/types').Adapter} */
export default {
  id: 'dimensioLocal', ext: 'dimensio', local: true,
  load: () => Promise.resolve(true),
  cell: (key) => (key === 'feedDetail' ? ready(feed.detail) : undefined),
  send: (_key, next) => { setFeedDetail(!!next); return Promise.resolve({}); },
};
