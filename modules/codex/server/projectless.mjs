import { lstatSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { authorizeProjectPath, fold } from '@bridge/core/project-paths.mjs';

// 旧记录缺少 projectId 会被迁入默认项目，显式标记让对话目录只跟随线程。
export const PROJECTLESS = 'projectless';
export const chatLocation = (project) => project?.id === PROJECTLESS ? { workspacePath: project.path } : {};

function folder(parent, name) {
  const dir = path.join(parent, name);
  try { mkdirSync(dir); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!lstatSync(dir).isDirectory()) throw new Error('对话目录不可用');
  return dir;
}

export function createChatWorkspace(ctx, now = new Date()) {
  const base = ctx.kind === 'admin' ? folder(os.homedir(), 'Documents') : authorizeProjectPath(ctx, ctx.cwd);
  const date = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  const day = folder(folder(base, 'Codex'), date);
  // 不把第一条消息写入路径。原子分配避免不同设备同时发送时共用目录。
  for (let i = 1; ; i++) {
    const suffix = i <= 100 ? i : randomUUID();
    const dir = path.join(day, i === 1 ? 'new-chat' : 'new-chat-' + suffix);
    try { mkdirSync(dir); }
    catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    const cwd = authorizeProjectPath(ctx, dir);
    folder(cwd, 'work');
    folder(cwd, 'outputs');
    return { id: PROJECTLESS, name: '', path: cwd };
  }
}

// 目录丢失或被替换时，不能在默认项目中继续执行。
export function chatWorkspace(ctx, conversation) {
  const dir = conversation?.workspacePath;
  if (!dir || !path.isAbsolute(dir)) throw unavailable();
  try {
    const cwd = authorizeProjectPath(ctx, dir);
    if (fold(cwd) === fold(path.resolve(dir))) return { id: PROJECTLESS, name: '', path: cwd };
  } catch {}
  throw unavailable();
}

function unavailable() {
  return Object.assign(new Error('对话目录不可用，请恢复原目录后重试'), { status: 409 });
}
