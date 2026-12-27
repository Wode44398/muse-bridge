// 第二行里一段一段的短字：放不下时整段折到下一行，不把「1 条授权」「派发前确认」拦腰断开。长的（路径、地址）照常折
/** @param {string} s */
export const whole = (s) => (s.length > 12 ? s : [...s.replaceAll(' ', '\u00a0')].join('\u2060'));
