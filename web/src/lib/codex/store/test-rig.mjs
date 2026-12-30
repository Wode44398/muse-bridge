// store 的测试台：把实际的 store 编译出来，网络、总线、通知这些换成替身。每个测试文件一份独立的状态。
// i18n-ignore-file：替身源码，不是界面文字
import { after } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileModule } from 'svelte/compiler';

const root = mkdtempSync(join(tmpdir(), 'cx-selection-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'codex/store'), { recursive: true });
const put = (name, code) => writeFileSync(join(root, name), code);
export const load = (name) => import(pathToFileURL(join(root, name)).href);
put('package.json', '{"type":"module"}');
for (const name of ['state', 'catalog', 'sessions', 'run']) {
  const filename = name + '.svelte.js';
  const source = readFileSync(new URL(filename, import.meta.url), 'utf8');
  const { js } = compileModule(source, { filename, generate: 'client' });
  put('codex/store/' + filename, js.code.replaceAll('svelte/internal/client', import.meta.resolve('svelte/internal/client')));
}
mkdirSync(join(root, 'codex/thread'), { recursive: true });
put('codex/thread/words.js', "export const pickAccount = (pool) => (pool?.accounts || []).find((a) => a.id === pool.activeId) || null;");
for (const name of ['codex/turns.js', 'codex/store/asks.js', 'speedTier.js']) {
  put(name, `export * from '${new URL('../../' + name, import.meta.url).href}';`);
}
put('state.svelte.js', 'export const me = {}, caps = {}, ui = {};');
put('caps.js', 'export const codexCapabilities = () => null;');
put('i18n.js', 'export const t = String, tr = String;');
put('api.js', 'export const api = {};');
put('bus.js', 'export let emit; export const busOn = fn => { emit = fn; };');
put('notices.svelte.js', 'export const noticeSessionSeen = () => {};');
put('dock.svelte.js', 'export const noteCodexAgentBrowser = () => {};');
put('fsSync.svelte.js', 'export const noteFsChange = () => {};');
put('codex/settings-logic.js', 'export const visibleCodexAccounts = () => [];');
put('codex/feedback.js', 'export const haptic = () => {}, processHaptic = haptic, resetProcessHaptic = haptic, chime = haptic;');
put('codex/motion.js', 'export const reduced = () => false;');
put('codex/prefs.svelte.js', 'export const codexPrefs = { splitUltra: false };');
put('codex/promptPresets.svelte.js', 'export const codexPresets = { adoptPresetDraft() {}, resetPresetDraft() {}, notePresetSent() {}, draftPreset: () => null, presetSettled: () => null };');
put('codex/context.svelte.js', 'export const draftContext = () => null;');
put('codex/store/sync.js', readFileSync(new URL('sync.js', import.meta.url), 'utf8'));
put('codex/store/warm.js', 'export const prewarm = () => {}, prewarmUsed = prewarm;');
put('codex/api.js', 'export const codexApi = { turns: async () => ({}), usage: async () => ({}) };');
put('sse.js', `
  export let sent, stream;
  export function startChat(data, handlers) { sent = data; stream = handlers; return {}; }
  export const live = { runs: null };   // 给了就按它答「这条会话还在不在跑」，不给一律接得上
  export async function resumeActive(handlers, { session } = {}) {
    if (live.runs && !live.runs().includes(session)) return null;
    stream = handlers; return {};
  }
`);
