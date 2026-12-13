// 一轮用哪个工作目录、带哪些附加目录。发消息（agents/agy.mjs）、预挂载（premount.mjs）、预建新会话（spare.mjs）共用：
// 预先挂好的会话只有在挂载参数和真发消息时算出来的一模一样时才会被接着用，所以三处的口径不许漂。
// 出错回 { error, status }，由调用方决定怎么答（发消息答 4xx，预热就当没这回事）。

import { foldAgyPath } from '../../paths.mjs';
import { resolveVerifiedSessionCwd } from '../../sessions.mjs';
import { getProject, authorizeProjectPath } from '../../projects.mjs';
import { mintStandaloneDir, officialScratchDir } from '../../standalone.mjs';

const fail = (status, error) => ({ error, status });

function fromSettingsOrCtx(ctx, settings) {
  if (settings.defaultCwd) {
    try { return authorizeProjectPath(ctx, settings.defaultCwd); } catch { return ctx.cwd; }
  }
  return ctx.cwd;
}

function projectDir(ctx, projectId) {
  const proj = getProject(ctx.agyProjects, projectId);
  if (!proj) return fail(400, '项目不存在或无权访问');
  try { return { workDir: authorizeProjectPath(ctx, proj.path) }; }
  catch (err) { return fail(err?.status || 400, err?.message || '项目路径不可用'); }
}

/**
 * 已有会话续聊：以服务端已确认的会话归属为准，不许客户端借请求参数改项目或工作目录。
 * → { projectId, workDir } | { error, status }
 */
export async function resolveContinueTarget(ctx, sessionId, { parsed = {}, settings = {}, savedMeta = null } = {}) {
  let projectId = '';
  if (savedMeta?.projectId) {
    if (parsed.agyProjectId && String(parsed.agyProjectId) !== savedMeta.projectId) {
      return fail(400, '不能把已有会话切换到另一个项目');
    }
    projectId = savedMeta.projectId;
  }
  const verifiedCwd = savedMeta?.cwd || await resolveVerifiedSessionCwd(ctx, sessionId) || officialScratchDir(ctx, sessionId);
  if (verifiedCwd) {
    if (parsed.cwd && foldAgyPath(parsed.cwd) !== foldAgyPath(verifiedCwd)) {
      return fail(400, '不能更改已有会话的工作目录');
    }
    try { return { projectId, workDir: authorizeProjectPath(ctx, verifiedCwd) }; }
    catch (err) { return fail(err?.status || 400, err?.message || '工作目录不可用'); }
  }
  if (projectId) {
    const r = projectDir(ctx, projectId);
    return r.error ? r : { projectId, workDir: r.workDir };
  }
  return { projectId, workDir: fromSettingsOrCtx(ctx, settings) };
}

/**
 * 新会话。standaloneDir：「新建对话」要用的独立空目录——预建新会话时已经铸好一只（spare.mjs），给了就用它，不给就现铸。
 * → { projectId, workDir, standalone } | { error, status }
 */
export function resolveNewTarget(ctx, { parsed = {}, settings = {}, standaloneDir = '' } = {}) {
  let projectId = parsed.agyProjectId ? String(parsed.agyProjectId) : '';
  if (!projectId && !parsed.cwd && parsed.agyStandalone !== true && settings.defaultProjectId) {
    const defProj = getProject(ctx.agyProjects, settings.defaultProjectId);
    if (defProj) projectId = defProj.id;
  }
  if (parsed.agyStandalone === true && !projectId && !parsed.cwd) {
    // 「新建对话」：不进任何项目 / 文件夹，每条对话一只独立空目录（standalone.mjs）。默认项目设置不管它——是人点名要的对话
    if (standaloneDir) return { projectId, workDir: standaloneDir, standalone: true };
    try { return { projectId, workDir: mintStandaloneDir(ctx), standalone: true }; }
    catch (err) { return fail(500, err?.message || '对话目录创建失败'); }
  }
  if (projectId) {
    const r = projectDir(ctx, projectId);
    return r.error ? r : { projectId, workDir: r.workDir, standalone: false };
  }
  if (parsed.cwd) {
    try { return { projectId, workDir: authorizeProjectPath(ctx, parsed.cwd), standalone: false }; }
    catch (err) { return fail(err?.status || 400, err?.message || '工作目录不可用'); }
  }
  return { projectId, workDir: fromSettingsOrCtx(ctx, settings), standalone: false };
}

/** 新会话是不是「新建对话」（不进项目 / 文件夹）——和 resolveNewTarget 的判据一致，供预建新会话先认出要不要备一只目录 */
export function wantsStandalone(parsed = {}) {
  return parsed.agyStandalone === true && !parsed.agyProjectId && !parsed.cwd;
}

/**
 * 附加目录：会话记过的 + 新会话带上设置里的 + 这次请求里点名的。附件所在的上传目录不在这里（只有发消息才有附件）。
 * → { dirs } | { error, status }
 */
export function collectExtraDirs(ctx, { parsed = {}, settings = {}, savedMeta = null, isNew = false } = {}) {
  const extraDirs = [...(Array.isArray(savedMeta?.additionalDirectories) ? savedMeta.additionalDirectories : [])];
  if (isNew && Array.isArray(settings.additionalDirectories)) {
    for (const cfgDir of settings.additionalDirectories) {
      try {
        const authDir = authorizeProjectPath(ctx, cfgDir);
        if (!extraDirs.some((d) => foldAgyPath(d) === foldAgyPath(authDir))) {
          extraDirs.push(authDir);
        }
      } catch {}
    }
  }
  if (Array.isArray(parsed.additionalDirectories)) {
    for (const rawDir of parsed.additionalDirectories.slice(0, 8)) {
      try {
        const authDir = authorizeProjectPath(ctx, rawDir);
        if (!extraDirs.some((d) => foldAgyPath(d) === foldAgyPath(authDir))) {
          extraDirs.push(authDir);
        }
      } catch (err) {
        return fail(err?.status || 400, err?.message || '附加工作目录不可用');
      }
    }
  }
  return { dirs: extraDirs };
}

/** 这一轮最终交给 agy 的工作目录（runAgyChat 的口径：会话记过的优先，其次是上面解析出来的） */
export function turnWorkDir(ctx, { savedMeta = null, cwd = '', settings = {} } = {}) {
  return savedMeta?.cwd || cwd || settings.defaultCwd || ctx?.cwd || process.cwd();
}
