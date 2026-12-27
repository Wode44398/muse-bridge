// 适配层 · 让 agent 操作此手机。状态在 state/phone.svelte.js，都问安卓 App，断线照样能改。
import { t } from '../../lib/i18n.js';
import { phone, watchPhone } from '../state/phone.svelte.js';
import { ready } from './cell.js';

const granted = (v) => ready(v, v ? { text: t('已开启'), tone: 'ok' } : { text: t('未开启'), tone: 'warn' });
/** @type {Record<string, () => import('../manifest/types').Cell | null>} */
const CELLS = {
  on: () => ready(phone.on), shell: () => ready(phone.shell),
  access: () => granted(phone.access), ime: () => granted(phone.ime), battery: () => granted(phone.battery),
  estop: () => (phone.policy ? ready(phone.policy.estop) : null),
  // 无障碍要关掉再开一次，按键过滤才生效
  estopStuck: () => ready(!!phone.policy?.estop && !phone.policy.keyFilter),
  scope: () => (phone.policy ? ready(phone.policy.scope) : null),
  apps: () => (phone.policy ? ready(phone.policy.allowed.length) : null),
};
/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'phone', local: true,
  load: async () => true,
  open: () => watchPhone(),
  cell: (key) => CELLS[key]?.(),
  items: (key) => (key === 'apps' ? (phone.policy?.allowed || []).map((a) => ({ id: a.pkg, title: a.label || a.pkg, sub: a.label && a.label !== a.pkg ? a.pkg : '', acts: [{ id: 'forget', label: t('移除'), act: 'phone.forget' }] })) : []),
  async send(key, v) {
    if (key === 'on') phone.setOn(!!v);
    if (key === 'shell') phone.setShell(!!v);
    if (key === 'estop') phone.setEstop(!!v);
    if (key === 'scope') phone.setScope(v);
    return {};
  },
  async act(key, at) {
    if (key === 'openAccess') phone.openAccess();
    if (key === 'openIme') phone.openIme();
    if (key === 'openDetails') phone.openDetails();
    if (key === 'openBattery') return { go: { page: 'device/notify', row: 'notify.battery' } };
    if (key === 'forget' && at?.item) phone.forget(at.item);
  },
};
