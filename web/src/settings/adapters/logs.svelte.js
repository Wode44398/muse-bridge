// 适配层 · 最近日志：服务器内存里留着的几百行，和完整日志在哪。进页、点刷新时取，不自动跟：看着看着往下跑没法读。
import { me } from '../../lib/state.svelte.js';
import { logs, service } from '../state/server.svelte.js';
import { readAll } from '../state/source.svelte.js';
import { logPlace } from '../state/serverView.js';
import { ready } from './cell.js';

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'logs',
  load: (force) => (me.kind === 'admin' ? readAll([logs, service], force) : Promise.resolve(true)),
  cell(key) {
    if (key === 'lines') return logs.value === null ? null : { value: logs.value?.lines, state: 'ok', load: logs.load };
    if (key === 'place') return ready(logPlace(service.value));
    return undefined;
  },
};
