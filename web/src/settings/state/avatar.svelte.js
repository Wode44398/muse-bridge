// 换头像：选图 → 裁剪 → 保存。选图从「账户」页的头图和「头像」一行都能叫出来，裁剪框由头图画（panels/heroes/profile.svelte）。
import { saveProfile } from '../../lib/profile.svelte.js';
import { showToast } from '../../lib/toast.svelte.js';
import { t, tr } from '../../lib/i18n.js';

let file = $state.raw(/** @type {File | null} */ (null)), busy = $state(false), why = $state('');
let hosts = 0;

export const avatar = {
  get file() { return file; }, get busy() { return busy; }, get why() { return why; },
  /** 头图在场时登记：不在场（搜索结果里点的）要先去那一页，不然裁剪框没有地方画 */
  host() { hosts++; return () => { hosts--; if (!hosts) file = null; }; },
  get hosted() { return hosts > 0; },
  /** 浏览器只在点击的当下放行选文件，要同步调 */
  pick() {
    const el = document.createElement('input');
    el.type = 'file'; el.accept = 'image/*'; el.style.display = 'none';
    el.oncancel = () => el.remove();
    el.onchange = () => {
      const f = el.files?.[0];
      el.remove();
      if (!f) return;
      if (!/^image\//.test(f.type || '')) { showToast(t('请选择图片文件'), 'err'); return; }
      why = ''; file = f;
    };
    // 不挂上去的话，选到一半可能被回收，选完没有回音
    document.body.appendChild(el);
    el.click();
  },
  async use(/** @type {string} */ dataUrl) {
    if (busy) return;
    busy = true; why = '';
    try { await saveProfile({ avatar: dataUrl }); file = null; }
    catch (e) { why = tr(e?.body?.error) || t('保存失败'); }
    busy = false;
  },
  cancel() { if (!busy) { file = null; why = ''; } },
};
