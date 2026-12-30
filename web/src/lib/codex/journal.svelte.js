import { codex, current } from './store/state.svelte.js';
import { openThread } from './store/sessions.svelte.js';
import { me } from '../state.svelte.js';
import { kindOf, openPreview } from '../preview.svelte.js';
import { t } from '../i18n.js';

const seenKey = () => 'cx-inbox:' + me.kind + ':' + (me.uid || me.user || '');

export function loadSeen() {
  try { codex.seen = JSON.parse(localStorage.getItem(seenKey()) || '{}') || {}; } catch { codex.seen = {}; }
}

export function seen(session) {
  if (!session) return;
  const { id, latest } = session;
  if (codex.unread[id]) delete codex.unread[id];
  if (!latest?.at || codex.seen[id] === latest.at) return;
  codex.seen[id] = latest.at;
  try { localStorage.setItem(seenKey(), JSON.stringify(codex.seen)); } catch {}
}

export function inboxRows() {
  const rows = [];
  const sessions = new Map(codex.sessions.map(s => [s.id, s]));
  for (const sid of Object.keys(codex.liveRuns)) {
    if (!sessions.has(sid)) sessions.set(sid, { id: sid, title: codex.liveRuns[sid].userText });
  }
  for (const s of sessions.values()) {
    const th = codex.threads[s.id], turn = th?.turns.at(-1), ask = th?.ask;
    const last = s.latest;
    const unread = codex.unread[s.id] || (last?.at && last.at > (codex.seen[s.id] || 0) && last.status);
    const base = { sid: s.id, title: s.title || th?.title, project: s.projectName, projectId: s.projectId,
      at: last?.at || s.mtime || turn?.startedAt, kind: 'assistant' };
    const question = turn?.live && turn.rows.findLast((r, i, all) => r.questions?.length && !all.slice(i+1).some(x => x.kind === 'steer' && !x.relay));
    if (ask || question) rows.push({ ...base, priority: ask?.kind === 'perm' ? 0 : 1, kind: 'ask', id: ask ? '' : question.itemId,
      text: ask?.questions?.[0]?.question || ask?.command || ask?.message || question?.text || turn?.user?.text || '', at: turn?.startedAt || base.at });
    if (unread) {
      const failed = ['error','stopped'].includes(unread);
      const relay = last?.report || null;
      const report = relay || turn?.rows.findLast(x => x.rk === 'report') || (turn?.relay?.rk === 'report' && turn.relay);
      rows.push({ ...base, priority: failed ? 2 : report ? 3 : 4, turnId: last?.turnId,
        id: report?.id, kind: report && !failed ? 'report' : 'assistant',
        text: report?.text || last?.preview || th?.error || turn?.answer || '', session: s });
    }
  }
  return rows.sort((a,b) => a.priority - b.priority || b.at - a.at);
}

export function nameOf(view) {
  return view === 'inbox' ? t('收件箱') : view === 'timeline' ? t('项目时间线') : t('全局搜索');
}

export function visit(row) {
  const from = codex.view;
  const scroll = document.querySelector('.cx-host .pg')?.scrollTop || 0;
  openThread(row.sid);
  codex.drawer = false;
  codex.returnView = { from, scroll, sid: row.sid };
  codex.jump = { sid: row.sid, index: row.index, total: row.total, turnId: row.turnId, kind: row.anchor || row.kind, item: row.id, prompt: row.prompt };
}

export function preview(files, index, e) {
  const rect = e.currentTarget.getBoundingClientRect();
  const items = files.map(({ sid, file }) => ({ origin:'codex', id:sid, path:file.path, name:file.name, kind:file.kind && file.kind !== 'file' ? file.kind : kindOf(file.name) })); // 服务端认不出的一律记 'file'，那就按文件名再认一次（epub）
  items[index].originRect = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  openPreview(items, index);
}

export function dateText(at) {
  return at ? new Date(at).toLocaleString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false }) : '';
}

export function activeProject() {
  return current().projectId || codex.projectId || codex.projects[0]?.id || (codex.sessions.some(s => s.projectId === 'projectless') ? 'projectless' : '');
}
