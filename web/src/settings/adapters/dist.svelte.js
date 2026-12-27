// 适配层 · 更新与分发：服务器自己的版本与更新，发给成员的桌面客户端和安卓安装包。
import { api } from '../../lib/api.js';
import { busOn } from '../../lib/bus.js';
import { me } from '../../lib/state.svelte.js';
import { lang, t, tr } from '../../lib/i18n.js';
import { resultNote, serverUpdateView } from '../../lib/serverUpdate.svelte.js';
import { clientProcess, devices, info, service } from '../state/server.svelte.js';
import { loadLocal, localPrefs } from '../state/local-prefs.svelte.js';
import { checkUpdate, serverUpdate as upd } from '../state/server-update.svelte.js';
import { poll, readAll } from '../state/source.svelte.js';
import { apkText } from '../state/serverView.js';
import { ready } from './cell.js';

const view = () => serverUpdateView(upd.value);
/** 点完更新那一刻的答复。at：当时下面写的是什么；进度往前走了就换回进度，不然「已开始更新」会把后来的「更新失败」盖住 */
let note = $state({ text: '', at: '' });
const said = () => (note.text && note.at === view()?.sub ? note.text : '');
/** 进行到哪。版本右边已经写着，这里不重复 */
function progress() {
  const st = upd.value, v = view(), cur = `v${st.current || st.app}`;
  if (v.sub === cur) return '';
  if (v.sub === t('GitHub 上有新版本 v{v}（当前为 v{cur}）', { v: st.latest, cur: st.current || st.app })) return t('可更新至 {v}', { v: st.latest });
  return v.sub.startsWith(cur + ' · ') ? v.sub.slice(cur.length + 3) : v.sub;
}
/** 正在更新、等着重启、交给客户端去下了：看得见进度的这一段问勤一点 */
const moving = () => { const u = upd.value; return !!(u?.restart || u?.script?.running || u?.job?.result?.status === 'downloading'); };
/** 服务器随此电脑上的客户端一起装：更新走「软件更新」，这里只写版本 */
const bundled = () => !!clientProcess() && upd.value?.form === 'desktop' && localPrefs.value?.managed === true;
// 是不是跟着此电脑上的客户端一起装，问客户端；问不到不算这一页没读到
// 地址是不是临时的，只在确认里多说一句，读不到也不算
const read = (force) => Promise.all([readAll([upd, service, devices], force), loadLocal(), info.read(force)]).then(([ok]) => ok);

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'dist',
  load: (force) => (me.kind === 'admin' ? read(force) : Promise.resolve(true)),
  open() {
    note = { text: '', at: '' };
    const stop = poll(() => readAll([upd, service], true), () => (moving() ? 5000 : 60_000));
    const off = busOn((ev) => { if (ev?.type === 'server.restart') upd.read(true); }, { replay: false });
    return () => { stop(); off(); };
  },
  cell(key) {
    if (key === 'version') return upd.cell((v) => v.current || v.app, (x) => ({ text: String(x) }));
    // 做得了什么由服务器的部署方式定
    if (key === 'note') return upd.cell(() => 'x', () => ({ text: bundled() ? '' : said() || progress() }));
    // 在这里更新不了时怎么更新：常是两三句，行里最多写得下三行，写在节名下面
    if (key === 'how') return upd.cell(() => (bundled() ? '' : view().how || ''));
    if (key === 'action') return upd.cell(() => (bundled() ? 'none' : view().action || 'none'));
    if (key === 'bundled') return upd.cell(() => bundled());
    if (key === 'label') return upd.cell(() => view().label || '');
    if (key === 'page') return upd.cell((v) => (v.newer && v.page ? v.page : ''));
    if (key === 'notes') return upd.cell(() => 'x', (_, v) => { const s = tr(v.notes || ''); return { text: s.length > 160 ? s.slice(0, 160) + '…' : s }; });
    if (key === 'client') return devices.cell((v) => ('release' in v ? v.release?.version || 'none' : null), (x) => ({ text: x === 'none' ? t('未发布') : x }));
    if (key === 'apk') return service.cell((v) => (v.apk ? 'x' : null), (_, v) => ({ text: String(apkText(v.apk).v || t('无可用版本')) }));
    if (key === 'apkNote') return service.cell((v) => (v.apk ? 'x' : null), (_, v) => { const a = apkText(v.apk); return { text: a.from || a.why }; });
    return undefined;
  },
  ask(key) {
    if (key !== 'update') return null;
    const v = view(), n = service.value?.liveTurns || 0, script = v?.action === 'script', join = lang() === 'zh' ? '' : ' ';
    const body = script ? t('服务器将获取最新代码、安装依赖并重新构建前端，约需数分钟。如有新代码，将在所有对话结束后自动重启。')
      : t('由服务器所在电脑上的桌面客户端下载新版本。下载完成后，将在所有对话结束时自动安装，服务器将重启一次。');
    // 更新完要重启，临时地址跟着换，和重启的确认里说的是同一句
    const temp = info.value?.address?.kind === 'temporary' ? t('当前使用临时地址，服务器重启后将更换新地址，需同步更新手机 App 与已分享的链接。') : '';
    return { title: script ? t('更新到最新代码？') : t('更新服务器？'), body: [body, n ? t('{n} 轮对话正在运行，不会被中断。', { n }) : '', temp].filter(Boolean).join(join), yes: t('更新') };
  },
  async act(key) {
    note = { text: '', at: '' };
    if (key === 'check') { await checkUpdate(); return; }
    if (key !== 'update') return;
    const r = await api.post('/api/admin/server-update', {});
    if (r?.error) throw new Error(r.error);
    const text = resultNote(r, upd.value);
    await readAll([upd, service], true);
    note = { text, at: view()?.sub || '' };
  },
};
