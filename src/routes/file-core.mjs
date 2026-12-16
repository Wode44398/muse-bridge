import path from 'node:path';
import {
  createWriteStream, statSync, existsSync, renameSync, rmSync,
  mkdirSync, cpSync, readFileSync, writeFileSync, openSync, closeSync,
} from 'node:fs';
import { pipeline } from 'node:stream';
import { readdir as readdirAsync, stat as statAsync, cp as cpAsync, rm as rmAsync } from 'node:fs/promises';
import { requireCtx, requireReadCtx } from '../runtime/identity.mjs';
import { readBody } from '../runtime/body.mjs';
import { sanitizeName, sweepStaleParts } from '../runtime/paths.mjs';
import { safeJoin, isPathInside, withinRoot } from '../runtime/http-file.mjs';
import { recyclePaths } from '../runtime/recycle.mjs';
import { authorizeProjectPath } from '../project-paths.mjs';
import { INTERNAL_IDENTITY } from '../runtime/identity.mjs';
import { noteWrites, noteUserWrite, noteUnknownWrite } from '../collab/memory/index.mjs';
import { guardedTarget, systemWriteViolation } from '../runtime/member-boundary.mjs';

// —— 共用记忆的写入回执（协作第 5 期 M1；设计第 4.5 节「用户」那一行、第 12 节第 6 条）——
// 文件路由改动成功之后把改到的绝对路径交给记忆模块（它只收落在本账号已定下的记忆目录里的 .md，别的直接丢，所以这里不用自己判）。
// 三种来源：
//   · 真人请求（没有进程内身份标记）→ 用户（noteUserWrite，via 'save'）；
//   · 进程内请求（bridge 操作 files.* 经 internalRequest）带 x-bridge-actor: <agent>:<会话 id> → 那一家那个会话（noteWrites，via 'op'）；
//     这个头只对进程内请求认——INTERNAL_IDENTITY 是 Symbol 属性，网络请求带不进来，外面带同名头的照样算真人；
//   · 进程内请求不带这个头（插件、外部 HTTP 调用的操作）→ 认不出是谁（noteUnknownWrite，via 'op'：by:null、sure:false、不盖章）。
// 同步、不抛、不改响应：回执出任何错都只记一行日志（memory 模块自己也兜住了）。
// 回执一律用换 cwd 之前的身份 ctx（scopeCtx 把它挂在 MEMORY_ID_CTX 上）：成员带 ws=<记忆目录> 保存时（记忆卡就这么存），
// 换过的 ctx 边界就是记忆目录自己，会被记忆内核判成「整个工作空间」而拒掉、记成认不出是谁
const MEMORY_ID_CTX = Symbol('memory.identityCtx');
const ACTOR_RE = /^([a-z][a-z0-9-]{1,15}):([A-Za-z0-9_-]{8,100})$/;
export function memoryReceipt(req, scopedCtx, paths) {
  try {
    const ctx = (scopedCtx && scopedCtx[MEMORY_ID_CTX]) || scopedCtx;
    const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string' && p);
    if (!list.length || !ctx || !ctx.dataDir) return;
    if (!req || !req[INTERNAL_IDENTITY]) { noteUserWrite(ctx, list); return; }
    const m = ACTOR_RE.exec(String(req.headers?.['x-bridge-actor'] || '').trim());
    if (m && m[1] !== 'user') noteWrites(ctx, { agent: m[1], sid: m[2], files: list, via: 'op' });
    else noteUnknownWrite(ctx, list, { via: 'op' });
  } catch (e) { console.warn('[collab] 记忆回执出错（不影响这次保存）：', e?.message || e); }
}

export const bad = (res, code, msg) => {
  res.writeHead(code, { 'Content-Type': 'text/plain' });
  res.end(msg);
};
export const okJson = (res, obj, code = 200) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const MAX_ENTRIES = 1500;   // 列目录一批的默认项数
const MAX_LIMIT = 30000;    // 一次最多要这么多（刷新时把已经往下加载过的几批一起要回来）
const MAX_UPLOAD = 2_000_000_000;

export function scopeCtx(ctx, rawWs, res) {
  if (!rawWs) return ctx;
  if (!ctx.shell) { bad(res, 403, 'workspace tools require Pro'); return null; }
  try { return { ...ctx, cwd: authorizeProjectPath(ctx, rawWs), [MEMORY_ID_CTX]: ctx[MEMORY_ID_CTX] || ctx }; }
  catch (error) {
    bad(res, error?.status || 403, error?.message || 'forbidden');
    return null;
  }
}

// target 相对 fromDir 的位置：'same' | 'inside' | 'outside'。
//
// 「拷/移进自身」的判定【必须】走 path.relative，不能用 `startsWith(src + sep)`：
// win32 的 path.relative 大小写不敏感，startsWith 不是。于是 src='Foo'、dst='foo/x'
// 在 Windows 上明明是同一棵树，startsWith 却判成两处、把守卫整个放行——cpSync 会把
// 目录往自己里面无限递归拷（实测 1 个文件 3 分钟长到 3049 个），而且 cpSync 是同步的，
// 整台单线程服务在它跑完之前完全停止响应。文件路由对 user / 快照访客都开放，
// 所以这是一条任何持链接的人都能打出来的「冻服务 + 撑爆磁盘」。
export function relPosition(fromDir, target) {
  const rel = path.relative(path.resolve(fromDir), path.resolve(target));
  if (rel === '') return 'same';
  if (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return 'inside';
  return 'outside';
}

// —— 隐藏项策略 ——
//
// 从前这里是「凡是点开头的一律看不见、也不许动」（underDotSeg）。代价是 D:\.Root\.gam
// 这种完全正常的目录在工作空间里根本不存在——而 Windows 资源管理器本来就照常显示它们
// （Windows 的「隐藏」是文件属性，不是名字里的点）。所以改成只挡两样【不属于用户的东西】：
//   · 分块上传的临时片 `.part-<id>`：传完即改名，露出来只会让人误删一条正在传的文件；
//   · 沙箱身份自己那份 `.bridge` 系统目录：会话/配置/上传/历史都在里头，不是他的内容。
// 另外公开分享身份（/s/、/w/ 链接，任何拿到链接的人）仍一律不给点开头的项：那是只读桶，
// 隐藏文件里可能有 .env 之类，宁可少给。
const PART_RE = /^\.part-[a-zA-Z0-9]{6,40}$/;
const SYS_DIR = '.bridge';

// 列表里要不要藏这一项。rel = 当前目录相对 cwd 的路径（''＝根）。
export function hiddenInList(ctx, name, rel) {
  if (PART_RE.test(name)) return true;
  if (ctx?.kind === 'share') return name.startsWith('.');
  if (ctx?.sandbox && !rel && name === SYS_DIR) return true;
  return false;
}

// 没有命令行的身份（普通档成员、快照访客）不许往任何一段叫 .git 的路径写（.git 目录本身与 worktree 用的 .git 指针文件）：
// 工作台审阅、worktree、PR 会由服务端在他的目录里跑 git，仓库配置（core.fsmonitor、钩子、过滤器、凭据助手……）能让 git
// 执行命令——服务端已用 member-boundary 的 gitInvocation 关掉能关的几项，过滤器这类没有总开关，最后一道防线是成员写不进 .git。
// agent 那一侧由 gitInternalsViolation 挡住，这里挡上传 / 新建 / 改名 / 解压这一侧。没有 ctx 的调用方按保守默认算。
export const gitGuarded = (ctx) => !ctx || (Boolean(ctx.sandbox) && !ctx.shell);

// 写操作要不要拒绝这个目标。没有 ctx 的调用方（agent 侧的 workspace 工具）走保守默认：
// 一律护住根下的 .bridge。
// .git 与 .bridge 的判定与 agent 写类工具同一套（member-boundary.mjs 的 guardedTarget，第 5 期复核三）：原来这里只按字面比，
// .bridge 区分大小写、不认 8.3 短名与尾随的点——同一个会话换成 files.write 保存 .BRIDGE/routines.json、BRIDGE~1/collab-memory/…、
// 没有命令行的成员删 / 移进 repo/GIT~1 都绕过去了。现在大小写、短名、数据流写法、尾部的点与空格都还原了再比，
// 得不出真实落点（悬空的链接）也算碰。对谁生效不变：.git 只管 gitGuarded 的身份，.bridge 只管沙箱身份；两样都不管的
// （管理员、有命令行的主机目录）只剩分块上传的残片这一条，不碰文件系统
export function protectedTarget(root, target, ctx = null) {
  const segs = path.relative(path.resolve(root), path.resolve(target)).split(/[\\/]+/).filter(Boolean);
  if (segs.some((seg) => PART_RE.test(seg))) return true;
  const sys = ctx ? Boolean(ctx.sandbox) : true;
  if (guardedTarget(root, target, { git: gitGuarded(ctx), sys })) return true;
  // 作用域被 ws 换到系统数据目录里面时（有命令行的成员带 ws=<根>/.bridge），「根下第一段是 .bridge」对不上：再按这个身份的
  // 数据目录、用写类工具那一条判定核一次（顶层的系统文件、共用记忆的台账、对话记录；.bridge 下的 Claude 记忆等照常能存）
  if (sys && ctx && ctx.dataDir && systemWriteViolation('Write', { file_path: path.resolve(target) }, ctx.dataDir, root)) return true;
  return false;
}

export function uniquePath(file) {
  if (!existsSync(file)) return file;
  const dir = path.dirname(file);
  const ext = path.extname(file);
  const base = path.basename(file, ext);
  for (let index = 1; index < 1000; index += 1) {
    const candidate = path.join(dir, `${base} (${index})${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base} (dup)${ext}`);
}

// 递归遍历（搜索/索引）跳过的重目录——这是【性能】取舍不是可见性取舍：.git 里动辄上万个
// 小文件，会把访问预算一口吃光。直接列目录时它照常显示、照常进得去。
export const SEARCH_SKIP = new Set(['node_modules', '.git', '$RECYCLE.BIN', 'System Volume Information']);
export async function searchWorkspace(root, query, { maxResults = 50, maxVisited = 6000, maxDepth = 8 } = {}) {
  const normalized = String(query || '').trim().toLowerCase();
  if (!normalized) return { matches: [], visited: 0, truncated: false };
  const base = path.resolve(root);
  const matches = [];
  let visited = 0;
  let truncated = false;
  const walk = async (dir, depth) => {
    if (truncated || matches.length >= maxResults || depth > maxDepth) return;
    let entries;
    try { entries = await readdirAsync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (visited >= maxVisited) { truncated = true; return; }
      visited += 1;
      if (SEARCH_SKIP.has(entry.name) || PART_RE.test(entry.name)) continue;
      let isDir = false;
      try { isDir = entry.isDirectory(); } catch { continue; }
      if (entry.name.toLowerCase().includes(normalized)) {
        matches.push({
          name: entry.name,
          path: path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/'),
          isDir,
        });
        if (matches.length >= maxResults) { truncated = true; return; }
      }
      if (isDir) await walk(path.join(dir, entry.name), depth + 1);
    }
  };
  await walk(base, 0);
  return { matches, visited, truncated };
}

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'js', 'mjs', 'cjs',
  'ts', 'jsx', 'tsx', 'css', 'scss', 'html', 'htm', 'xml', 'svg', 'yml',
  'yaml', 'py', 'rb', 'go', 'rs', 'sh', 'bat', 'ps1', 'ini', 'toml', 'conf',
  'env', 'sql', 'vue', 'c', 'h', 'cpp', 'cc', 'hpp', 'java', 'kt', 'swift',
  'php', 'lua', 'r', 'tex', 'rst', 'gitignore', '',
]);

export function readWorkspaceFile(root, rel, { maxBytes = 64 * 1024 } = {}) {
  const file = safeJoin(root, rel);
  if (!file) return { error: '路径超出工作空间范围' };
  let stat;
  try { stat = statSync(file); } catch { return { error: '文件不存在' }; }
  if (stat.isDirectory()) return { error: '该路径是文件夹，不是文件' };
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!TEXT_EXT.has(ext)) return { error: '不是文本或代码文件，无法读取。图片、视频、压缩包等请在工作空间中打开。' };
  if (stat.size > maxBytes) return { error: `文件过大（${Math.round(stat.size / 1024)} KB，上限 ${Math.round(maxBytes / 1024)} KB），请在工作空间中打开` };
  try {
    return {
      content: readFileSync(file, 'utf8'),
      size: stat.size,
      path: path.relative(path.resolve(root), file).split(path.sep).join('/'),
    };
  } catch {
    return { error: '读取失败' };
  }
}

export function writeWorkspaceFile(root, rel, content, { maxBytes = 1_000_000 } = {}) {
  const raw = String(rel || '').replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!raw) return { error: '缺少文件名' };
  const segments = raw.split('/').filter((segment) => segment && segment !== '.' && segment !== '..');
  let name = sanitizeName(segments.pop() || '');
  if (!name) return { error: '文件名无效' };
  if (!/\.[a-z0-9]{1,8}$/i.test(name)) name += '.md';
  const dir = safeJoin(root, segments.join('/'));
  if (!dir) return { error: '路径超出工作空间范围' };
  let target = path.join(dir, name);
  if (!safeJoin(root, path.relative(path.resolve(root), target))) return { error: '路径超出工作空间范围' };
  if (protectedTarget(root, target)) return { error: '无法写入 Bridge 系统目录' };
  const text = String(content ?? '');
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return { error: `内容过大（上限 ${Math.round(maxBytes / 1024)} KB）` };
  try {
    mkdirSync(dir, { recursive: true });
    target = uniquePath(target);
    writeFileSync(target, text, 'utf8');
    return {
      ok: true,
      path: path.relative(path.resolve(root), target).split(path.sep).join('/'),
      name: path.basename(target),
    };
  } catch (error) {
    return { error: '写入失败：' + (error?.message ?? error) };
  }
}

export function moveWorkspaceFile(root, srcRel, destRel) {
  const hasDotDot = (value) => String(value || '').split(/[\\/]+/).some((segment) => segment === '..');
  if (hasDotDot(srcRel) || hasDotDot(destRel)) return { error: '路径不能包含 ..，仅可在工作空间内移动' };
  const src = safeJoin(root, srcRel);
  const dst = safeJoin(root, destRel);
  if (!src || !dst || src === path.resolve(root) || dst === path.resolve(root)
    || protectedTarget(root, src) || protectedTarget(root, dst)) return { error: '路径超出工作空间范围或涉及 Bridge 系统目录' };
  if (!existsSync(src)) return { error: '源路径不存在' };
  const srcResolved = path.resolve(src);
  const dstResolved = path.resolve(dst);
  const where = relPosition(srcResolved, dstResolved);
  if (where === 'same') return { error: '目标与源相同' };
  if (where === 'inside') return { error: '无法移动到自身内部' };
  if (existsSync(dst)) return { error: '目标已存在，请更换名称或先将其删除' };
  try { mkdirSync(path.dirname(dst), { recursive: true }); } catch {}
  try {
    renameSync(src, dst);
  } catch (error) {
    if (error?.code !== 'EXDEV') return { error: '移动失败：' + (error?.message ?? error) };
    try {
      cpSync(src, dst, { recursive: true });
      rmSync(src, { recursive: true, force: true });
    } catch (fallbackError) {
      return { error: '移动失败：' + (fallbackError?.message ?? fallbackError) };
    }
  }
  return {
    ok: true,
    from: path.relative(path.resolve(root), srcResolved).split(path.sep).join('/'),
    to: path.relative(path.resolve(root), dstResolved).split(path.sep).join('/'),
  };
}

// 列目录全程异步：admin 的手机工作空间能进整机任意目录（System32 几千项、Google Drive 这类
// 虚拟盘第一次列目录要现拉元数据），同步 readdir/stat 会把单线程的服务整个钉住——所有对话的
// SSE 一起停摆。stat 走 libuv 线程池并行；stat 不动的项（pagefile.sys 之类被系统锁着的）照旧略过。
const DENIED = new Set(['EPERM', 'EACCES']);
// 自然排序（「图2」在「图10」前、不分大小写），与前端 files-business.js 的 makeFileComparator 同一规则
const LIST_COLLATOR = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
export async function handleList(req, res, url, identify) {
  let ctx = requireReadCtx(identify, req, res);
  if (!ctx) return;
  ctx = scopeCtx(ctx, url.searchParams.get('ws'), res);
  if (!ctx) return;
  const rel = url.searchParams.get('path') || '';
  const dir = safeJoin(ctx.cwd, rel);
  if (!dir) return bad(res, 403, 'forbidden');
  try {
    let stat;
    try { stat = await statAsync(dir); } catch (error) {
      if (!rel) return okJson(res, { path: '', items: [], truncated: false });
      if (DENIED.has(error?.code)) return okJson(res, { error: '无权限打开此文件夹' }, 403);
      return bad(res, 404, 'not found');
    }
    if (!stat.isDirectory()) return bad(res, 400, 'not a directory');
    let entries;
    try { entries = await readdirAsync(dir, { withFileTypes: true }); } catch (error) {
      // 整机浏览时这很常见（系统保护目录、别的账户的主目录）：给一句人话，前端空态直接显示它
      if (DENIED.has(error?.code)) return okJson(res, { error: '无权限打开此文件夹' }, 403);
      return bad(res, 500, 'read error');
    }
    const here = path.relative(path.resolve(ctx.cwd), dir).split(path.sep).join('/');
    // q＝按名字筛（不分大小写的子串，与前端搜索同一规则），先筛后截：上千项的目录（Temp、
    // System32、下载）只回前 1500 项，排在后面的只能靠这条找到。total＝截之前一共多少项。
    const needle = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const visible = entries.filter((entry) => !hiddenInList(ctx, entry.name, here)
      && (!needle || entry.name.toLowerCase().includes(needle)));
    // 分页：offset＝从第几项起，limit＝这一批要几项（默认 1500；前端滚到底接着要下一批，刷新时按已加载的量一次要回来）
    const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset'), 10) || 0);
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(url.searchParams.get('limit'), 10) || MAX_ENTRIES));
    const paged = offset > 0 || visible.length > limit;
    // 要分页时先按「文件夹在前、名字自然序」排好全量再切：每一批切的是同一条序列，第 1501 章接在第 1500 章后面；
    // 文件夹在前也保证一万个文件里夹着的几十个子文件夹不会被截掉，那样连往下走的路都没了
    if (paged) visible.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || LIST_COLLATOR.compare(a.name, b.name));
    const picked = paged ? visible.slice(offset, offset + limit) : visible;
    const truncated = offset + picked.length < visible.length;   // 后面还有没给的
    const stats = await Promise.all(picked.map((entry) => statAsync(path.join(dir, entry.name)).catch(() => null)));
    const items = [];
    picked.forEach((entry, index) => {
      const child = stats[index];
      if (child) items.push({ name: entry.name, isDir: child.isDirectory(), size: child.size, mtime: child.mtimeMs });
    });
    items.sort((a, b) => Number(b.isDir) - Number(a.isDir) || LIST_COLLATOR.compare(a.name, b.name));
    okJson(res, { path: here, items, truncated, total: visible.length, offset });
  } catch {
    if (!res.headersSent) bad(res, 500, 'read error');
  }
}

const validUploadId = (value) => /^[a-zA-Z0-9]{6,40}$/.test(value);

export function handleUpload(req, res, url, identify) {
  // 提前回绝（401/403/404/400…）时把没读的请求体排掉：否则连接被重置，客户端只看到「网络错误」
  // 而拿不到状态码——上传引擎会把一个注定失败的请求当断网反复重试。
  res.once('finish', () => { if (!req.complete && !req.destroyed) req.resume(); });
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  ctx = scopeCtx(ctx, url.searchParams.get('ws'), res);
  if (!ctx) return;
  const dir = safeJoin(ctx.cwd, url.searchParams.get('path') || '');
  if (!dir || protectedTarget(ctx.cwd, dir, ctx)) return bad(res, 403, 'forbidden');
  // 转正时的文件名也要过一遍（比如传一个叫 .git 的指针文件）
  const upName = url.searchParams.get('name');
  if (upName != null) {
    let n = 'file'; try { n = sanitizeName(decodeURIComponent(upName)); } catch {}
    if (protectedTarget(ctx.cwd, path.join(dir, n), ctx)) return bad(res, 403, 'forbidden');
  }
  if (url.searchParams.get('mk') === '1') { try { mkdirSync(dir, { recursive: true }); } catch {} }
  try { if (!statSync(dir).isDirectory()) return bad(res, 404, 'no such folder'); } catch { return bad(res, 404, 'no such folder'); }
  const id = url.searchParams.get('id') || '';
  const last = url.searchParams.get('last') === '1';
  if (!validUploadId(id)) return bad(res, 400, 'bad id');
  const part = path.join(dir, '.part-' + id);
  // 探针：只过一遍鉴权/目录/参数校验、不碰文件。客户端在「连接被重置」后用它分辨是真断网，
  // 还是服务端早就回了 4xx（大请求体没发完连接就被中间层掐了，状态码没送到）。
  if (url.searchParams.get('probe') === '1') { req.resume(); return okJson(res, { ok: true }); }
  if (url.searchParams.get('abort') === '1') {   // 用户取消：顺手删掉半截文件（不等 6 小时后的清扫）
    req.resume();
    try { rmSync(part, { force: true }); } catch {}
    return okJson(res, { ok: true });
  }
  if (url.searchParams.get('commit') === '1') { req.resume(); return commitPart(res, url, dir, part, (dest) => memoryReceipt(req, ctx, dest)); }
  if (url.searchParams.has('off')) return writePartAt(req, res, url, dir, part, (dest) => memoryReceipt(req, ctx, dest));
  // 旧协议（按到达顺序追加、last=1 收尾）：老版本客户端与笔记插图还在用，原样保留。
  let existing = 0;
  try { existing = statSync(part).size; } catch {}
  if (!existing) sweepStaleParts(dir);
  if (existing > MAX_UPLOAD) {
    try { rmSync(part, { force: true }); } catch {}
    return bad(res, 413, 'too large');
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared >= 0 && existing + declared > MAX_UPLOAD) {
    try { rmSync(part, { force: true }); } catch {}
    bad(res, 413, 'too large');
    req.resume();
    return;
  }
  const writer = createWriteStream(part, { flags: 'a' });
  let received = 0;
  let overflow = false;
  const cleanupPart = () => { try { rmSync(part, { force: true }); } catch {} };
  const rejectTooLarge = () => {
    if (overflow) return;
    overflow = true;
    req.unpipe(writer);
    writer.once('close', cleanupPart);
    try { writer.destroy(); } catch {}
    cleanupPart();
    if (!res.writableEnded) bad(res, 413, 'too large');
    req.resume();
  };
  req.on('data', (chunk) => {
    received += chunk.length;
    if (existing + received > MAX_UPLOAD) rejectTooLarge();
  });
  req.on('error', () => { try { writer.destroy(); } catch {} });
  writer.on('error', () => {
    if (overflow) cleanupPart();
    else if (!res.writableEnded) bad(res, 500, 'write error');
  });
  writer.on('finish', () => {
    if (overflow) { cleanupPart(); return; }
    if (!last) return okJson(res, { ok: true });
    const name = sanitizeName(decodeURIComponent(url.searchParams.get('name') || 'file'));
    let dest;
    try {
      dest = uniquePath(path.join(dir, name));
      renameSync(part, dest);
    } catch {
      cleanupPart();
      return bad(res, 500, 'finalize error');
    }
    okJson(res, { ok: true, name: path.basename(dest) });
    memoryReceipt(req, ctx, dest);
  });
  req.pipe(writer);
}

// —— 按偏移写的分块上传（工作空间上传引擎：网页 lib/uploads.svelte.js、手机 App UploadService）——
//   POST ?id&off=<字节偏移>&len=<本块字节数>     把本块写到 .part-<id> 的 off 处；
//   POST ?id&commit=1&size=<总字节>&name=<文件名>  长度对得上才转正成正式文件；
//   块请求再带 fin=1&size&name：单块文件写完当场转正，省一次往返。
// 与旧协议的区别：块与块互不依赖到达顺序 → 可以几块并行发（隧道上单连接吞吐有限，并行明显更快）；
// 同一块重发只是把同样的字节写回同一位置 → 超时/断线后整块重试是幂等的，不会像追加那样写重。
// 客户端只在所有块都拿到 200 之后才 commit，所以 commit 时长度对上即内容完整。
const committedParts = new Map();   // part 绝对路径 → { name, at }：commit 的回执丢了、客户端重发时拿回同一个结果

function rememberCommit(part, name) {
  const now = Date.now();
  committedParts.set(part, { name, at: now });
  if (committedParts.size > 200) {
    for (const [k, v] of committedParts) if (now - v.at > 3600_000 || committedParts.size > 200) committedParts.delete(k);
  }
}

// onDone(dest)：这一次真的转正出一个文件时调（记忆回执用；重发拿回旧结果的不算）
function commitPart(res, url, dir, part, onDone = null) {
  const done = committedParts.get(part);
  if (done) return okJson(res, { ok: true, name: done.name });
  let size;
  try { size = statSync(part).size; } catch { return okJson(res, { error: 'upload expired', have: 0 }, 409); }
  const want = Number(url.searchParams.get('size'));
  if (url.searchParams.has('size') && Number.isSafeInteger(want) && size !== want) return okJson(res, { error: 'incomplete', have: size }, 409);
  const name = sanitizeName(decodeURIComponent(url.searchParams.get('name') || 'file'));
  let dest;
  try {
    dest = uniquePath(path.join(dir, name));
    renameSync(part, dest);
  } catch {
    // 半截文件不删：多半是还有在途的旧块请求占着句柄，客户端稍后重发 commit 即可
    return bad(res, 503, 'finalize busy');
  }
  rememberCommit(part, path.basename(dest));
  okJson(res, { ok: true, name: path.basename(dest) });
  if (onDone) onDone(dest);
}

function writePartAt(req, res, url, dir, part, onDone = null) {
  const off = Number(url.searchParams.get('off'));
  const len = Number(url.searchParams.get('len'));
  if (!Number.isSafeInteger(off) || off < 0 || !Number.isSafeInteger(len) || len < 0) { req.resume(); return bad(res, 400, 'bad range'); }
  if (off + len > MAX_UPLOAD) { req.resume(); return bad(res, 413, 'too large'); }
  const done = committedParts.get(part);
  if (done) { req.resume(); return okJson(res, { ok: true, name: done.name }); }   // 已转正（单块 fin 的回执丢了又重发）
  let existed = true;
  try { statSync(part); } catch { existed = false; }
  if (!existed) sweepStaleParts(dir);
  // 'a' 打开＝不存在就建、存在不截断（几块并行到达时谁先建都不会抹掉别人写的）；随后按位置写。
  try { closeSync(openSync(part, 'a')); } catch { req.resume(); return bad(res, 500, 'write error'); }
  const writer = createWriteStream(part, { flags: 'r+', start: off });
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > len) req.destroy();   // 多于声明的长度：不收（pipeline 收尾时回 400）
  });
  // pipeline：请求中途断开时两端都会被销毁、句柄不泄漏（裸 pipe 遇到 aborted 不会结束写流）
  pipeline(req, writer, (err) => {
    if (res.writableEnded || res.destroyed) return;
    if (err || received !== len) return bad(res, 400, 'short body');
    if (url.searchParams.get('fin') === '1') return commitPart(res, url, dir, part, onDone);
    okJson(res, { ok: true });
  });
}

export async function handleMkdir(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  ctx = scopeCtx(ctx, body.ws, res);
  if (!ctx) return;
  const parent = safeJoin(ctx.cwd, String(body.path || ''));
  const name = sanitizeName(body.name);
  if (!parent || !name || name === 'file') return bad(res, 400, 'bad name');
  const dir = path.join(parent, name);
  if (!withinRoot(ctx.cwd, dir) || dir === path.resolve(ctx.cwd) || protectedTarget(ctx.cwd, dir, ctx)) return bad(res, 403, 'forbidden');
  if (existsSync(dir)) return bad(res, 409, 'exists');
  try { mkdirSync(dir, { recursive: true }); } catch { return bad(res, 500, 'mkdir error'); }
  okJson(res, { ok: true, name });
}

// 新建文件（工作空间里「新建 Markdown」）：只建不覆盖——同名已存在回 409，由前端换名或提示。
// 只收文本类扩展名（与保存接口同一张表），内容可选（缺省空文件）。
export async function handleNewFile(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  ctx = scopeCtx(ctx, body.ws, res);
  if (!ctx) return;
  const parent = safeJoin(ctx.cwd, String(body.path || ''));
  const name = sanitizeName(body.name);
  if (!parent || !name || name === 'file') return bad(res, 400, 'bad name');
  if (!TEXT_EXT.has(path.extname(name).slice(1).toLowerCase())) return bad(res, 415, 'not a text file');
  const file = path.join(parent, name);
  if (!withinRoot(ctx.cwd, file) || protectedTarget(ctx.cwd, file, ctx)) return bad(res, 403, 'forbidden');
  try { if (!statSync(parent).isDirectory()) return bad(res, 400, 'not a folder'); }
  catch { return bad(res, 404, 'not found'); }
  const content = String(body.content ?? '');
  if (Buffer.byteLength(content, 'utf8') > 5_000_000) return bad(res, 413, 'too large');
  // flag 'wx'：存在即失败——existsSync 与写之间的空隙里别处建了同名文件也不会被盖掉
  try { writeFileSync(file, content, { encoding: 'utf8', flag: 'wx' }); }
  catch (error) { return error?.code === 'EEXIST' ? bad(res, 409, 'exists') : bad(res, 500, 'write error'); }
  okJson(res, { ok: true, name });
  memoryReceipt(req, ctx, file);
}

// 删除有两种语义：
//   · 缺省＝永久删除（rmSync）。身份工作空间里一直如此（vault 有 git 台账兜底）。
//   · trash:true＝送进 Windows 回收站，可在电脑上还原（见 runtime/recycle.mjs）。手机工作空间在
//     「电脑位置」（整机任意目录）里删东西走这条，与桌面版的 shell.trashItem 同一语义。只给 admin：
//     回收站是宿主账户（主机管理员）自己的，不该收别的账号的文件；电脑位置也只有 admin 拿得到。
//     可带 paths:[…] 一次删多项——每次回收都要起一个 PowerShell，多选删除必须合成一次。
//     回应恒为 JSON：{ ok, results:[{ path, ok, error? }] }，全部失败时状态码 500 并带 error。
export async function handleDelete(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  ctx = scopeCtx(ctx, body.ws, res);
  if (!ctx) return;
  if (body.trash) return trashTargets(ctx, body, res, req);
  const target = safeJoin(ctx.cwd, String(body.path || ''));
  if (!target || target === path.resolve(ctx.cwd) || protectedTarget(ctx.cwd, target, ctx)) return bad(res, 403, 'forbidden');
  if (!existsSync(target)) return bad(res, 404, 'not found');
  try { rmSync(target, { recursive: true, force: true }); } catch { return bad(res, 500, 'delete error'); }
  okJson(res, { ok: true });
  memoryReceipt(req, ctx, target);
}

async function trashTargets(ctx, body, res, req = null) {
  if (ctx.kind !== 'admin') return okJson(res, { error: '仅管理员可将文件移到电脑的回收站' }, 403);
  const rels = (Array.isArray(body.paths) ? body.paths : [body.path]).map((rel) => String(rel || ''));
  if (!rels.length || rels.length > 500) return okJson(res, { error: '待删除的项目数量无效' }, 400);
  const targets = [];
  for (const rel of rels) {
    const target = safeJoin(ctx.cwd, rel);
    // 位置根自己不许删（盘根送回收站没有意义，还会被当成「把整个盘清空」）
    if (!rel || !target || target === path.resolve(ctx.cwd) || protectedTarget(ctx.cwd, target, ctx)) {
      return okJson(res, { error: '无法删除此项' }, 403);
    }
    targets.push(target);
  }
  const results = rels.map((rel, index) => (existsSync(targets[index]) ? null : { path: rel, ok: false, error: '不存在' }));
  const live = results.flatMap((result, index) => (result ? [] : [index]));
  if (live.length) {
    let out;
    try { out = await recyclePaths(live.map((index) => targets[index])); }
    catch (error) { return okJson(res, { error: error?.message || '回收站调用失败' }, 500); }
    live.forEach((index, k) => {
      results[index] = out[k].ok ? { path: rels[index], ok: true } : { path: rels[index], ok: false, error: out[k].error };
    });
  }
  const failed = results.filter((result) => !result.ok);
  if (failed.length === results.length) return okJson(res, { ok: false, error: failed[0].error, results }, 500);
  okJson(res, { ok: failed.length === 0, results });
  if (req) memoryReceipt(req, ctx, targets.filter((t, i) => results[i] && results[i].ok));
}

export async function handleRename(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  ctx = scopeCtx(ctx, body.ws, res);
  if (!ctx) return;
  const src = safeJoin(ctx.cwd, String(body.path || ''));
  const name = sanitizeName(body.name);
  if (!src || src === path.resolve(ctx.cwd) || protectedTarget(ctx.cwd, src, ctx) || !name || name === 'file') return bad(res, 403, 'forbidden');
  if (!existsSync(src)) return bad(res, 404, 'not found');
  const dst = path.join(path.dirname(src), name);
  if (!withinRoot(ctx.cwd, dst) || dst === path.resolve(ctx.cwd) || protectedTarget(ctx.cwd, dst, ctx)) return bad(res, 403, 'forbidden');
  if (existsSync(dst)) return bad(res, 409, 'exists');
  try { renameSync(src, dst); } catch { return bad(res, 500, 'rename error'); }
  okJson(res, { ok: true, name });
  memoryReceipt(req, ctx, [src, dst]);
}

// srcCtx：源所在的作用域（缺省＝与目标同一个）。跨作用域搬运（工作台里某个项目目录 → vault 根页，
// 或反过来）时两边各自是经 scopeCtx 授权过的根，源按 srcCtx 解析、目标按 ctx 解析。
export function resolveTransfer(ctx, srcRel, destRel, srcCtx = ctx, opts = {}) {
  const src = safeJoin(srcCtx.cwd, srcRel);
  const destDir = safeJoin(ctx.cwd, destRel);
  if (!src || !destDir || src === path.resolve(srcCtx.cwd)
    || protectedTarget(srcCtx.cwd, src, srcCtx) || protectedTarget(ctx.cwd, destDir, ctx)) return { err: 'forbidden', code: 403 };
  if (!existsSync(src)) return { err: 'not found', code: 404 };
  try { if (!statSync(destDir).isDirectory()) return { err: 'dest not a folder', code: 400 }; }
  catch { return { err: 'dest not found', code: 404 }; }
  const srcResolved = path.resolve(src);
  const destResolved = path.resolve(destDir);
  // 两道：① 字面路径（大小写不敏感，见 relPosition）；② 真实路径——目标目录若是
  // 指回 src 内部的 junction/符号链接，字面判定看不出来，同样会拷进自身。此处
  // src 与 destDir 都已确认存在，realpath 一定解得开。
  if (relPosition(srcResolved, destResolved) !== 'outside'
    || isPathInside(destResolved, srcResolved)) {
    return { err: '无法移动或复制到自身或其子文件夹', code: 400 };
  }
  if (!opts.allowSameDir && path.dirname(srcResolved) === destResolved) return { err: '已在该目录', code: 400 };
  // 最终落点也过一遍（原来只判目标文件夹）：名字是源的名字，源那一侧已经判过，这里兜住「源在别处不受保护、落到这里成了
  // 受保护的位置」——比如沙箱身份把子目录里一个叫 .bridge 的文件夹搬到根上
  const dst = uniquePath(path.join(destDir, path.basename(src)));
  if (protectedTarget(ctx.cwd, dst, ctx)) return { err: 'forbidden', code: 403 };
  return { src, dst };
}

// body.fromWs（可选）＝源作用域：给了就按它解析 path（跨作用域拖放），没给＝与 ws 同根。
// 两个根各自过 scopeCtx（无 shell 身份一律 403、非 admin 必须在自己空间内），跨根不放宽任何一边。
function scopePair(base, body, res) {
  const dst = scopeCtx(base, body.ws, res);
  if (!dst) return null;
  const src = body.fromWs != null && String(body.fromWs) !== String(body.ws || '') ? scopeCtx(base, String(body.fromWs), res) : dst;
  if (!src) return null;
  return { dst, src };
}

export async function handleMove(req, res, identify) {
  const base = requireCtx(identify, req, res);
  if (!base) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  const pair = scopePair(base, body, res);
  if (!pair) return;
  const transfer = resolveTransfer(pair.dst, String(body.path || ''), String(body.dest || ''), pair.src);
  if (transfer.err) return bad(res, transfer.code, transfer.err);
  try {
    renameSync(transfer.src, transfer.dst);
  } catch (error) {
    if (error?.code !== 'EXDEV') return bad(res, 500, 'move error');
    // 跨卷回落成拷贝+删除。整目录搬运必须走异步 fs/promises：cpSync 会把单线程的
    // 服务钉死到拷完为止（所有 SSE / 其他用户一起停摆）。
    try {
      await cpAsync(transfer.src, transfer.dst, { recursive: true });
      await rmAsync(transfer.src, { recursive: true, force: true });
    } catch {
      return bad(res, 500, 'move error');
    }
  }
  okJson(res, { ok: true, name: path.basename(transfer.dst) });
  memoryReceipt(req, base, [transfer.src, transfer.dst]);
}

export async function handleCopy(req, res, identify) {
  const base = requireCtx(identify, req, res);
  if (!base) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  const pair = scopePair(base, body, res);
  if (!pair) return;
  // 复制允许落在同目录：uniquePath 自动编号生成副本（移动仍拒绝同目录）
  const transfer = resolveTransfer(pair.dst, String(body.path || ''), String(body.dest || ''), pair.src, { allowSameDir: true });
  if (transfer.err) return bad(res, transfer.code, transfer.err);
  // 异步拷贝：整目录可能很大，cpSync 会阻塞整个事件循环（见 relPosition 注释）。
  try { await cpAsync(transfer.src, transfer.dst, { recursive: true }); } catch { return bad(res, 500, 'copy error'); }
  okJson(res, { ok: true, name: path.basename(transfer.dst) });
  memoryReceipt(req, base, transfer.dst);
}

export async function handleSaveFile(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  ctx = scopeCtx(ctx, body.ws, res);
  if (!ctx) return;
  const target = safeJoin(ctx.cwd, String(body.path || ''));
  if (!target || target === path.resolve(ctx.cwd) || protectedTarget(ctx.cwd, target, ctx)) return bad(res, 403, 'forbidden');
  const ext = path.extname(target).slice(1).toLowerCase();
  if (!ext || !TEXT_EXT.has(ext)) return bad(res, 415, 'not an editable text file');
  const content = String(body.content ?? '');
  if (Buffer.byteLength(content, 'utf8') > 5_000_000) return bad(res, 413, 'too large');
  try { if (!statSync(target).isFile()) return bad(res, 400, 'not a file'); }
  catch { return bad(res, 404, 'not found'); }
  // 写前校验（防覆盖别处的修改）：客户端带上这次保存基于的那份磁盘原文的指纹 baseHash。编辑器里有没存的
  // 字时，Claude 的 Edit / 其他端可能已经改过盘，不校验的话下一次自动保存会把那些修改整篇盖掉。
  // 对不上 → 409 附上当前内容，由客户端三方合并；没带 baseHash 的老客户端照旧直接写。
  if (typeof body.baseHash === 'string' && body.baseHash) {
    let cur;
    try { cur = readFileSync(target, 'utf8').replace(/^﻿/, ''); } catch { return bad(res, 500, 'read error'); }
    if (textHash(cur) !== body.baseHash) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'conflict', current: cur }));
    }
  }
  try { writeFileSync(target, content, 'utf8'); } catch { return bad(res, 500, 'write error'); }
  okJson(res, { ok: true });
  memoryReceipt(req, ctx, target);
}

// 文本指纹（cyrb53 + 长度），与前端 web/src/lib/textmerge.js 的 textHash 同一算法、同一输入口径
// （JS 字符串按 UTF-16 码元，已去掉 BOM）——只用来判断「磁盘是不是还是那份」，不做安全用途。
export function textHash(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ':' + s.length;
}

export async function handleToUpload(req, res, identify) {
  let ctx = requireCtx(identify, req, res);
  if (!ctx) return;
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return bad(res, 400, 'bad json'); }
  ctx = scopeCtx(ctx, body.ws, res);
  if (!ctx) return;
  const src = safeJoin(ctx.cwd, String(body.path || ''));
  if (!src) return bad(res, 403, 'forbidden');
  let stat;
  try { stat = statSync(src); } catch { return bad(res, 404, 'not found'); }
  const name = sanitizeName(path.basename(src));
  if (stat.isDirectory()) return okJson(res, { path: src, name, isDir: true });
  if (body.copy === false) return okJson(res, { path: src, name });
  // 与直接上传同一上限（routes/upload.mjs MAX_UPLOAD；原先这里是 60MB，比直接上传还严）。拷贝是异步流式的，大文件不占内存。
  if (stat.size > 2_000_000_000) return bad(res, 413, '文件过大（附件上限 2 GB）');
  try { mkdirSync(ctx.uploads, { recursive: true }); } catch {}
  const dest = path.join(ctx.uploads, `${Date.now()}-${name}`);
  try { await cpAsync(src, dest); } catch { return bad(res, 500, 'copy error'); }
  okJson(res, { path: dest, name });
}
