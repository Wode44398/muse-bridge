// 「快照存为工作空间」之后把桶【挪出快照地盘】，落到固定位置（claude-quick.mjs 的 savedQuickRoot）。
//
// 为什么要挪（10-21 维护者定）：快照桶根 ~/.bridge-quickchat 是回收的地盘，只靠项目表里登记过
// 来躲过回收；可删除它的不止生产的 pruneQuick——共用根的测试夹具、按「测完删桶」习惯手动
// rm -rf 的 agent，都只看这棵目录。存好的工作空间挪出去，就再也不在任何清理逻辑的视野里。
//
// 挪目录 = 换 cwd，而 Claude 的 transcript 按 cwd 归档（<config>/projects/<cwd 非字母数字换 -> /），
// 所以要连带搬三样，任何一步失败都整体回滚、原地不动（原地仍受项目表 + .owner 隔离保护）：
//   1. transcript 目录改名：桶本身那个 slug，加上「以桶内子目录为 cwd」的那些（slug 以它为前缀）；
//      自动记忆（非 git 目录按 cwd slug 落 memory/）跟着这些目录一起走；
//   2. 工作目录本身 rename；
//   3. transcript 里的旧绝对路径改写成新路径（复用账号迁移的改写器）：产物链接、cwd 字段都对得上。
// 有会话正在跑就不挪（返回 null，下次再试）；停放着的常驻 CLI 先关掉（它开着 transcript 与 cwd）。
import path from 'node:path';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { inQuickRoots, savedQuickRoot } from './claude-quick.mjs';
import { projectsBase } from './runtime/paths.mjs';
import { sessionStartCwd } from './runtime/session-cwd.mjs';
import { encodeCwd, makeRewriter, rewriteJsonlText } from './users-migrate.mjs';

function inGitRepo(dir) {
  let d = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(d, '.git'))) return true;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

function listDir(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function* jsonlFiles(dir) {
  for (const e of listDir(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* jsonlFiles(p);
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield p;
  }
}

// slug 以 from 的为前缀的 transcript 目录，是不是真在 from 里面：report 与同级的 report-plan 光看 slug 分不出来，
// 按记录里的起始 cwd 认。from 名字是桶的 UUID 时不用认——它不会是别的目录名的前缀。
function under(dir, from) {
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path.basename(from))) return true;
  const cwds = listDir(dir).filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => sessionStartCwd(path.join(dir, e.name))).filter(Boolean);
  return cwds.some((c) => { const r = path.relative(from, c); return !r.startsWith('..') && !path.isAbsolute(r); });
}

// 目录 rename；跨盘（EXDEV）退回复制 + 删除。
function moveDir(from, to) {
  try { renameSync(from, to); }
  catch (e) {
    if (e?.code !== 'EXDEV') throw e;
    cpSync(from, to, { recursive: true, errorOnExist: true });
    rmSync(from, { recursive: true, force: true });
  }
}

// 把一只存好的桶挪到固定位置。成功返回新路径，不挪（不在快照地盘 / 正在跑 / 失败已回滚）返回 null。
//   busy    = 正在跑的会话 id；release(id) = 关掉该会话停放着的常驻 CLI；
//   name    = 新目录名（ASCII：中文在 slug 里全变成 -，不同名字会撞同一个 transcript 目录）。
export async function relocateSavedQuick(ctx, dir, { name, busy = new Set(), release = async () => {} } = {}) {
  const from = path.resolve(String(dir || ''));
  if (!inQuickRoots(ctx, from) || !existsSync(from)) return null;
  const root = savedQuickRoot(ctx);
  // 没认领共用根的实例，固定位置（i-<哈希>/saved）本身就在桶的地盘里：已经在那儿的不能再挪，不然每一轮都换个名字
  const rel = path.relative(root, from);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return null;
  if (inGitRepo(root)) return null;

  const base = projectsBase(ctx.configDir);
  const oldSlug = encodeCwd(from);
  const slugs = listDir(base).filter((e) => e.isDirectory() && (e.name === oldSlug || (e.name.startsWith(oldSlug + '-') && under(path.join(base, e.name), from)))).map((e) => e.name);
  const ids = slugs.flatMap((s) => listDir(path.join(base, s)).filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name.slice(0, -6)));
  if (ids.some((id) => busy.has(id))) return null;
  for (const id of ids) { try { await release(id); } catch {} }

  mkdirSync(root, { recursive: true });
  const stem = String(name || path.basename(from)).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60) || 'snapshot';
  let to = path.join(root, stem);
  for (let i = 2; existsSync(to); i++) to = path.join(root, `${stem}-${i}`);
  const newSlug = encodeCwd(to);

  // 先挪工作目录、后改 transcript 目录名（12-07）：工作目录里常有会话起的 vite / 守护脚本占着（Windows 上
  // EBUSY），挪不动就什么都没碰过。原先顺序相反：transcript 先改了名、工作目录 EBUSY、回滚又静默失败，
  // 项目 path 还在旧处而 transcript 落在新 slug 下——会话列表里整个项目的对话全部「不见了」。
  const pairs = slugs.map((s) => [path.join(base, s), path.join(base, newSlug + s.slice(oldSlug.length))]);
  const clash = pairs.find(([, b]) => existsSync(b));
  if (clash) { console.warn('[quick] 存好的工作空间没挪成（原地保留）: 目标会话目录已存在：' + clash[1]); return null; }
  try { moveDir(from, to); }
  catch (e) { console.warn('[quick] 存好的工作空间没挪成（原地保留）:', e?.message || e); return null; }
  const moved = [];
  try {
    for (const [a, b] of pairs) { renameSync(a, b); moved.push([a, b]); }
  } catch (e) {
    let ok = true;
    for (const [a, b] of moved.reverse()) {
      try { renameSync(b, a); } catch (re) { ok = false; console.error('[quick] 回滚 transcript 目录失败，需手动改回:', b, '->', a, re?.message || re); }
    }
    try { moveDir(to, from); } catch (re) { ok = false; console.error('[quick] 回滚工作目录失败，需手动改回:', to, '->', from, re?.message || re); }
    console.warn(`[quick] 存好的工作空间没挪成（${ok ? '已回滚' : '回滚不完整'}）:`, e?.message || e);
    return null;
  }

  // transcript 改写尽力而为：改不动的那份只是历史里的旧路径，不影响续聊（续聊按目录找 transcript）。
  const rw = makeRewriter(from, to);
  for (const [, b] of moved) {
    for (const f of jsonlFiles(b)) {
      try {
        const text = await readFile(f, 'utf8');
        // 再换 transcript 目录名本身（工具输出落盘文件的路径带着它）：slug 只含字母数字与 -、
        // 又带着桶的 UUID，整串替换不会误伤。
        const next = rewriteJsonlText(text, rw).split(oldSlug).join(newSlug);
        if (next !== text) await writeFile(f, next);
      } catch {}
    }
  }
  return to;
}
