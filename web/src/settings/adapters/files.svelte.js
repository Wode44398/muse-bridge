// 适配层 · 文件与分享：默认文件夹、成员个人空间。分享链接在 shares.svelte.js，成员也用得到。
import { api } from '../../lib/api.js';
import { goFrom } from '../../lib/screenReturn.svelte.js';
import { hasNativeWorkspace, nativeWorkspaceOpen } from '../../lib/nativeDesktop.js';
import { me, ui } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { leave } from '../guard.js';
import { copyOr, reasonOf } from '../state/reason.js';
import { vault } from '../state/server.svelte.js';
import { ready, refused } from './cell.js';

const save = (path) => api.post('/api/admin/vault', { path });
const where = (v) => [v.saved, !v.exists ? t('此文件夹已不存在') : v.pending ? t('当前仍在使用 {path}', { path: v.active }) : ''].filter(Boolean).join(' · ');

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'files',
  load: (force) => (me.kind === 'admin' ? vault.read(force) : Promise.resolve(true)),
  cell(key) {
    // 路径写在第二行，手机上也写得全；被接管时第二行归 lock，两句并成一句
    if (key === 'folder') return vault.cell((v) => v.saved || '', (_, v) => (v.envLocked ? { text: '', lock: { by: [where(v), t('由环境变量 VAULT_PATH 指定')].filter(Boolean).join(' · ') } } : {}));
    if (key === 'folderText') return vault.load === 'failed' ? ready(t('读取失败')) : vault.cell(where);
    if (key === 'locked') return ready(!!vault.value?.envLocked);
    if (key === 'members') return vault.cell((v) => v.membersRoot || null, () => ({ text: '' }));
    if (key === 'membersText') return vault.cell((v) => v.membersRoot || null);
    if (key === 'canOpen') return ready(hasNativeWorkspace());
    return undefined;
  },
  async send(key, next) { if (key !== 'folder') throw new Error(key); if (!String(next || '').trim()) throw refused(t('请输入文件夹路径')); return save(String(next).trim()); },
  // 服务器把路径规整过再存，以它回的为准
  apply: (_key, _next, reply) => vault.put(reply),
  reread: () => vault.read(true),
  same: (_key, now, next) => flat(now) === flat(next),
  explain: (e) => reasonOf(e, t('保存失败')),
  async act(key) {
    if (key === 'copyMembers') return copyOr(vault.value?.membersRoot || '');
    if (key === 'open') { const r = await nativeWorkspaceOpen(''); if (r?.ok === false) throw refused(tr(r.error || '') || t('打开失败')); return; }
    if (key === 'workspace') { if (await leave('close')) { ui.settingsOpen = false; goFrom('files', () => { ui.screen = 'files'; }); } return; }
  },
};
/** 末尾的斜杠不同也是同一个文件夹；Windows 上大小写、斜杠方向也不分，Linux 上分 */
function flat(p) { const s = String(p || '').trim(), win = /^([a-z]:|\\\\)/i.test(s), cut = s.replace(/[\\/]+$/, ''); return win ? cut.replaceAll('/', '\\').toLowerCase() : cut; }
