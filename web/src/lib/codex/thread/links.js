// 回答 / 进度说明里的链接：Codex 写的多是本机文件路径（或产物接口的完整 URL），点了在右侧工作区打开，绝不让页面跳走。
import { onMdClick } from '../../linkNav.js';
import { codexArtifactUrl, openPreview, kindOf } from '../../preview.svelte.js';
import { localImages } from '../../chat/answerImages.js';
import { codexDock, openCodexDockFiles } from '../../dock.svelte.js';
import { ui } from '../../state.svelte.js';

const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

/** 全屏查看器：正文里已经摆出来的图、看过的截图，点它是要放大看。 */
export function viewCodexFile(sid, path) {
  if (!path) return;
  const name = baseName(path);
  openPreview({ origin: 'codex', id: sid || '', path, name, kind: kindOf(name) });
}

let openSeq = 0;
/** 对话里引用的文件 / 文件夹：在右侧工作区的「文件」卡里打开，和 Claude 分页一样。
 *  工作区里打不开的（文件没了、这个身份看不到那个目录）才走 otherwise，缺省是全屏查看器，由它说明原因。 */
export async function openCodexFile(sid, path, otherwise = () => viewCodexFile(sid, path)) {
  if (!path) return;
  const seq = ++openSeq, thread = codexDock.sessionId, screen = ui.screen;
  let nav = null;
  try {
    const res = await fetch(codexArtifactUrl(sid, path) + '&locate=1', { cache: 'no-store' });
    if (res.ok) nav = (await res.json()).nav;
  } catch {}
  // 等定位的这会儿又点了别的文件、切到了别的会话或别的分页：这一下作废，别把旧会话的文件开进新会话的工作区、盖到别的分页上
  if (seq !== openSeq || thread !== codexDock.sessionId || screen !== ui.screen) return;
  if (nav) openCodexDockFiles(nav); else otherwise();
}

/** 挂在 {@html renderMarkdown()} 容器上：正文里写成本机路径的图片换成取图接口的地址，不然必裂。视频显示封面。
 *  网络共享路径（\\主机\…）不自动取：渲染一段文字就让服务端去连外面的主机，会带出 Windows 登录凭据。 */
export const codexImages = localImages((sid, path) => (/^[\\/]{2}/.test(path) ? '' : codexArtifactUrl(sid, path, { thumb: kindOf(path) === 'video' ? 'grid' : 'preview' })));

/** 挂在 {@html renderMarkdown()} 容器的 onclick 上。 */
export function codexMdClick(e, sid) {
  const img = e.target?.closest?.('img[data-lpath]');
  if (img && !img.closest('a[href]')) { viewCodexFile(sid, img.dataset.lpath); return; }
  onMdClick(e, (href) => {
    let p = String(href || '');
    try {
      const u = new URL(p, location.href);
      if (u.origin === location.origin && u.searchParams.get('path')) p = u.searchParams.get('path');
    } catch {}
    p = p.replace(/^file:\/\/\/?/i, '').replace(/#L?\d+(?:-L?\d+)?$/, '');
    try { p = decodeURIComponent(p); } catch {}
    openCodexFile(sid, p);
    return true;
  });
}
