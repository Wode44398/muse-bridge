// @ts-check
// 适配层里的单位换算。空值（跟随默认）原样留着。

/** 注册表的比例（0–1）→ 界面上的百分数 @param {unknown} v @returns {number | null} */
export const fracToPct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null);
/** 反过来。0 和空都是「跟随默认」：比例不许是 0 @param {unknown} v @returns {number | null} */
export const pctToFrac = (v) => (typeof v === 'number' && v > 0 ? Math.min(v, 100) / 100 : null);
