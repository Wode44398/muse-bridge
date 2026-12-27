// 适配层造单元格的帮手
/** 读到了的值 @param {unknown} value @param {Partial<import('../manifest/types').Cell>} [more] @returns {import('../manifest/types').Cell} */
export const ready = (value, more) => ({ value, state: 'ok', load: 'ready', ...more });

/** 服务器、客户端明确说不行：写操作按「被拒绝」处理，不必重读核对 @param {string} message */
export const refused = (message) => Object.assign(new Error(message), { rejected: true });
