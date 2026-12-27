// 登录 Windows 时打开 Bridge：桌面客户端的 autostart 桥。supported 要问过才知道（连着本机工程的形态没有），
// 所以「有没有这项能力」也从这里答。
import { t, tr } from '../../lib/i18n.js';
import { refused } from '../adapters/cell.js';

const bridge = () => { try { return window.BridgeDesktop?.autostart || null; } catch { return null; } };

export const autostart = $state({ supported: undefined, enabled: undefined, failed: false });

let going = null;
export function loadAutostart() {
  return (going ||= (async () => {
    const b = bridge();
    if (!b) { autostart.supported = false; return true; }
    try {
      const s = await b.state();
      autostart.supported = !!s?.supported; autostart.enabled = !!s?.enabled; autostart.failed = false;
      return true;
    } catch { autostart.failed = true; return false; }
  })().finally(() => { going = null; }));
}

/** 客户端回什么就画什么：没改成时开关停在原处，把原因说出来 */
export async function setAutostart(want) {
  const s = await bridge().set(!!want);
  if (typeof s?.enabled === 'boolean') autostart.enabled = s.enabled;
  if (s?.ok === false || autostart.enabled !== !!want) throw refused(tr(s?.error || '') || t('Windows 未保存此设置'));
  return s;
}
