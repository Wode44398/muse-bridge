// 选服务器上的一个文件夹：开的是全站共用的文件夹选择器，按需加载。它自己铺满窗口、自己登记返回层，
// 所以挂在页面最外层：放进设置里，推入时的位移会把它也带走。
import { mount, unmount } from 'svelte';
import { openLayer } from '../ui.js';
import { chunk } from '../chunk.js';

/** @param {{ title: string, from?: string, verb?: string }} o  verb：确认那一颗写什么，不写是「选为工作空间」 @returns {Promise<string>} 没选回空串 */
export async function pickServerFolder({ title, from = '', verb = '' }) {
  const m = await chunk(() => import('../../components/ProjectPicker.svelte'));
  if (!m) throw new Error('stale');   // 分块过期，lib/staleGuard.js 正在整页刷新
  return new Promise((done) => {
    const box = document.createElement('div');
    document.body.append(box);
    let app = null;
    // 从弹层里打开的：Esc 先关它，不关底下的弹层。系统返回由它自己登记
    const off = openLayer({}, () => end(''));
    const end = (p) => { off(); done(p); queueMicrotask(() => { if (app) unmount(app); box.remove(); }); };
    app = mount(m.default, { target: box, props: { title, preferPath: from, ctaVerb: verb, onPick: (p) => end(String(p || '')), onClose: () => end('') } });
  });
}
