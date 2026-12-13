// 头像图片：读进来、按裁剪框画成正方形、压成小 JPEG 的 data URL（服务端上限见 runtime/profiles.mjs 的 AVATAR_MAX）。
export const AVATAR_PX = 256;
const BUDGET = 90 * 1024;   // data URL 长度目标，留在服务端上限之内

/** File → 已解码的图片（带 EXIF 方向）。不是图片或解不开时抛错。 */
export async function loadImageFile(file) {
  if (!file || !/^image\//.test(file.type || '')) throw new Error('not-image');
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {}
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
}

export const imgSize = (img) => ({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });

/**
 * 按裁剪状态出图。view 是取景框的边长（CSS 像素），crop = { scale, x, y }：
 * 图片按 scale 缩放后，左上角放在取景框坐标 (x, y)。
 */
export function renderAvatar(img, view, crop) {
  const c = document.createElement('canvas');
  c.width = c.height = AVATAR_PX;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, AVATAR_PX, AVATAR_PX);   // 透明 PNG 压成 JPEG 时底色别变黑
  const k = AVATAR_PX / view;
  const { w, h } = imgSize(img);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, crop.x * k, crop.y * k, w * crop.scale * k, h * crop.scale * k);
  for (const q of [0.88, 0.8, 0.7, 0.6, 0.5]) {
    const url = c.toDataURL('image/jpeg', q);
    if (url.length <= BUDGET) return url;
  }
  return c.toDataURL('image/jpeg', 0.4);
}
