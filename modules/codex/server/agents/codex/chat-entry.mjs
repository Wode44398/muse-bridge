// POST /api/chat agent:'codex' 的入口：校验请求、定项目、过附件守卫，再交给编排（agents/codex.mjs）。
// 模型 / 强度 / 服务档在编排里按所选号的模型目录夹紧（各号目录不同）；这里只挡掉不像 id 的值。
import { PROJECTLESS, createChatWorkspace, chatWorkspace } from '../../projectless.mjs';

import { draftMemory } from '../../settings/host-memory.mjs';
import path from 'node:path';
import * as codexProjects from '../../codex-projects.mjs';
import * as codexHist from '../../codex-history.mjs';
import { runCodexChat } from '../codex.mjs';
import { hubNamed, resolveHubModel } from '../../hub/provider.mjs';
import { paysSelfAt } from '../../member/place.mjs';
import { voiceFieldsOf } from './voice.mjs';
import { quoteFieldsOf } from './chat-quote.mjs';
import { vizPlatform } from '@bridge/core/mcp/visualize.mjs';

const replyJson = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const idish = (v) => (typeof v === 'string' && /^[\w.:\-]{1,80}$/.test(v) ? v : undefined);
const pick = (v, max = 80) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

// 模型名：号池模型是普通 id；模型中心的是「<服务>/<模型>」（模型 id 自己也可能带 /），解析不出来的照样往下传，
// 由编排报「已没有这个模型」；在这里丢掉就成了没点名，会换成别的模型跑
// 没给 = undefined：续聊时编排沿用这个会话上一轮的模型，新会话用默认
function modelOf(v, ctx) {
  if (typeof v === 'string' && v.length <= 300 && v.includes('/') && (hubNamed(v) || resolveHubModel(v, ctx))) return v;
  return idish(v);
}

function attachmentMetaOf(parsed, files) {
  const allowed = new Set(files.map((p) => path.resolve(p)));
  return (Array.isArray(parsed.codexAttachmentMeta) ? parsed.codexAttachmentMeta : [])
    .filter((item) => item && typeof item.path === 'string' && allowed.has(path.resolve(item.path)))
    .map((item) => ({
      path: path.resolve(item.path),
      name: String(item.name || path.basename(item.path)).slice(0, 260),
      kind: String(item.kind || '').slice(0, 20),
      mime: String(item.mime || '').slice(0, 120),
      size: Math.max(0, Number(item.size) || 0),
      ...voiceFieldsOf(item),
      // 引用的对话：kind:'chat' 连同被引的是哪一家的哪条会话一起留下（编排写进侧车，重开线程时画成对话卡）
      ...quoteFieldsOf(item),
    }));
}

// 既有会话钉在原目录；只有旧版缺少归属的会话才补默认项目。
export function projectOf(ctx, sessionId, wantId) {
  let projectId = wantId ? String(wantId) : '';
  let pinned = false;   // 已有会话：钉在它原来的项目上（那个项目从侧栏移除了也照样能续聊）
  if (sessionId) {
    let previous = codexHist.loadConversation(sessionId, ctx.codexHist, { home: null });
    if (previous && !previous.projectId) {
      const workspaceProject = codexProjects.createProject(ctx.codexProjects, ctx, { path: ctx.cwd });
      codexHist.assignProject(sessionId, ctx.codexHist, workspaceProject);
      previous = codexHist.loadConversation(sessionId, ctx.codexHist, { home: null });
    }
    if (previous?.projectId) {
      if (projectId && projectId !== previous.projectId) return { status: 400, error: '无法将已有会话移至其他项目' };
      projectId = previous.projectId;
      pinned = true;
      if (projectId === PROJECTLESS) {
        try { return { project: chatWorkspace(ctx, previous) }; }
        catch (e) { return { status: e.status, error: e.message }; }
      }
    }
  }
  if (projectId === 'desktop-missing') return { status: 409, error: '原工作空间不可用，请恢复原目录后重新同步' };
  if (!projectId) return { status: 400, error: '请先选择或创建项目' };
  const project = codexProjects.getProject(ctx.codexProjects, projectId);
  if (!project) return { status: 400, error: '项目不存在或无权访问' };
  // 从侧栏移除了的项目只给它名下已有的线程用；新线程要先把文件夹重新添加回来（客户端手里的项目 id 过期时才会走到这里）
  if (project.removed && !pinned) return { status: 400, error: '该项目已从侧栏移除，请重新添加后再新建线程' };
  try { return { project: { ...project, path: codexProjects.authorizeProjectPath(ctx, project.path) } }; }
  catch (e) {
    // 项目文件夹被删 / 改名后，项目记录还在：说清是哪个项目、哪个路径，用户才知道去改路径或移除项目
    const gone = e?.status === 404;
    const error = gone
      ? `项目「${project.name || project.id}」的文件夹不存在了：${project.path}。把文件夹放回原处，或换一个项目发消息`
      : (e?.message || '项目路径不可用');
    return { status: e?.status || 400, error };
  }
}

/** 这一轮花的是不是他自己的账号：是的话核心不拿服主给的额度拦他，也不记一轮（routes/chat.mjs）。 */
codexChatEntry.selfPaid = (ctx, { sessionId, parsed }) => paysSelfAt(ctx, sessionId || null, modelOf(parsed.codexModel, ctx));
export function codexChatEntry(req, res, { parsed, message, sessionId, ctx, attachments, client = null, billed = false }) {
  // 预热、打开首页和空消息都不应生成目录。
  const fresh = !sessionId && (!parsed.codexProjectId || parsed.codexProjectId === PROJECTLESS);
  const p = fresh ? {} : projectOf(ctx, sessionId, parsed.codexProjectId);
  if (p.error) return replyJson(res, p.status, { error: p.error });
  const files = attachments(fresh ? [] : [p.project.path]);
  if (!message && !files.length) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('empty message'); return; }
  if (fresh) {
    try { p.project = createChatWorkspace(ctx); }
    catch { return replyJson(res, 409, { error: '无法创建对话目录' }); }
  }
  return runCodexChat(req, res, {
    message, sessionId, billed,
    codexModel: modelOf(parsed.codexModel, ctx),
    codexEffort: idish(parsed.codexEffort),
    codexUltra: typeof parsed.codexUltra === 'boolean' ? parsed.codexUltra : undefined,
    // 速度档：显式给了才算选过（'standard' / 'fast' / 'ultrafast'，老前端的 'default' / 'priority' 照收）；不给 = 沿用上一轮
    codexServiceTier: parsed.codexServiceTier === undefined ? undefined : (idish(parsed.codexServiceTier) || null),
    codexProject: p.project, attachments: files, attachmentMeta: attachmentMetaOf(parsed, files), ctx,
    // 指定号只给管理员；审批 / 沙箱由 resolvePolicy 夹到身份允许的档
    codexAccount: ctx?.kind === 'admin' ? pick(parsed.codexAccount) : undefined,
    codexApproval: pick(parsed.codexApproval, 20),
    codexSandbox: pick(parsed.codexSandbox, 30),
    ...(ctx?.kind === 'admin' && parsed.codexMemory ? { codexMemory: draftMemory(parsed.codexMemory) } : {}),
    codexMode: parsed.codexMode === 'plan' ? 'plan' : undefined,
    continues: sessionId ? idish(parsed.codexContinue) : undefined,   // 接着跑没跑成的那一轮（它的编号）；这时 message 只是给不认识这个字段的服务端看的
    codexPromptPreset: pick(parsed.codexPromptPreset, 48),   // 新对话点名的系统提示词预设；没选过不带，按文件夹指派
    // 这条消息从哪台客户端发来：设备工具的默认目标、手机工具能不能用、图表按手机版还是桌面版出
    turnOrigin: client?.origin || null,
    vizPlatform: vizPlatform({ phone: client?.fromPhone === true, narrow: client?.narrow === true }),
  });
}
