// 适配层 · Agent 接入的地址与密钥：别的 agent 拿密钥直接调用此服务器。数据在 state/access.svelte.js，明文密钥由面板 AccessKey 显示。
import { busOn } from '../../lib/bus.js';
import { openExternalUrl } from '../../lib/pluginUi.svelte.js';
import { me, pluginOn } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { freshOf, keyLine, keys, revokeKey } from '../state/access.svelte.js';
import { copyOr, reasonOf } from '../state/reason.js';
import { ready } from './cell.js';

const on = () => me.kind !== 'none' && pluginOn('agent-api');
const nameOf = (id) => { const k = keys.value?.keys.find((x) => x.id === id); return k?.label || id || ''; };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'access',
  load: (force) => (on() ? keys.read(force) : Promise.resolve(true)),
  // 别处生成、吊销了密钥
  open: () => busOn((ev) => { if (ev?.type === 'agent.keys' && on()) keys.read(true); }),
  cell(key) {
    if (!on()) return null;
    if (key === 'keys') return keys.cell((v) => v.keys.length);
    // 地址写在第二行，手机上也写得全
    if (key === 'agent') return keys.cell((v) => v.agentUrl || null, () => ({ text: '' }));
    if (key === 'manual') return keys.cell((v) => v.manualUrl || null, () => ({ text: '' }));
    if (key === 'agentText') return keys.cell((v) => v.agentUrl || null);
    if (key === 'manualText') return keys.cell((v) => v.manualUrl || null);
    if (key === 'fresh') return ready(!!freshOf('key'));
    return undefined;
  },
  items: () => (keys.value?.keys || []).map((k) => ({ id: k.id, title: k.label || k.id, sub: keyLine(k), acts: [{ id: 'revoke', label: t('吊销'), act: 'access.revoke', busy: t('正在吊销…'), confirm: 'ask', danger: true }] })),
  ask: (key, _next, at) => (key === 'revoke' ? { title: t('吊销「{name}」？', { name: nameOf(at?.item) }), body: t('使用此密钥的 agent 将立即无法访问。'), yes: t('吊销'), danger: true } : null),
  async act(key, at) {
    if (key === 'copyAgent') return copyOr(keys.value?.agentUrl || '');
    if (key === 'copyManual') return copyOr(keys.value?.manualUrl || '');
    if (key === 'openManual') openExternalUrl(keys.value?.manualUrl || '');
    if (key === 'revoke' && at?.item) await revokeKey(at.item);
  },
  explain: (e) => reasonOf(e),
};
