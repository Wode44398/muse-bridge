// @ts-check
// 按下的组合键 → Electron 的 accelerator，和反过来写成键帽。纯函数，单测在 accelerator.test.js。
// 主键一律从 e.code 推，不用 e.key：后者会被输入法、键盘布局和 Shift 改写（按 Shift+2 得到的是 '@'），存进去就是一个按不出来的键。

/** @type {Record<string, string>} */
const CODES = {
  Space: 'Space', Enter: 'Return', NumpadEnter: 'Return', Tab: 'Tab',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
};

/** 主键；只按了修饰键、或认不出来的回空串 @param {string} code */
export function mainKey(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return 'num' + code.slice(6);
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return CODES[code] || '';
}

/** @typedef {{ code: string, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean, metaKey?: boolean }} Pressed */
/** 此刻按着哪几个修饰键 @param {Pressed} e */
export const modsOf = (e) => [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter((x) => typeof x === 'string');
/** 组成的 accelerator；还没按主键回空串 @param {Pressed} e */
export function acceleratorOf(e) {
  const key = mainKey(e.code || '');
  return key ? [...modsOf(e), key].join('+') : '';
}

/** @type {Record<string, string>} */
const CAPS = { CommandOrControl: 'Ctrl', Command: 'Cmd', Control: 'Ctrl', Super: 'Win', Return: 'Enter', Plus: '+' };
/** accelerator → 键帽上的字 @param {string} accelerator @returns {string[]} */
export const capsOf = (accelerator) => accelerator.split('+').filter(Boolean).map((p) => CAPS[p] || p);
