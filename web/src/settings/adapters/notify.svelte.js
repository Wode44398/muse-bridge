// 适配层 · 通知。全部只存本机：四类提醒在 bridge-claude-device，其余在 bridge-msg-notify 与 bridge-notify（lib/notices.svelte.js）。
// 桌面客户端的「接收通知」另有一份在客户端里（托盘菜单改的是它）：写的时候两份都写，客户端那边变了写回本机。
import { np, setNoticePref, kindValue, setKind, TONES, VIBES, pickPhoneTone, canPickPhoneTone, previewTone, previewVibe, browserPerm, requestBrowserPerm, testNotice } from '../../lib/notices.svelte.js';
import { isNativeDesktop } from '../../lib/nativeDesktop.js';
import { recall } from '../../lib/lastKnown.js';
import { t } from '../../lib/i18n.js';
import { ready } from './cell.js';

const KINDS = ['question', 'permission', 'done', 'error'];
const PREFS = ['inApp', 'preview', 'sound', 'vibrate', 'keepAlive'];
const android = () => { try { return window.AndroidStore || null; } catch { return null; } };
const client = () => { try { return window.BridgeDesktop?.agent || null; } catch { return null; } };

const readBattery = () => { try { return !!android()?.isIgnoringBattery?.(); } catch { return false; } };
let battery = $state(readBattery());

// 客户端说的是准：只改网页这一份，别再写回去
const adopt = (s) => { if (typeof s?.notify === 'boolean' && s.notify !== np.on) setNoticePref('on', s.notify); };
async function sync() {
  battery = readBattery();
  try { adopt(await client()?.state?.()); } catch {}
  return true;
}

const tone = () => (TONES.some((x) => x.id === np.tone) || (np.tone === 'custom' && canPickPhoneTone()) ? np.tone : 'system');
const toneOptions = () => [
  { value: 'system', label: t('系统通知声音') },
  ...TONES.map((x) => ({ value: x.id, label: x.label() })),
  ...(canPickPhoneTone() ? [{ value: 'custom', label: np.tone === 'custom' && np.toneName ? t('手机提示音 · {name}', { name: np.toneName }) : t('手机提示音') }] : []),
];
const BROWSER = { default: () => t('未开启'), denied: () => t('已阻止'), granted: () => t('开启') };
/** 以前在 dimensio 页关过通知的人才有。只看本机快照：读它的接口会把没在运行的 dimensio 拉起来 */
const dimensioOff = () => (recall('dimensio.settings')?.prefs?.items || []).some((x) => /^notify/.test(x?.key || '') && (x.value ?? x.default) === false);

/** @type {Record<string, () => import('../manifest/types').Cell>} */
const CELLS = {
  on: () => ready(np.on),
  tone: () => ready(tone(), { options: toneOptions() }),
  vibe: () => ready(np.vibe, { options: VIBES.map((x) => ({ value: x.id, label: x.label() })) }),
  battery: () => ready(battery),
  browser: () => ready(browserPerm.v, { text: BROWSER[browserPerm.v]?.() || '', tone: browserPerm.v === 'denied' ? 'warn' : undefined }),
  browserAsk: () => ready(browserPerm.v !== 'granted'),
  browserNote: () => ready(browserPerm.v === 'denied' ? t('浏览器已阻止通知。请在地址栏左侧的网站设置中改为「允许」。') : ''),
  previewNote: () => ready(isNativeDesktop() && !np.preview ? t('系统通知仍显示会话名与内容') : ''),
  dimensioOff: () => ready(dimensioOff()),
  summary: () => ready(np.on ? '' : t('关闭')),
  ...Object.fromEntries(KINDS.map((k) => [k, () => ready(kindValue(k))])),
  ...Object.fromEntries(PREFS.map((k) => [k, () => ready(np[k])])),
};

const ACTS = {
  hear: () => previewTone(tone()),
  feel: () => previewVibe(),
  test: () => testNotice(),
  askBrowser: () => requestBrowserPerm(),
  openOsSettings: () => android()?.openNotificationSettings?.(),
  grantBattery: () => android()?.requestIgnoreBattery?.(),
};

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'notify', local: true, standalone: true,
  load: sync,
  open() {
    sync();
    const off = client()?.onState?.(adopt);
    // 授权页、系统设置都在别处，回来时重读
    const back = () => { if (!document.hidden) battery = readBattery(); };
    document.addEventListener('visibilitychange', back);
    return () => { off?.(); document.removeEventListener('visibilitychange', back); };
  },
  cell: (key) => (Object.hasOwn(CELLS, key) ? CELLS[key]() : undefined),
  async send(key, v) {
    if (KINDS.includes(key)) setKind(key, v);
    else if (key === 'on') {
      setNoticePref('on', v);
      try { await client()?.setNotify?.(!!v); } catch {}   // 旧客户端没有这个口，只写本机
    } else if (key === 'tone') { if (v === 'custom') pickPhoneTone(); else setNoticePref('tone', v); }   // 手机铃声由系统的选择器回填
    else setNoticePref(key, v);
    return {};
  },
  async act(key) { await ACTS[key]?.(); },
};
