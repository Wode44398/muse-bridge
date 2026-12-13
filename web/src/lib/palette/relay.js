// 系统级小窗（桌面客户端全局热键呼出的那条输入条）里的面板，把「要到主窗口做」的动作交到这里做完：
// 小窗自己没有分页、设置和工作空间。消息由小窗经客户端的 quick.escalate 送来（App.svelte 里接），只有一扇窗口会收到。
// 只认下面这几种去处；原地就能做完的事（批准、停止、改设置、执行操作）小窗自己做，不走这里。
import { palette } from '../palette.svelte.js';
import { perform } from './actions.js';
import { pageItems } from './pages.js';
import { commandItems } from './commands.svelte.js';
import { openSettings } from '../settingsNav.svelte.js';
import { handoffToClaude } from '../claudeHandoff.js';
import { me } from '../state.svelte.js';

const SESSION_ACTS = new Set(['open', 'split', 'window']), FILE_ACTS = new Set(['preview', 'reveal', 'attach']);

export async function relayed(raw) {
  let msg = null;
  try { msg = JSON.parse(String(raw || '')); } catch { return; }
  if (!msg || typeof msg !== 'object' || me.kind === 'none') return;
  const m = palette;
  if (m.open) m.close();
  try {
    switch (msg.kind) {
      case 'session': {
        const r = msg.ref || {};
        if (r.id && r.agent && SESSION_ACTS.has(msg.act)) await perform(m, { kind: 'session', ref: { agent: String(r.agent), id: String(r.id), title: String(r.title || ''), projectId: r.projectId || null, st: 'idle' } }, msg.act);
        break;
      }
      case 'file': if (msg.rel && FILE_ACTS.has(msg.act)) await perform(m, { kind: 'file', ref: { rel: String(msg.rel) } }, msg.act); break;
      case 'setting': if (msg.secId) openSettings(String(msg.secId)); break;
      case 'page': { const p = pageItems().find((x) => x.id === msg.id); if (p) await perform(m, { kind: 'page', ref: p }, msg.act === 'window' ? 'window' : 'open'); break; }
      case 'cmd': { const c = commandItems(m).find((x) => x.id === msg.id); if (c?.leaves && !c.params?.length) await c.run(m, {}); break; }
      case 'routine': await perform(m, { kind: 'routine', ref: {} }, 'manage'); break;
      case 'handoff': if (msg.text) handoffToClaude(String(msg.text), msg.send ? { send: true } : undefined); break;
    }
  } catch {}
}
