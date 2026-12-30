// 页内下载：把文件取回页面并核对字节数，再存成文件。只给两种情形用——没有下载看护的桌面壳
// （系统下载被半路截断也算成功，见 nativeDesktop.js shellNeedsPageDownload），以及本来就在页内收流的只读面板 / 分享页。
// 其余端走浏览器或 app 自己的下载。带提示、不占任务行的入口见 withToast.js。
import { t } from '../i18n.js';
import { fmtSize } from '../files/common.js';
import { shellNeedsPageDownload } from '../nativeDesktop.js';
import { holdReload } from '../staleGuard.js';
import { DownloadError, fetchVerified } from './fetchVerified.js';

export { DownloadError };

// 整份内容要先放进 Blob：桌面浏览器内核 2GB 以内放得下；访客的设备说不准（多半是手机），收得紧些
const SHELL_LIMIT = 2 * 1024 ** 3;
const GUEST_LIMIT = 300 * 1024 ** 2;
export const pageDownloadLimit = () => (shellNeedsPageDownload() ? SHELL_LIMIT : GUEST_LIMIT);

const PROGRESS_MS = 150;   // 数据块很密，逐个驱动界面会拖死列表

export function anchorDownload(url, name = '') {
  const a = document.createElement('a');
  a.href = url; a.rel = 'noopener';
  if (name) a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

/**
 * 取回、核对、存成文件。收不完整就抛错，一个字节都不落盘；取消抛 AbortError。
 * @param {{ url: string, name: string, headers?: Record<string,string>, signal?: AbortSignal, maxBytes?: number,
 *   onProgress?: (p: { got: number, total: number }) => void, onRetry?: () => void }} o
 */
export async function downloadVerified({ url, name, headers, signal, maxBytes = pageDownloadLimit(), onProgress, onRetry }) {
  let last = 0;
  // 收到的字节都在页面里，换版引起的整页刷新会把它们连同进度一起丢掉
  const release = holdReload();
  const { blob, total } = await fetchVerified({
    url, headers, signal, maxBytes, onRetry,
    onProgress: onProgress && ((p) => {
      const now = performance.now();
      if (now - last < PROGRESS_MS && p.got < p.total) return;
      last = now; onProgress(p);
    }),
  }).finally(release);
  const u = URL.createObjectURL(blob);
  anchorDownload(u, name);
  setTimeout(() => URL.revokeObjectURL(u), 60000);
  return { total };
}

/** 页内收不了（太大，或服务端说不出总长、无从核对）：调用方改走浏览器 / 壳自己的下载。 */
export const mustHandOver = (e) => e?.code === 'too-large' || e?.code === 'unknown-length';

/** 改走系统下载时的提示。没有看护的桌面壳认不出截断，要请用户自己核对。 */
export function handOverText(e) {
  if (shellNeedsPageDownload()) {
    return e?.code === 'too-large' ? t('文件较大，已改由客户端直接下载，完成后请核对文件大小') : t('无法获取文件大小，已改由客户端直接下载，完成后请核对内容是否完整');
  }
  return e?.code === 'too-large' ? t('文件较大，已改由浏览器下载') : t('已转由浏览器下载');
}

/** 失败原因（不含「下载失败：」）。shared＝分享页：访客没有登录这回事，没权限就是分享失效了。 */
export function downloadErrorText(e, { shared = false } = {}) {
  switch (e?.code) {
    case 'interrupted': return e.total ? t('连接中断，已接收 {got} / {total}', { got: fmtSize(e.got), total: fmtSize(e.total) }) : t('网络中断');
    case 'changed': return t('下载过程中文件已被修改，请重试');
    case 'auth': return shared ? t('此分享不存在或已过期。') : t('登录已失效或没有权限，请重新登录');
    case 'missing': return t('文件不存在或已被移动');
    case 'http': return t('服务器返回 {code}', { code: e.status });
    case 'storage': return t('存储空间不足');
    default: return String(e?.message || e || '');
  }
}
