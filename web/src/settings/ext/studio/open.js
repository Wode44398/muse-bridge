// 媒体服务的编辑器、预设、Google 凭据和文件夹选择器都是铺满窗口的整块，自己登记返回层。挂在页面最外层：放进设置里，推入时的位移会把它们也带走。
import { mount, unmount } from 'svelte';
import { chunk } from '../../chunk.js';

/** 还开着的那一层。离开这一页、设置被别处关掉时要跟着收，不然留在应用上面没人管 */
let close = () => {};
export const closeOver = () => close();
/** @param {() => Promise<any>} load @param {Record<string, unknown>} props @param {string} out 哪个回调给出结果 @returns {Promise<any>} 关掉时才有结果 */
async function over(load, props, out = '') {
  const m = await chunk(load);
  if (!m) throw new Error('stale');   // 分块过期，lib/staleGuard.js 正在整页刷新
  return new Promise((done) => {
    const box = document.createElement('div');
    box.className = 'sst-layer';   // 走查脚本（web/scripts/studio-qa）按它找这一层，旧外壳里也叫这个
    document.body.append(box);
    let app = null;
    const end = (v) => { close = () => {}; done(v); queueMicrotask(() => { if (app) unmount(app); box.remove(); }); };
    close = () => end(null);
    app = mount(m.default, { target: box, props: { ...props, onClose: () => end(null), ...(out ? { [out]: end } : {}) } });
  });
}
/** @param {{ view: 'edit' | 'presets' | 'google', id?: string }} initial */
export const openServices = (initial) => over(() => import('../../../components/studio/settings/MediaProviderManager.svelte'), { initial });
/** 工作空间里的一个文件夹，回相对路径；没选回 null @param {string} value @param {string} title @returns {Promise<string | null>} */
export const pickInWorkspace = (value, title) => over(() => import('../../../components/studio/settings/FolderPicker.svelte'), { value, title, look: true }, 'onPick');
