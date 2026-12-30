// 页内下载的提示版：给没有任务行的入口用（工作空间电脑版、附件、预览）。用全局提示，页面切走了结果也看得到。
import { t } from '../i18n.js';
import { showToast } from '../toast.svelte.js';
import { anchorDownload, downloadErrorText, downloadVerified, handOverText, mustHandOver } from './index.js';

const running = new Map();   // url → 进度百分比；同一个文件没收完时再点，只报进度，不重开一份
const RETRY_TOAST_MS = 60_000;   // 线路不好时一分钟能断好几次，不逐次提示

/**
 * 返回 { ok }，不抛错：失败的原因已经提示过。
 * @param {{ url: string, name: string, handOver?: () => any }} o  handOver＝页内收不了时改走的下载，缺省 <a download>
 */
export async function downloadWithToast({ url, name, handOver = () => anchorDownload(url, name) }) {
  if (running.has(url)) {
    showToast(t('正在下载 {name}（{pct}%）', { name, pct: running.get(url) }));
    return { ok: true };
  }
  running.set(url, 0);
  showToast(t('开始下载 {name}', { name }));
  let told = -Infinity;
  const onRetry = () => {
    if (Date.now() - told < RETRY_TOAST_MS) return;
    told = Date.now();
    showToast(t('网络不稳定，正在重新连接…'), 'warn');
  };
  try {
    await downloadVerified({ url, name, onRetry, onProgress: ({ got, total }) => running.set(url, Math.floor((got / total) * 100)) });
    return { ok: true };
  } catch (e) {
    if (mustHandOver(e)) {
      showToast(handOverText(e));
      return (await handOver()) || { ok: true };
    }
    showToast(t('下载失败：{reason}', { reason: downloadErrorText(e) }), 'err');
    return { ok: false };
  } finally { running.delete(url); }
}
