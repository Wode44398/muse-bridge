import { listConversations, loadConversation } from '../codex-history.mjs';
import { ownsThread } from '../ownership.mjs';
import { eventsFor } from './rollout.mjs';

const norm = value => String(value || '').replace(/\s+/g, ' ').trim();
const clip = (s, index = 0) => {
  const start = Math.max(0, index - 58);
  return (start ? '…' : '') + s.slice(start, start + 250) + (s.length > start + 250 ? '…' : '');
};

export function joinTurns(messages, events) {
  const raw = [...(events?.turns.values() || [])];
  let start = 0;
  const pairs = [];
  for (let i = 0; i < messages.length; i++) {
    const u = messages[i];
    if (u.role !== 'user') continue;
    const a = messages[i+1]?.role === 'assistant' ? messages[i+1] : {};
    const record = a.record || {};
    // 不能按下标硬拼，自动审查、压缩、分叉都可能令两边轮数不等。
    let idx = raw.findIndex((x, j) => j >= start && (record.turnId ? x.turnId === record.turnId
      : x.user !== undefined && norm(x.user) === norm(u.text)));
    if (idx < 0 && !record.turnId && norm(u.text) && norm(a.text)) {
      const matches = raw.filter((x, j) => j >= start && norm(x.user).includes(norm(u.text))
        && x.entries.some(e => e.kind === 'assistant' && norm(e.text) === norm(a.text)));
      if (matches.length === 1) idx = raw.indexOf(matches[0]);
    }
    const ev = raw[idx];
    if (ev) start = idx + 1;
    const entries = ev?.entries.filter(x => x.kind !== 'assistant' || norm(x.text) !== norm(a.text)) || [];
    const patches = record.diff?.split(/(?=^diff --git )/m).filter(Boolean) || [];
    for (const text of patches) {
      const file = /^diff --git a\/.+? b\/(.+)$/m.exec(text)?.[1] || '';
      if (file && !entries.some(x => x.file && (x.file === file || x.file.replaceAll('\\','/').endsWith('/'+file)))) {
        entries.push({ kind: 'code', file, text: file + '\n' + text });
      }
    }
    pairs.push({ u, a, record, ev, entries, index: pairs.length });
  }
  return pairs;
}

function changeOf(x, detail) {
  const diff = x.text.slice(x.text.indexOf('\n') + 1);
  let plus = 0, minus = 0;
  for (const line of diff.split('\n')) {
    if (x.type === 'add' || (line.startsWith('+') && !line.startsWith('+++ '))) plus++;
    else if (x.type === 'delete' || (line.startsWith('-') && !line.startsWith('--- '))) minus++;
  }
  return { file: x.file, id: x.id, plus, minus, type: x.type, ...(detail ? { diff } : {}) };
}

export function collectRows(session, pairs, filter, result) {
  const { rows, models } = result;
  const { mode, kind, model, since, until, detail } = filter;
  const q = String(filter.q || '').trim().toLowerCase();
  const seen = new Set();
  for (const { u, a, record, ev, entries, index } of pairs.slice().reverse()) {
    const turnId = record.turnId || ev?.turnId || '';
    const exact = record.at || ev?.at;
    const at = exact || session.mtime;
    const actualModel = record.model || ev?.model || '';
    if (actualModel) models.add(actualModel);
    if ((model && model !== actualModel) || at < since || (until && at >= until)) continue;
    const base = { sid: session.id, title: session.title, project: session.projectName, projectId: session.projectId,
      at, approximate: !exact, index, turnId, model: actualModel, prompt: norm(u.text).slice(0, 120), total: pairs.length };
    const files = (a.attachments || []).filter(f => f?.path).map(f => ({ name: f.name || f.path.split(/[\\/]/).pop(), path: f.path, kind: f.kind }));
    if (mode === 'timeline') {
      if (detail != null && index !== detail) continue;
      const changes = entries.filter(x => x.file).map(x => changeOf(x, detail != null));
      const tests = entries.filter(x => x.test).map(x => ({ id: x.id, cmd: x.test.slice(-220), exit: x.exit }));
      const status = record.status || (/任务失败|连接中断，回答到此截断/.test(a.text) ? 'error' : '');
      if (kind === 'code' && !changes.length || kind === 'test' && !tests.length || kind === 'file' && !files.length) continue;
      rows.push({ ...base, status, changes, tests, files, text: clip(norm(a.text)), partial: !!record.incomplete });
      continue;
    }
    const add = (type, text, id, file) => {
      if (kind && type !== kind && !(kind === 'chat' && ['user','assistant','title'].includes(type))) return;
      const source = String(text || '');
      const pos = source.toLowerCase().indexOf(q);
      if (pos < 0 || !source) return;
      rows.push({ ...base, kind: type, id, file, text: clip(source, pos) });
    };
    if (q && index === pairs.length-1 && !String(u.text).toLowerCase().includes(q)) add('title', session.title);
    if (q) {
      if (kind === 'code') {
        for (const [source, role] of [[u.text,'user'],[a.text,'assistant']]) {
          for (const match of String(source || '').matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
            if (match[1].toLowerCase().includes(q)) {
              rows.push({ ...base, kind:'code', anchor:role, text:clip(match[1],match[1].toLowerCase().indexOf(q)) });
            }
          }
        }
      }
      add('user', u.text);
      add('assistant', a.text);
      for (const x of entries) add(x.kind, x.text, x.id);
    }
    for (const file of files) {
      if (!seen.has(file.path)) add('file', file.name + '\n' + file.path, '', file);
      seen.add(file.path);
    }
  }
}

export async function queryJournal(ctx, body, homeOf, closed) {
  const result = { rows: [], models: new Set(), partial: 0 };
  const directories = new Map();
  const sessions = listConversations(ctx.codexHist).filter(s => !s.archived && (!body.project || s.projectId === body.project)
    && (!body.sid || s.id === body.sid));
  for (const session of sessions) {
    if (closed()) break;
    if (!ownsThread(ctx, session.id)) continue;
    let home;
    try { home = homeOf(ctx, session.id); } catch { home = null; }
    const data = loadConversation(session.id, ctx.codexHist, { home, journal: true });
    if (!data) { result.partial++; continue; }
    const events = await eventsFor(home, session.id, directories).catch(() => null);
    if (!ownsThread(ctx, session.id)) continue;
    const pairs = joinTurns(data.messages, events);
    if (!events || events.partial || pairs.some(pair => !pair.ev)) result.partial++;
    collectRows(session, pairs, body, result);
  }
  const start = Math.max(0, Number(body.offset) || 0);
  const rows = result.rows.sort((a,b) => b.at - a.at || b.index - a.index);
  return { rows: rows.slice(start, start+50), total: rows.length, models: [...result.models].sort(), partial: result.partial };
}
