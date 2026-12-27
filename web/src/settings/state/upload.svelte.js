// 上传壁纸：一次选一张，或原图加深度图两张。浅色、深色各一处，忙不忙、错在哪各记各的。
// 旧外壳那份（components/settings/ios/wallpaper.svelte.js）上传完会顺带切明暗，这里只换壁纸。
import { t } from '../../lib/i18n.js';
import { compressImage } from '../../lib/settings/common.js';
import { addUpload, setWp, splitWpFiles } from '../../lib/wallpaper.svelte.js';

/** @typedef {'light' | 'dark'} Slot */
export const uploads = $state({ light: { busy: false, error: '' }, dark: { busy: false, error: '' } });

/** @param {Slot} slot @param {File[]} files */
export async function uploadWallpaper(slot, files) {
  const u = uploads[slot];
  if (!files.length || u.busy) return;
  u.error = '';
  const pair = splitWpFiles(files);
  if (!pair) { u.error = t('创建空间壁纸时，请仅选择原图和深度图，且深度图文件名需包含「depth」。'); return; }
  u.busy = true;
  try {
    const image = await compressImage(pair.image), depth = pair.depth && await compressImage(pair.depth);   // 降到 1600 再传，省工作空间
    setWp(slot, await addUpload(image, slot, depth));
  } catch { u.error = t('壁纸上传失败，请重试'); }
  finally { u.busy = false; }
}
/** 离开那一页：上次的错误不留着 */
export const forgetUploadErrors = () => { uploads.light.error = uploads.dark.error = ''; };
