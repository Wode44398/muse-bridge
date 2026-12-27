// 适配层 · 通用：语言、原图、文本选择都是本机偏好；开机启动问桌面客户端；性能监控问安卓 App。
import { prefs, savePrefs } from '../../lib/state.svelte.js';
import { lang, setLang } from '../../lib/i18n.js';
import { perf, perfSent, perfSpan, refreshPerf, setPerf } from '../../lib/perf/watch.svelte.js';
import { chooseShell } from '../flag.svelte.js';
import { autostart, loadAutostart, setAutostart } from '../state/autostart.svelte.js';
import { ready } from './cell.js';

const PREF = { fullRes: 'fullResMedia', sysSelect: 'sysSelect' };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'general', standalone: true,
  local: (key) => key !== 'autostart',
  direct: true,   // 开机启动归这台电脑的客户端管，不经过服务器
  leaves: ['lang'],
  load: () => { refreshPerf(); return loadAutostart(); },
  cell(key) {
    if (key === 'lang') return ready(lang());
    if (key in PREF) return ready(!!prefs[PREF[key]]);
    if (key === 'perf') return ready(perf.on);
    if (key === 'perfLog') return ready(perfSpan());
    if (key === 'perfSent') return perfSent() ? ready(perfSent()) : null;
    if (key === 'autostart') {
      if (autostart.supported === false) return null;
      return ready(autostart.enabled, { load: autostart.enabled !== undefined ? 'ready' : autostart.failed ? 'failed' : 'loading' });
    }
    return undefined;
  },
  async send(key, v) {
    if (key === 'lang') setLang(v);
    else if (key === 'autostart') return setAutostart(v);
    else if (key === 'perf') setPerf(v);
    else { prefs[PREF[key]] = !!v; savePrefs(); }
    return {};
  },
  async act(key) { if (key === 'oldShell') await chooseShell('old'); },
};
