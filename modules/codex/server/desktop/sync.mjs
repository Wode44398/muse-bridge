import path from 'node:path';
import { existsSync, readFileSync, renameSync, mkdirSync, writeFileSync } from 'node:fs';
import { setImmediate as yieldIO } from 'node:timers/promises';
import { busPublish } from '@bridge/core/runtime/bus.mjs';
import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { contextFor } from '@bridge/core/runtime/identity.mjs';
import { fold } from '@bridge/core/project-paths.mjs';
import { registryDir, LOCAL_ID } from '../pool/accounts.mjs';
import { listAppServers } from '../runtime/instances.mjs';
import { claimThread, threadAccount, canImportThread } from '../ownership.mjs';
import { listProjects, createProject, renameProject, setProjectOrder } from '../codex-projects.mjs';
import { PROJECTLESS } from '../projectless.mjs';
import { scan, transcript } from './source.mjs';

const settingsFile = () => path.join(registryDir(), 'desktop-sync.json');
const read = file => existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : null;
function save(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify(data));
  renameSync(file + '.tmp', file);
}
const settings = () => read(settingsFile()) || { enabled: false };
const side = (ctx,id) => path.join(ctx.codexHist, id + '.json');
const status = s => ({ enabled: !!s.enabled, last: s.last, error: s.error || '' });
let pending = Promise.resolve();
export function serialize(fn) {
  const task = pending.then(fn);
  pending = task.catch(() => {});
  return task;
}

async function inventory(ctx) {
  if (ctx.kind !== 'admin') throw Object.assign(new Error('仅管理员可导入桌面端记录'),{ status:403 });
  const groups = await scan(ctx);
  for (const group of groups) {
    group.threads = group.threads.filter(row => {
      if (!canImportThread(ctx, row.id)) return false;
      const prev = read(side(ctx,row.id));
      if (prev && !prev.desktop) return false;
      row.linked = !!prev;
      row.changed = !prev || (threadAccount(row.id) === LOCAL_ID && (prev.desktop !== revision(row) || prev.projectId === 'desktop-missing' && !group.missing));
      return true;
    });
  }
  return groups.filter(g => g.workspace || g.threads.length);
}
const revision = row => JSON.stringify([row.updated,row.title,row.pinned,row.archived, ...(row.workspacePath === undefined ? [] : [PROJECTLESS, row.workspacePath])]);
const baseline = groups => groups.flatMap(g => [g.key,...g.threads.map(t => t.id)]);

export async function view(ctx, full) {
  const info = status(settings());
  if (!full) return info;
  const groups = await inventory(ctx);
  return { ...info, groups: groups.map(g => ({ ...g, threads: g.threads.map(({file, ...row}) => row) })) };
}

export async function configure(ctx, enabled) {
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('无效的同步设置'), {status:400});
  const s = settings();
  if (enabled !== s.enabled) {
    s.enabled = enabled;
    // 固定启用时的清单，避免自动补入用户刻意略过或从 Bridge 移除的旧记录。
    s.seen = enabled ? baseline(await inventory(ctx)) : [];
    s.error = '';
    s.last = null;
    save(settingsFile(), s);
  }
  return status(s);
}

function projectFor(ctx, g, auto, seen, result) {
  if (g.projectless) return { id: PROJECTLESS, name: '' };
  if (g.missing) return { id: 'desktop-missing', name: g.name };
  const file = ctx.codexProjects;
  const existing = listProjects(file).find(p => fold(p.path) === fold(g.path));
  if (existing) return existing;
  if (auto && seen.has(g.key)) {
    const old = read(file)?.projects?.find(p => fold(p.path) === fold(g.path));
    if (old?.removed) return old;
  }
  const project = createProject(file, ctx, { path: g.path, name: g.name });
  result.projects++;
  return renameProject(file, project.id, g.name);
}

async function importOne(ctx, row, project) {
  const turns = await transcript(row);
  if (!turns.length) throw new Error('未找到已完成的对话记录');
  const id = row.id;
  const filename = side(ctx,id);
  const prev = read(filename);
  // 读取旧版压缩文件期间用户可能已移除、迁号或开始新一轮。
  if (!!prev !== row.linked || (prev && (!prev.desktop || threadAccount(id) !== LOCAL_ID)) || !canImportThread(ctx,id)) return false;
  const gen = findGenBySession('codex:' + ctx.key,id);
  const server = listAppServers().find(s => s.id === LOCAL_ID);
  if ((gen && !gen.done) || server?.turns?.has(id)) return false;
  if (prev) {
    const native = new Map(turns.map((t,index) => [t.record?.turnId,index]));
    for (let i = 1; i < prev.turns.length; i += 2) {
      const old = prev.turns[i];
      if (!old.record?.turnId || !native.has(old.record.turnId)) throw new Error('本地记录与桌面端不一致');
      const at = native.get(old.record.turnId);
      if (old.record.diff || old.record.report || prev.turns[i-1].attachments?.length || old.attachments?.length) {
        turns.splice(at-1, 2, prev.turns[i-1], old);
      }
    }
  }
  if (!prev && !claimThread(ctx,id,LOCAL_ID)) return false;
  const keepProject = prev && prev.projectId !== 'desktop-missing' && prev.projectId !== PROJECTLESS && project.id !== PROJECTLESS;
  save(filename, {
    id, created: row.created, model: row.model, ...prev, accountId: LOCAL_ID,
    projectId: keepProject ? prev.projectId : project.id, projectName: keepProject ? prev.projectName : project.name,
    workspacePath: row.workspacePath,
    title: prev?.customTitle ? prev.title : row.title || turns[0].text.slice(0,60),
    archived: prev?.archiveOverride ?? row.archived, pinned: row.pinned,
    updated: Math.max(prev?.updated || 0,row.updated), desktop: revision(row), turns,
  });
  return true;
}

export async function sync(ctx, selection = null) {
  const auto = selection === null;
  const s = settings();
  if (auto && !s.enabled) return;
  const seen = new Set(s.seen);
  const groups = await inventory(ctx);
  const selected = new Set(selection);
  const result = { projects:0, imported:0, updated:0, failed:0, ids:[] };
  const initial = listProjects(ctx.codexProjects).map(p => p.id);
  const added = [];
  for (const g of groups) {
    const rows = g.threads.filter(t => t.changed && (auto ? t.linked || !seen.has(t.id) : selected.has(t.id)));
    const want = !g.projectless && !g.missing && (auto ? !seen.has(g.key) && g.workspace : selected.has(g.key));
    if (!rows.length && !want) continue;
    let project;
    try {
      project = projectFor(ctx,g,auto,seen,result);
      seen.add(g.key);
      if (!g.projectless && !g.missing && !initial.includes(project.id) && !project.removed) added.push(project.id);
    } catch { result.failed += rows.length || 1; continue; }
    for (const row of rows) {
      try {
        if (await importOne(ctx,row,project)) {
          result.ids.push(row.id);
          result[row.linked ? 'updated' : 'imported']++;
          seen.add(row.id);
        } else result.failed++;
      } catch { result.failed++; }
      await yieldIO();
    }
  }
  if (added.length) {
    const current = listProjects(ctx.codexProjects).map(p => p.id);
    setProjectOrder(ctx.codexProjects,[...current.filter(id => !added.includes(id)), ...added]);
  }
  if (s.enabled) {
    s.seen = [...seen];
    if (auto) {
      s.last = Date.now();
      s.error = result.failed ? '部分记录未同步，将在下次同步时重试' : '';
    }
    save(settingsFile(),s);
  }
  if (result.projects || result.ids.length) busPublish(ctx.key,{type:'codex.desktop', ids:result.ids});
  return result;
}

let timer, ticking = false;
export function startDesktopSync() {
  if (timer) return;
  timer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      await serialize(async () => {
        if (!settings().enabled) return;
        const ctx = contextFor({kind:'admin'});
        if (!ctx.allowCodex) return;
        try { await sync(ctx); }
        catch { save(settingsFile(),{...settings(),error:'无法读取本机 Codex 数据，将在下次同步时重试'}); }
      });
    } catch (e) { console.warn('[codex] 同步设置不可用',e.message); }
    finally { ticking = false; }
  }, 60000);
  timer.unref();
}
