// 哪些搬、搬到哪、哪些不搬为什么。每条规则的依据见 README「搬什么」。目标位置的写法见 layouts.mjs。
// 三种去向：搬（item）、不搬（drop，写明原因）、不认识的（放进 move-in/unplaced，不悄悄丢掉）。
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { rewriteProvider } from '../../../../modules/codex/server/pool/rollout-rewrite.mjs';
import { listing, readJson, there } from './locate.mjs';
import { encodeCwd, under } from './paths.mjs';

const sha1 = s => createHash('sha1').update(s).digest('hex');
const SECRETIVE = /credential|secret|token|oauth|auth\b|cookie|password|\.claude\.json|(^|\/)\.env|\.(pem|key|p12|pfx)$/i;
const CREDENTIAL = '登录凭据，不带', CACHE = '缓存，搬过去会重建', RUNTIME = '运行中的临时状态', ALIVE = '一启动就会自动执行，不带';

// ── 逐份改写 ── 每个函数收到原文，返回新文；没变就返回原来那一份，字节不动
const json = fix => (text, m) => {
  const had = JSON.parse(text.replace(/^\uFEFF/, '')), next = fix(had, m);
  return JSON.stringify(next) === JSON.stringify(JSON.parse(text.replace(/^\uFEFF/, ''))) ? text : JSON.stringify(next, null, /\n/.test(text.slice(0, 2000)) ? 2 : 0);
};
const mapped = json((v, m) => m.value(v));
// 逐行：没有旧位置字样的行、解析不了的行一个字节都不动
const line = (s, m) => { if (!s || !m.hot(s)) return s; try { const o = JSON.parse(s), n = JSON.stringify(m.value(o)); return n === JSON.stringify(o) ? s : n; } catch { return s; } };

const routines = json((v, m) => (Array.isArray(v) ? m.value(v).map(r => (r && typeof r === 'object' ? { ...r, enabled: false, nextRun: null } : r)) : []));
// 唤醒用的身份头里有登录凭据
const prs = json((v, m) => { const o = m.value(v); for (const s of Object.values(o.sessions || {})) if (s && typeof s === 'object') s.replay = null; return o; });
const noHeaders = json(v => ({ ...v, providers: (Array.isArray(v.providers) ? v.providers : []).map(({ headers, google, ...p }) => ({ ...p, ...(headers && Object.keys(headers).length ? { headers: {} } : {}) })) }));
// spec 在，排队的到了那边一启动就会提交、计费；charge 是这边扣次数的凭据，by 是这边的进程
const jobs = json(v => ({ ...v, jobs: (Array.isArray(v.jobs) ? v.jobs : []).map(({ resume, resumable, spec, charge, by, ...j }) => j) }));
const familyLinks = json((v, m) => ({ v: 1, links: m.value(v.links || {}), inbox: {}, streak: {}, drive: {}, outbox: [], receipts: {}, peers: {} }));
const runtimeConfig = to => json((v, m) => ({ ...m.value(v), workspace: m.path(v.workspace) || to.workspace }));

/** dimensio 的一条会话（检查点里的副本同形） */
export const dimSession = to => json((v, m) => {
  if (!v || !Array.isArray(v.messages) || !v.config) return v;
  const s = m.value(v), inside = p => typeof p === 'string' && to.inside(p);
  s.config = { ...s.config, workspace: inside(s.config.workspace) ? s.config.workspace : to.workspace, ...(s.config.sessionAllow ? { sessionAllow: [] } : {}), ...(s.config.readRoots ? { readRoots: s.config.readRoots.filter(inside) } : {}) };
  // 思考的签名绑着它前面的整段上下文，路径和系统提示一换就对不上，带着签名回放会被模型服务拒绝，重试也没用。
  // 没有签名的思考 dimensio 自己会略过，正文与工具调用不受影响
  s.messages = s.messages.map(x => (Array.isArray(x?.content) ? { ...x, content: x.content.map(b => { if (b?.t !== 'thinking') return b; const { signature, redacted, details, ...rest } = b, keep = details?.filter(d => !d?.signature && d?.type !== 'reasoning.encrypted'); return { ...rest, ...(keep?.length ? { details: keep } : {}) }; }) } : x));
  if (s.tools?.cwd && !inside(s.tools.cwd)) { s.tools = { ...s.tools }; delete s.tools.cwd; }
  // 系统提示里写死了平台与 Shell，恢复会话时原样沿用
  if (typeof s.system === 'string' && !to.win) s.system = s.system.replace(/^- Platform: win32$/m, '- Platform: linux').replace(/^- Shell for the Bash tool: (?!\/).*$/m, '- Shell for the Bash tool: /bin/bash').replace(/^(- Shell for the Bash tool \(read-only git \/ gh queries only\): )(?!\/).*$/m, '$1/bin/bash');
  return s;
});

/** Codex 的会话侧车：所属账号换成那边的 */
const codexSide = to => json((v, m) => { const o = m.value(v); if (o.accountId === 'hub') delete o.model; if (o.accountId) o.accountId = to.codexAccount; return o; });
/** Codex 的会话记录。推理内容按账号加密，换了账号带过去会被拒；提供方统一成内置的 openai */
const rollout = (s, m) => {
  if (s.includes('"reasoning"')) try { const o = JSON.parse(s); if (o?.type === 'response_item' && o.payload?.type === 'reasoning') return null; } catch {}
  return line(rewriteProvider(s, { provider: 'openai', dropCreator: true }).text, m);
};

// git 工作树两头各有一行绝对路径
const pointer = (text, m) => text.replace(/^(gitdir: )?(.+?)(\r?\n?)$/s, (all, a = '', p, b) => (m.path(p) ? a + m.path(p) + b : all));

// ── 规则 ──
const CLAUDE_KEEP = ['file-history', 'todos', 'plans'];
const B_JSON = /^(claude-(projects|projects-worktrees|quick|permission-modes|session-proposals|settings|chat-prefs|session-library|session-archive|session-family|session-detached|project-mode|msg-origins)|collab-(spaces|calls|groups|limits|agents|seen)|dispatch-policy(\.(dimensio|codex|agy))?|agy-projects|codex-projects)\.json$/;
const B_DROP = [
  [/^collab-inbox\.json$/, ALIVE], [/^agent-device-links\.json$/, '指向旧服务器上的设备'],
  [/^(usage-ledger\.(sqlite.*|json)|(usage|code)-stats-cache\.json|desktop-(lineage-cache|mirror)\.json|agy-spares\.json)$/, CACHE],
  [/^browser-profile$/, CREDENTIAL], [/^(home|tmp)$/, '命令行子进程的临时目录'], [/\.tmp$/, RUNTIME],
];
const D_DROP = [
  [/^sessions\/(running|traces|diagnostics)\//, RUNTIME], [/^sessions\/_mgmt\/queue\.json$/, ALIVE], [/^sessions\/wakeups\//, ALIVE], [/^sessions\/retire\.(request|status)\.json$/, RUNTIME],
  [/^sessions\/shadow\.git\/(indexes\/|info\/exclude$)/, CACHE], [/^knowledge\//, CACHE], [/^memory\/dream-state\.json$/, CACHE], [/^hook-trust\.json$/, '搬过去要重新确认'],
  [/^custom-providers\/connector-secrets\./, CREDENTIAL], [/^browser-profile\//, CREDENTIAL], [/^child-home\//, '命令行子进程的家目录，可能含登录凭据'], [/^(tmp|upload-staging)\//, RUNTIME], [/\.tmp$/, RUNTIME],
];
const memoryKey = (p, win) => {
  const full = p.replace(/[\\/]+$/, ''), base = full.split(/[\\/]/).pop().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'workspace';
  return base + '-' + sha1(win ? full.toLowerCase() : full).slice(0, 10);
};

const sameFile = (a, b) => { try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; } };
/** 一个会话目录里的对话原来在哪个文件夹：取编码后正好是目录名的那个 cwd（中途换过文件夹的会有好几个） */
function cwdOf(file, dir, win) {
  const same = win ? s => s.toLowerCase() : s => s, want = same(dir);
  // 开头贴了大图的，cwd 排在图后面。都对不上就算没有，由调用方去看下一份会话，不拿别的文件夹顶替
  for (const size of [1, 8, 64].map(n => n * 1024 * 1024)) {
    const text = head(file, size);
    for (const [, raw] of text.matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) { let p = ''; try { p = JSON.parse(raw); } catch {} if (p && same(encodeCwd(p)) === want) return p; }
    if (Buffer.byteLength(text) < size) break;
  }
  return '';
}
function head(file, size = 1024 * 1024) { let fd; try { fd = openSync(file, 'r'); const b = Buffer.alloc(Math.min(size, fstatSync(fd).size)); return b.toString('utf8', 0, readSync(fd, b, 0, b.length, 0)); } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); } }
/** 会话正文放在大家共用的目录里，侧车又是成员自己写得到的：只凭编号取，等于谁都能要走别人的。以归属台账为准，台账里没有的再看它当时在不在这个成员的文件夹里 */
function rolloutCwd({ file, zst }) { try { const s = zst ? zstdDecompressSync(readFileSync(file)).toString('utf8') : head(file); return JSON.parse(s.slice(0, s.indexOf('\n') >>> 0)).payload?.cwd || ''; } catch { return ''; } }

/**
 * P：places()；m：mapper()；walk(dir)：[{ rel, file }]，rel 用 / 分隔。
 * 返回 { items: [{ from, to, kind, edit?, lines?, unzip? }], drops: [{ file, why }], notes: [{ kind, text }], facts }
 */
export function plan(P, m, walk, { win, to: layout }) {
  const items = [], drops = [], notes = [], facts = { routinesOn: 0, codexLost: [], codexForeign: [], codexOwned: [], outside: new Set(), hooks: [], secretive: [] };
  const item = (from, to, kind, extra) => items.push({ from, to: layout.place(to), at: to, kind, ...extra }), drop = (file, why) => drops.push({ file, why });
  // 不认识的也带上，但名字像凭据的宁可不带：上游换了存放位置，这里不会马上知道
  const left = (from, rel) => (SECRETIVE.test(rel) ? (facts.secretive.push(rel), drop(from, '不认识，名字像登录凭据，不带')) : item(from, 'move-in/unplaced/' + rel, '未归位'));
  const each = (dir, fn) => { for (const f of walk(dir)) fn(f.rel, f.file); };
  const outside = p => { if (typeof p === 'string' && p && !m.path(p)) facts.outside.add(p); };
  const peek = (file, fn) => { try { fn(readJson(file)); } catch {} };

  // 工作文件：原样。只有 git 工作树那两种指针要改
  for (const { rel, file } of walk(P.M, ['.bridge'])) {
    const git = /(^|\/)\.git$/.test(rel) || /(^|\/)\.git\/worktrees\/[^/]+\/gitdir$/.test(rel);
    item(file, 'workspace/' + rel, '工作文件', git ? { edit: pointer } : null);
    if (/(^|\/)(\.mcp\.json|\.claude\/settings(\.local)?\.json|\.agents\/.*hooks.*)$/i.test(rel)) facts.hooks.push(rel);
  }

  // 空文件夹也要带：对话是按它所在的文件夹找的，文件夹没了就续不上
  const folders = [], bare = (dir, to) => { for (const rel of walk.bare(dir)) folders.push(layout.place(to + rel)); };
  for (const rel of walk.bare(P.M)) if (!/^\.bridge(\/|$)/.test(rel)) folders.push(layout.place('workspace/' + rel));

  // .bridge 第一层
  each(P.B, (rel, file) => {
    const top = rel.split('/')[0], rest = rel.slice(top.length + 1), gone = B_DROP.find(([re]) => re.test(top));
    if (['claude', 'dimensio', 'codex-history', 'agy'].includes(top)) return;
    if (gone) return drop(file, gone[1]);
    if (B_JSON.test(rel)) { if (rel === 'claude-projects.json') peek(file, v => v.projects?.forEach(p => outside(p.path))); return item(file, rel, '个人设置与列表', { edit: mapped }); }
    if (rel === 'routines.json') { peek(file, v => { facts.routinesOn = v.filter(r => r?.enabled).length; v.forEach(r => outside(r?.cwd)); }); return item(file, rel, '定时任务', { edit: routines, strict: true }); }
    if (rel === 'claude-session-prs.json') return item(file, rel, '个人设置与列表', { edit: prs, strict: true });
    if (rel === 'claude-session-activity.json') return item(file, rel, '个人设置与列表', { activity: true });
    if (top === 'uploads') return /(^|\/)\.part-/.test(rel) ? drop(file, RUNTIME) : item(file, rel, '聊天附件');
    if (top === 'media') return item(file, rel, '生成的作品');
    if (top === 'project-memory') return item(file, rel, '记忆', /\.json$/.test(rel) ? { edit: mapped } : null);
    if (top === 'vertex-history') return item(file, rel, '旧版对话存档');
    if (top === 'quickchat') return item(file, 'home/.bridge-quickchat/' + rest, '工作文件');
    if (top === 'workspaces') return item(file, 'home/Bridge Workspaces/' + rest, '工作文件', /^[^/]+(\/[^/]+)?\/\.git$/.test(rest) ? { edit: pointer } : null);
    if (top === 'agy-chats') return item(file, 'home/.bridge-agy-chats/' + rest, '工作文件');
    if (top === 'collab-memory' && /\.json$/.test(rest)) {
      // 台账的文件名是记忆目录的哈希，目录换了名字也得换
      let dir = ''; peek(file, v => { dir = m.path(v.dir); });
      return dir ? item(file, 'collab-memory/' + sha1(dir.replace(/\/+$/, '')).slice(0, 16) + '.json', '记忆', { edit: mapped }) : left(file, rel);
    }
    left(file, rel);
  });

  for (const [top, to] of [['quickchat', 'home/.bridge-quickchat/'], ['workspaces', 'home/Bridge Workspaces/'], ['agy-chats', 'home/.bridge-agy-chats/']]) bare(path.join(P.B, top), to);

  // Claude。会话目录名是当时的工作文件夹编码来的，编码后分不出大小写对不对、哪一段改过名，
  // 所以从会话里读出原路径、照同一套规则换算再编码；只换前缀的话，搬过去按文件夹找不到这些对话
  const slugs = new Map();
  each(path.join(P.B, 'claude/projects'), (rel, file) => { const dir = rel.split('/')[0]; if (!slugs.get(dir) && /^[^/]+\/[^/]+\.jsonl$/.test(rel)) slugs.set(dir, cwdOf(file, dir, win)); });
  const home = dir => { const cwd = slugs.get(dir); if (cwd && m.path(cwd)) return encodeCwd(m.path(cwd)); const next = m.slug(dir); if (!next) facts.outside.add(cwd || '会话目录 ' + dir); return next || dir; };
  each(path.join(P.B, 'claude'), (rel, file) => {
    const [top, dir, ...tail] = rel.split('/');
    if (top === '.credentials.json') return drop(file, CREDENTIAL);
    if (['shell-snapshots', 'statsig', 'telemetry', 'debug', 'cache', 'ide', 'session-env'].includes(top) || top === 'history.jsonl') return drop(file, CACHE);
    if (top === 'sessions') return drop(file, RUNTIME);
    if (/^plugins\/store\/cc-plugin-[^/]*_builtin-/.test(rel)) return drop(file, CACHE);
    if (/(^|\/)\.claude\.json(\.|$)/.test(rel)) return drop(file, '含登录信息，由新实例重新生成');
    if (top === 'projects' && tail.length) {
      return item(file, ['home/.claude/projects', home(dir), ...tail].join('/'), 'Claude 对话', /\.jsonl$/.test(rel) ? { lines: line } : /\.json$/.test(rel) ? { edit: mapped } : null);
    }
    if (CLAUDE_KEEP.includes(top)) return item(file, 'home/.claude/' + rel, 'Claude 对话');
    left(file, 'claude/' + rel);
  });

  // dimensio
  const T = path.join(P.B, 'dimensio'), W = new Set([P.M]);
  each(T, (rel, file) => {
    if (/^sessions\/[A-Za-z0-9-]{1,64}\.json$/.test(rel)) peek(file, v => { if (v.config?.workspace) { W.add(v.config.workspace); outside(v.config.workspace); } });
    if (rel === 'projects.json') peek(file, v => v.projects?.forEach(p => { W.add(p.path); outside(p.path); }));
    if (rel === 'runtime-config.json') peek(file, v => v.workspace && W.add(v.workspace));
    if (/^quick\/[^/]+\//.test(rel)) W.add(path.join(T, 'quick', rel.split('/')[1]));
  });
  const keys = new Map([...W].filter(p => m.path(p)).map(p => [memoryKey(p, win), memoryKey(m.path(p), layout.win)]));
  each(T, (rel, file) => {
    const gone = D_DROP.find(([re]) => re.test(rel)); if (gone) return drop(file, gone[1]);
    const to = 'dimensio/' + rel, kind = 'dimensio 对话';
    if (/^sessions\/[A-Za-z0-9-]{1,64}\.json$/.test(rel) || /^sessions\/checkpoints\/[^/]+\.\d+\.json$/.test(rel)) return item(file, to, kind, { edit: dimSession(layout) });
    if (rel === 'sessions/shadow.git/config') return item(file, to, kind, { edit: t => t.replace(/^(\s*ignorecase\s*=\s*)true/m, '$1false') });
    if (/^sessions\/workflows\/.*\.json$/.test(rel)) return item(file, to, kind, { edit: mapped });
    if (rel.startsWith('sessions/')) return item(file, to, kind);
    const mem = /^memory\/workspaces\/([^/]+)\/(.*)$/.exec(rel);
    if (mem) { const k = keys.get(mem[1]); if (!k) notes.push({ kind: '记忆', text: '记忆目录 ' + mem[1] + ' 对不上现有的工作文件夹，按原名放入' }); return item(file, 'dimensio/memory/workspaces/' + (k || mem[1]) + '/' + mem[2], '记忆'); }
    if (rel === 'memory/.workspace-isolation-migrated') return item(file, to, '记忆', { edit: (t, x) => x.str(t) });
    if (rel.startsWith('memory/')) return item(file, to, '记忆');
    if (rel.startsWith('project-memory/')) return item(file, to, '记忆');
    if (rel === 'runtime-config.json') return item(file, to, '个人设置与列表', { edit: runtimeConfig(layout) });
    if (/^(prefs|projects|quick|project-mode|browser-isolated)\.json$/.test(rel)) return item(file, to, '个人设置与列表', { edit: mapped });
    if (rel === 'session-family.json') return item(file, to, '个人设置与列表', { edit: familyLinks, strict: true });
    if (rel === 'GUIDE.md') return item(file, 'home/.dimensio/GUIDE.md', '个人设置与列表', { edit: (t, x) => x.str(t) });
    // 子 agent 的隔离工作树：里面可能有没提交的代码，照工作文件搬，名字像凭据的也不丢
    if (rel.startsWith('worktrees/')) return item(file, to, '工作文件', /^worktrees\/[^/]+\.json$/.test(rel) ? { edit: mapped } : /^worktrees\/[^/]+\/\.git$/.test(rel) ? { edit: pointer } : null);
    if (rel.startsWith('quick/')) return item(file, 'home/.dimensio/' + rel, '工作文件', /^quick\/\.recycled\/[^/]+\.json$/.test(rel) ? { edit: mapped } : null);
    if (rel === 'custom-providers/providers.json') return item(file, to, '自带模型服务', { edit: noHeaders, strict: true });
    left(file, 'dimensio/' + rel);
  });

  // Codex：侧车在成员这里，会话正文在当时所用账号的目录里，按会话 ID 一条条找
  const threads = new Set();
  each(path.join(P.B, 'codex-history'), (rel, file) => { const id = /^([0-9a-f-]{8,})\.json$/i.exec(rel)?.[1]; if (!id) return left(file, 'codex-history/' + rel); threads.add(id); item(file, 'codex-history/' + rel, 'Codex 对话', { edit: codexSide(layout) }); });
  if (threads.size) {
    const found = new Map(), re = /^rollout-(\d{4})-(\d{2})-(\d{2})T[\d-]+-([0-9a-f-]{36})\.jsonl(\.zst)?$/i;
    for (const root of [...P.codexHomes.flatMap(h => [path.join(h, 'sessions'), path.join(h, 'archived_sessions')]), ...P.codexOrphans.map(o => path.join(o, 'sessions'))]) for (const { rel, file } of walk(root)) {
      const x = re.exec(rel.split('/').pop()); if (!x || !threads.has(x[4])) continue;
      // 同时有压缩和未压缩的，未压缩的是新的；散在几个账号里的，取内容最多的那份
      const now = { file, zst: !!x[5], day: x.slice(1, 4).join('/'), name: rel.split('/').pop().replace(/\.zst$/, ''), size: walk.size(file) }, had = found.get(x[4]);
      if (!had || (had.zst && !now.zst) || (had.zst === now.zst && now.size > had.size)) found.set(x[4], now);
    }
    // 生成的图片和偏好也在共用目录里，只取归属核对过的
    const proven = [], owner = id => P.codexOwners[id]?.owner, belongs = (id, f) => (owner(id) ? owner(id) === P.key : !!f && under(rolloutCwd(f), P.M, win));
    for (const id of threads) { const f = found.get(id); if (belongs(id, f)) facts.codexOwned.push(id); if (f && !belongs(id, f)) { facts.codexForeign.push(id); facts.codexLost.push(id); } else if (f) { proven.push(id); item(f.file, 'home/.codex/sessions/' + f.day + '/' + f.name, 'Codex 对话', { lines: rollout, unzip: f.zst }); } else facts.codexLost.push(id); }
    const drawn = new Map(); for (const h of [...P.codexHomes, ...P.codexOrphans]) for (const id of proven) each(path.join(h, 'generated_images', id), (rel, file) => {
      let to = 'home/.codex/generated_images/' + id + '/' + rel; const had = drawn.get(to);
      if (had && sameFile(had, file)) return;
      // 会话换过号，两边各有一张同名、内容不同的：都带上，后一张改个名
      if (had) { to = to.replace(/(\.[^./]*)?$/, x => '~' + sha1(file).slice(0, 8) + x); notes.push({ text: 'Codex 会话 ' + id + ' 在两个账号下各有一张 ' + rel + '，内容不同，后一张改名为 ' + to.split('/').pop() }); }
      drawn.set(to, file); item(file, to, 'Codex 对话');
    });
    for (const id of proven) { const f = path.join(P.codexMemory, id + '.json'); if (there(f)) item(f, 'codex/memory-preferences/' + id + '.json', 'Codex 对话'); }
  }

  // Antigravity
  each(path.join(P.B, 'agy'), (rel, file) => {
    if (/^(search-index|agy-spares)\.json$/.test(rel)) return drop(file, CACHE);
    if (/^(sessions-meta|settings)\.json$|^tool-outputs\/.*\.json$/.test(rel)) return item(file, 'agy/' + rel, 'Antigravity 对话', { edit: mapped });
    left(file, 'agy/' + rel);
  });
  each(P.agy, (rel, file) => {
    if (/^(conversations|brain|annotations)\/|^conversation_summaries\.db/.test(rel)) return item(file, 'home/.gemini/antigravity-cli/' + rel, 'Antigravity 对话', /\/transcript[^/]*\.jsonl$/.test(rel) ? { lines: line } : null);
    drop(file, /oauth|auth|login|token/i.test(rel) ? CREDENTIAL : RUNTIME);
  });

  // 自带服务：地址与模型带过去，Key 不带。会话里记的是服务编号，所以编号要保住
  for (const [dir, to] of [[P.claudeApi, 'claude-providers'], [P.studio, 'studio-providers']]) each(dir, (rel, file) => {
    if (/^connector-secrets\./.test(rel)) return drop(file, CREDENTIAL);
    if (rel === 'providers.json') return item(file, to + '/' + rel, '自带模型服务', { edit: noHeaders, strict: true });
    if (rel === 'jobs.json') return item(file, to + '/' + rel, '生成的作品', { edit: jobs, strict: true });
    if (/^(settings|model-config|sync)\.json$/.test(rel)) return item(file, to + '/' + rel, '自带模型服务');
    drop(file, CACHE);
  });

  // 自建技能。搬到只有一个人用的地方时没有「成员」这一说，登记表并进扩展中心，那边的范围叫 admin
  for (const { rel, file } of walk(P.skills, ['runtime'])) skill(rel, file);   // runtime 是生成物，里面全是链接
  function skill(rel, file) {
    if (rel === 'registry.json') return item(file, 'extensions/registry.json', '自建技能', { strict: true, edit: json(v => ({ items: (Array.isArray(v.items) ? v.items : []).filter(x => x?.type === 'skill').map(x => (layout.shared ? x : { ...x, scope: 'admin', agents: { claude: false, dimensio: false, ...x.agents, codex: false, agy: false } })) })) });
    if (rel.startsWith('skills/')) return item(file, 'extensions/' + rel, '自建技能');
    left(file, 'extensions/' + rel);
  }

  // 插件的数据目录是大家共用的：只看他自己那一个文件，别人的东西读不读得了都不相干
  for (const e of listing(P.plugins)) { const file = path.join(P.plugins, e.name, 'kv', P.kv); if (e.isDirectory() && there(file)?.isFile()) item(file, 'plugin-data/' + e.name + '/kv/host.json', '个人设置与列表'); }
  return { items, drops, notes, facts, folders };
}

