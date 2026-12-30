// 问题反馈：用户跟 Claude 说「是不是出 bug 了」时，Claude 先 diagnose 看现场、跟用户确认，再 report 上报。
// 上报 = 本机反馈库总是落一份（管理员在设置 › 反馈里看得到）；对方同意、且这台服务器的「发给 bridge 开发者」开着时，
// 再经反馈中继发给 bridge 开发者（runtime/feedback-upstream.mjs：白名单字段、不带用户名、本机域名 / 主机名先抹掉）。

import path from 'node:path';
import os from 'node:os';
import { readdirSync, readFileSync, statSync, mkdirSync, existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { APP_VERSION_NAME, APP_VERSION_CODE } from '../../config/versions.mjs';
import { ROOT } from '../../config/index.mjs';
import { DISTRO, feedbackDest, isFeedbackDeclared } from '../../config/distro.mjs';
import { recentLogs } from '../../runtime/log-ring.mjs';
import { feedbackUpstream } from '../../runtime/feedback-upstream.mjs';
import { saveLocalFeedback } from '../../runtime/feedback-local.mjs';

// 反馈去向（发行版声明 distro.feedback，见 config/distro.mjs）：没声明 = 「bridge 开发者」，下面所有文案与现状逐字相同
const DEST = feedbackDest();
const DECLARED = isFeedbackDeclared();
const TO = DEST.to;
// 去向是公开的（比如中继把反馈发成公开 GitHub Issue）：知情同意时要说清会公开、别写隐私；图片按实际——中继只记个数
export const PUBLIC_NOTE = '这个去向是公开的：发出去的文字任何人都能看到，别写进隐私、账号、密钥、对话原文；截图不会公开发布（只记张数）。';

defineGroup('feedback', '问题反馈', `看现场、把 bug 报给这台服务器的管理员和 ${TO}。`);

const isAdmin = (ctx) => ctx.kind === 'admin';
const CRASH_DIR = path.join(ROOT, 'crashdumps');

// 「能不能发给开发者」翻成一句给 Claude 转述的话
export function shareInfo(st, admin, dest = DEST) {
  const TO = dest.to, declared = isFeedbackDeclared(dest), pub = dest.public ? ' ' + PUBLIC_NOTE : '';
  if (st.mode === 'push') return { canShare: true, note: `上报会同时发给 ${TO}（经反馈中继，不带用户名）。` + pub };
  if (st.mode === 'inbox') return { canShare: false, note: declared ? '这台就是反馈的汇总端（收件服务器）：上报只进本机反馈库。' : '这台就是 bridge 开发者自己的服务器：上报只进本机反馈库。' };
  if (st.reason === 'instance') return { canShare: false, note: '这是测试 / 开发实例，不跟反馈中继说话：上报只进本机反馈库。' };
  if (st.reason === 'no-relay') return { canShare: false, note: '这台服务器没配反馈中继（自己编译 / fork 的版本没有这条通道）：上报只进本机反馈库，由管理员处理。' };
  return admin
    ? { canShare: false, canEnable: true, note: `「把用户反馈同时发给 ${TO}」现在关着。你是管理员：用户明确同意的话，report 带 enableSharing=true 会顺手打开它（之后在设置 › 服务器 › 反馈里随时能关）。` + pub }
    : { canShare: false, note: `这台服务器的管理员没打开「发给 ${TO}」：上报只进本机反馈库，管理员能看到。` };
}

// 最近几份 Node 崩溃报告（fatal-guard 写的 report.*.json）：只取事件、时间和栈顶几帧，环境变量 / 命令行一概不碰
function crashSummaries(days = 7, max = 3) {
  let names = [];
  try { names = readdirSync(CRASH_DIR).filter((f) => /^report\..*\.json$/.test(f)); } catch { return []; }
  const since = Date.now() - days * 86400_000;
  return names
    .map((f) => { try { return { f, t: statSync(path.join(CRASH_DIR, f)).mtimeMs }; } catch { return null; } })
    .filter((x) => x && x.t >= since).sort((a, b) => b.t - a.t).slice(0, max)
    .map(({ f, t }) => {
      try {
        const r = JSON.parse(readFileSync(path.join(CRASH_DIR, f), 'utf8'));
        const js = r.javascriptStack || {};
        return { at: new Date(t).toISOString(), event: String(r.header?.event || '').slice(0, 200), trigger: r.header?.trigger || '', message: String(js.message || '').slice(0, 300), stack: (js.stack || []).slice(0, 6).map((s) => String(s).slice(0, 200)) };
      } catch { return { at: new Date(t).toISOString(), event: '（报告读不出来）' }; }
    });
}

defineOp({
  name: 'feedback.status', title: '上报会发到哪',
  desc: `这台服务器上报 bug 的去向：只进本机反馈库，还是也会发给 ${TO}；不能发的原因。report 之前先看它，跟用户确认时照实说去向。` + (DEST.public ? ' ' + PUBLIC_NOTE : ''),
  handler: async (ctx) => {
    const admin = isAdmin(ctx);
    const st = feedbackUpstream().state({ admin });
    return { mode: st.mode, ...shareInfo(st, admin), ...(DECLARED ? { destination: TO, destinationPublic: DEST.public } : {}), ...(admin ? { libraryDir: st.libraryDir, pending: st.pending, lastError: st.lastError || '' } : {}) };
  },
});

defineOp({
  name: 'feedback.diagnose', title: '看现场（版本、报错日志、崩溃）',
  desc: `用户怀疑 bridge 出 bug 时先调它：返回版本、平台、服务端已运行多久、上报去向；管理员身份还带最近的服务端警告 / 报错日志（进程内留的最近几百行，重启即清）和最近几天的崩溃报告摘要。
普通成员看不到服务端日志（里面有别人的活动），只能靠用户描述、截图和你自己的复现。
日志里出现报错不等于就是 bug：先对上用户说的现象和时间，能复现最好；是用户操作或配置问题就直接帮他解决，不用上报。`,
  params: {
    minutes: { type: 'integer', min: 1, max: 1440, default: 60, desc: '看最近多少分钟的日志' },
    grep: { type: 'string', max: 100, desc: '只要含这个词的日志行（不分大小写），比如报错里的关键字' },
    level: { type: 'string', enum: ['error', 'warn', 'all'], default: 'warn', desc: 'error=只要报错；warn=警告和报错；all=全部' },
    limit: { type: 'integer', min: 1, max: 300, default: 80, desc: '最多几行' },
  },
  handler: async (ctx, args) => {
    const admin = isAdmin(ctx);
    const st = feedbackUpstream().state({ admin });
    const out = {
      server: {
        version: APP_VERSION_NAME, versionCode: APP_VERSION_CODE, ...(DISTRO.id !== 'bridge' ? { distro: DISTRO.id } : {}),
        platform: `${process.platform} ${process.arch}`, os: `${os.type()} ${os.release()}`, node: process.version,
        uptimeMinutes: Math.round(process.uptime() / 60),
      },
      reporting: { mode: st.mode, ...shareInfo(st, admin) },
    };
    if (!admin) return { ...out, logs: null, logsNote: '服务端日志只有管理员能看。' };
    const since = Date.now() - args.minutes * 60_000;
    const levels = args.level === 'error' ? ['error'] : args.level === 'warn' ? ['warn', 'error'] : null;
    const q = (args.grep || '').toLowerCase();
    const rows = recentLogs(600).filter((l) => l.t >= since && (!levels || levels.includes(l.level)) && (!q || l.text.toLowerCase().includes(q)));
    out.logs = rows.slice(-args.limit).map((l) => `${new Date(l.t).toISOString().slice(11, 19)} ${l.level === 'log' || l.level === 'info' ? '' : l.level.toUpperCase() + ' '}${l.text.slice(0, 600)}`);
    out.logsNote = rows.length > args.limit ? `共 ${rows.length} 行，只给了最后 ${args.limit} 行` : `共 ${rows.length} 行`;
    out.crashes = crashSummaries();
    return out;
  },
});

defineOp({
  name: 'feedback.report', title: '上报一个 bug',
  access: 'danger',
  desc: `把确认过的 bug 报上去：本机反馈库总是落一份；share=true 且这台服务器开着「发给 ${TO}」时，再经反馈中继发给 ${TO}（发出去收不回）。${DEST.public ? '\n' + PUBLIC_NOTE + '跟用户确认时要把这一点说清楚。' : ''}
调用前必须先跟用户确认：用一两句话复述你认定的问题、会附上什么（日志摘录、截图）、发到哪（feedback.status 的说法），用户同意了才调。
details 写成开发者拿来就能查的样子：用户看到了什么、怎么触发（步骤）、期望怎样、你查到的线索和判断。不要写进用户的私人内容（对话原文、文件内容、账号、密钥）。
evidence 只放和这个 bug 相关的几行日志 / 报错原文。本机主机名、公网域名、用户名会先抹掉，中继再脱敏一遍（令牌、邮箱、网址、路径、IP），但图片原样发出——截图里有隐私就别附。`,
  params: {
    title: { type: 'string', required: true, max: 120, desc: '一句话标题，如「工作空间里重命名中文文件夹报 500」' },
    details: { type: 'string', required: true, max: 6000, desc: '现象、复现步骤、期望、你的诊断' },
    evidence: { type: 'string', max: 4000, desc: '相关的日志 / 报错原文摘录' },
    screen: { type: 'string', max: 80, desc: '出问题的界面位置，如「Claude 页 › 设置 › 模型」' },
    attachments: { type: 'array', desc: '截图的绝对路径（最多 3 张随报告发出；只认你自己的 uploads 和工作空间里的文件）' },
    share: { type: 'boolean', default: true, desc: `也发给 ${TO}（用户同意了才 true；false = 只进本机反馈库）` },
    enableSharing: { type: 'boolean', default: false, desc: `仅管理员：这台服务器的「发给 ${TO}」关着时顺手打开（用户明确同意才传）` },
  },
  handler: async (ctx, args, env) => {
    const admin = isAdmin(ctx);
    const up = feedbackUpstream();
    const id = env.identity || { kind: ctx.kind, user: ctx.user || null, tier: ctx.tier };
    if (args.enableSharing) {
      if (!admin) throw new OpError('forbidden', `只有管理员能打开「发给 ${TO}」`);
      const st = up.state({ admin: true });
      if (st.mode === 'off' && !st.reason && !st.enabled) {
        try { up.setPush(true); } catch (e) { throw new OpError('failed', String((e && e.message) || e)); }
      }
    }
    const atts = (args.attachments || []).slice(0, 9).map((p) => ({ path: String(p || '') }));
    // 同机 dimensio 实例经 BridgeCall 调来的（http.mjs 按凭据标 env.instance），报告里写明是谁诊断的
    const via = ['dimensio', 'agy', 'codex'].includes(env.instance) ? env.instance : 'claude';
    const text = [
      `【经 ${{ dimensio: 'dimensio', agy: 'Antigravity', codex: 'Codex' }[via] || 'Claude'} 诊断后上报】` + args.title.trim(),
      '',
      args.details.trim(),
      ...(args.evidence && args.evidence.trim() ? ['', '相关日志 / 报错：', '```', args.evidence.trim(), '```'] : []),
    ].join('\n').slice(0, 8000);
    let saved;
    try {
      saved = saveLocalFeedback({ id, ctx, text, screen: args.screen || '', attachments: atts, via, title: args.title.trim(), allowDirs: [ctx.cwd] });
    } catch (e) { throw new OpError('failed', '写本机反馈库失败：' + ((e && e.message) || e)); }
    let upstream = 'off';
    if (args.share) {
      try { upstream = up.submit({ text, screen: args.screen || '', role: admin ? 'admin' : 'user', user: id.user || '', files: saved.srcs, consent: true }); }
      catch (e) { console.error('[feedback] 推送排队失败：' + ((e && e.message) || e)); }
    }
    const st = up.state({ admin });
    const sent = upstream === 'queued';
    return {
      saved: true,
      ...(admin ? { file: saved.file } : {}),
      attached: saved.srcs.length,
      ...(atts.length > saved.srcs.length ? { skippedAttachments: atts.length - saved.srcs.length } : {}),
      sentToDeveloper: sent,
      note: sent
        ? `已存进本机反馈库，并排进了发给 ${TO}的队列（发不出去会自动补发）。` + (DEST.public ? ' 这个去向是公开的：内容发出去后会被公开发布。' : '')
        : !args.share ? '按用户的意思只存进了本机反馈库。' : (DECLARED ? '已存进本机反馈库，没有发出去。原因：' : '已存进本机反馈库，没有发给开发者。原因：') + shareInfo(st, admin).note,
    };
  },
});

// —— 调试模式反馈（设置 › Claude / dimensio › 调试 › 调试模式）——
// 开着调试模式的会话把「harness 自己的毛病」记下来：工具报错是工具的锅、冗余 / 没必要的设计、缺的功能、不得不绕的路。
// 只落本机、不经中继、不用跟用户确认（这正是管理员打开调试模式要的东西）；放在服务端根目录 harness-feedback/<agent>/<日期>/，
// 每条一份 md，另在 harness-feedback/index.jsonl 追一行便于汇总。
export const HARNESS_FEEDBACK_DIR = path.join(ROOT, 'harness-feedback');
const HF_KINDS = { bug: '工具报错 / 行为不对', redundant: '冗余或没必要的设计', missing: '功能缺失', workaround: '不得不绕路', friction: '别扭难用' };
// Windows 文件名的非法字符全换掉：漏了反斜杠时它会被当成目录分隔符（11-08 记「Bash 吞反斜杠」那条就因此 ENOENT 丢了）。
const hfSlug = (s) => String(s || '').replace(/[\\/:*?"<>|\s\u0000-\u001f]+/g, '-').slice(0, 40).replace(/^[-.]+|[-.]+$/g, '') || 'note';

export function saveHarnessFeedback({ agent, args, sessionId = '' }) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hms = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const dir = path.join(HARNESS_FEEDBACK_DIR, agent, day);
  mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `${hms}-${args.kind}-${hfSlug(args.title)}.md`);
  for (let i = 2; existsSync(file); i++) file = path.join(dir, `${hms}-${args.kind}-${hfSlug(args.title)}-${i}.md`);
  const meta = [
    `- 类型：${args.kind}（${HF_KINDS[args.kind]}）`,
    `- 严重度：${args.severity}`,
    `- agent：${agent}${args.model ? ' · ' + args.model : ''}`,
    ...(args.tool ? [`- 涉及工具 / 环节：${args.tool}`] : []),
    ...(sessionId || args.session ? [`- 会话：${sessionId || args.session}`] : []),
    `- 时间：${now.toISOString()}`,
  ];
  const body = [
    `# ${args.title.trim()}`, '', ...meta, '',
    ...(args.task ? ['## 当时在做什么', args.task.trim(), ''] : []),
    '## 问题说明', args.details.trim(), '',
    ...(args.evidence ? ['## 证据（报错原文 / 调用参数 / 输出摘录）', '```', args.evidence.trim(), '```', ''] : []),
    ...(args.workaround ? ['## 我是怎么绕过去的', args.workaround.trim(), ''] : []),
    ...(args.suggestion ? ['## 改进建议', args.suggestion.trim(), ''] : []),
  ].join('\n');
  writeFileSync(file, body, 'utf8');
  const rel = path.relative(HARNESS_FEEDBACK_DIR, file).split(path.sep).join('/');
  appendFileSync(path.join(HARNESS_FEEDBACK_DIR, 'index.jsonl'), JSON.stringify({ at: now.toISOString(), agent, kind: args.kind, severity: args.severity, tool: args.tool || '', title: args.title.trim(), file: rel, session: sessionId || args.session || '' }) + '\n', 'utf8');
  return file;
}

defineOp({
  name: 'feedback.harness', title: '调试模式：记一条 harness 反馈',
  access: 'write',
  desc: `只在开着「调试模式」的会话里用：把 harness（你手上的工具、系统提示、bridge / dimensio 的机制）本身的毛病记进服务端根目录的反馈文件夹，供之后改进 harness。
不发给任何人、不用先问用户；一个问题一条，发现就记，不要攒到最后。
kind：bug=工具报错或行为不对且确是工具的锅；redundant=冗余 / 没必要的设计、多余的步骤或提示；missing=缺的功能；workaround=为了完成任务不得不故意绕；friction=能用但别扭（参数难懂、返回不够、说明误导）。
details 写清现象与你判断是 harness 的锅（而不是任务本身 / 你自己用错）的理由；evidence 放报错原文、调用参数、关键输出；suggestion 写你希望 harness 怎么改。返回写好的文件路径。`,
  params: {
    kind: { type: 'string', required: true, enum: Object.keys(HF_KINDS), desc: 'bug | redundant | missing | workaround | friction' },
    title: { type: 'string', required: true, max: 120, desc: '一句话标题，如「Edit 对 CRLF 文件匹配失败」' },
    details: { type: 'string', required: true, max: 8000, desc: '问题说明：现象、触发方式、为什么认定是 harness 的问题、影响' },
    tool: { type: 'string', max: 80, desc: '涉及的工具或环节，如 Edit、mcp__browser__browser、系统提示「交付文件」一节、权限审批' },
    severity: { type: 'string', enum: ['low', 'medium', 'high'], default: 'medium', desc: 'high=挡住任务或给出错误结果；medium=多花了明显的功夫；low=小瑕疵' },
    task: { type: 'string', max: 600, desc: '当时在做的事（一两句，别贴用户原文里的隐私）' },
    evidence: { type: 'string', max: 6000, desc: '报错原文 / 调用参数 / 输出摘录' },
    workaround: { type: 'string', max: 2000, desc: '你实际是怎么绕过去的（kind=workaround 时必写）' },
    suggestion: { type: 'string', max: 3000, desc: '改进建议' },
    model: { type: 'string', max: 80, desc: '你当前的模型名' },
    session: { type: 'string', max: 80, desc: '会话 id（知道就填）' },
  },
  handler: async (ctx, args, env) => {
    if (!isAdmin(ctx)) throw new OpError('forbidden', '调试模式反馈只给主机管理员');
    const agent = ['dimensio', 'agy', 'codex'].includes(env.instance) ? env.instance : 'claude';
    let file;
    try { file = saveHarnessFeedback({ agent, args, sessionId: env.sessionId || '' }); }
    catch (e) { throw new OpError('failed', '写反馈文件失败：' + ((e && e.message) || e)); }
    return { saved: true, file, note: '已记下。继续手头的任务，再遇到 harness 的问题照样随手记。' };
  },
});

// —— 协作调试反馈（12-09）：协作空间开着 debug 时，四家的协作说明要求把「协作机制自己的毛病」顺手记一条（collab/instructions.mjs DEBUG_LINES）——
// 主机管理员落在 harness-feedback/collab/<日期>/（和调试模式同一个根，index.jsonl 多 area:'collab' 与组信息）；
// 别的身份落在自己数据目录的 collab-feedback/。只落本机、不发给任何人、不用问用户。
// 调用方是会话时自动补上：哪一家、会话 id、工作组、规划者 / 组员、层数、所在协作空间、那个空间的协作调试开没开。
// 每个会话最多记 CF_MAX 条（防一个组跑下来刷出几十条）；同一会话同一 area+标题重复记 → 回已有的那份，不另写。
const CF_KINDS = { bug: '协作机制行为不对', unintuitive: '不符合直觉', missing: '功能缺失', workaround: '不得不绕路', friction: '别扭难用' };
const CF_AREAS = ['spawn', 'send', 'report', 'board', 'group', 'limits', 'envelope', 'memory', 'instructions', 'other'];
const CF_MAX = 30;
const cfSeen = new Map();   // '<agent>:<sid>' → Map(area|title → file)

async function collabWho(ctx, env) {
  const out = { agent: ['dimensio', 'agy', 'codex'].includes(env.instance) ? env.instance : 'claude', sid: String(env.sessionId || ''), group: '', role: '', depth: 0, space: '', debugOn: null };
  try {
    const { sessionCaller } = await import('../caller-origin.mjs');
    const me = sessionCaller(ctx, env);
    if (!me) return out;
    out.agent = me.agent; out.sid = me.sid;
    const { collabPolicy } = await import('../../collab/spaces.mjs');
    const pol = collabPolicy(ctx, me.cwd, me.agent);
    if (pol && pol.space) { out.space = pol.space.path; out.debugOn = pol.debug === true; }
    const { groupOfSession, groupRaw } = await import('../../collab/groups/derive.mjs');
    const g = groupOfSession(ctx, me.agent, me.sid);
    if (g) {
      out.group = g.id; out.role = g.role === 'planner' ? 'planner' : 'member';
      const G = groupRaw(ctx, g.id);
      const m = G && Array.isArray(G.members) ? G.members.find((x) => x.agent === me.agent && x.sid === me.sid) : null;
      out.depth = m ? Number(m.depth) || 0 : (out.role === 'planner' ? 1 : 0);
      if (!out.space && G && G.space) out.space = G.space;
    }
  } catch {}
  return out;
}

export function saveCollabFeedback({ baseDir, who, args }) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hms = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const dir = path.join(baseDir, 'collab', day);
  mkdirSync(dir, { recursive: true });
  const stem = `${hms}-${args.area}-${args.kind}-${hfSlug(args.title)}`;
  let file = path.join(dir, `${stem}.md`);
  for (let i = 2; existsSync(file); i++) file = path.join(dir, `${stem}-${i}.md`);
  const roleText = who.role === 'planner' ? '规划者' : who.role === 'member' ? '组员' : '';
  const meta = [
    `- 类型：${args.kind}（${CF_KINDS[args.kind]}）`,
    `- 环节：${args.area}`,
    `- 严重度：${args.severity}`,
    `- agent：${who.agent}${args.model ? ' · ' + args.model : ''}`,
    ...(who.sid ? [`- 会话：${who.sid}`] : []),
    ...(who.group ? [`- 工作组：${who.group}${roleText ? ' · ' + roleText : ''}${who.depth ? ' · 第 ' + who.depth + ' 层' : ''}`] : []),
    ...(args.peer ? [`- 对方：${args.peer}`] : []),
    ...(who.space ? [`- 协作空间：${who.space}${who.debugOn === false ? '（协作调试没开）' : ''}`] : []),
    `- 时间：${now.toISOString()}`,
  ];
  const body = [
    `# ${args.title.trim()}`, '', ...meta, '',
    ...(args.task ? ['## 当时在做什么', args.task.trim(), ''] : []),
    '## 现象', args.details.trim(), '',
    ...(args.expected ? ['## 当时预期的样子', args.expected.trim(), ''] : []),
    ...(args.evidence ? ['## 证据（工具返回 / 调用参数 / 信封摘录）', '```', args.evidence.trim(), '```', ''] : []),
    ...(args.workaround ? ['## 我是怎么绕过去的', args.workaround.trim(), ''] : []),
    ...(args.suggestion ? ['## 改进建议', args.suggestion.trim(), ''] : []),
  ].join('\n');
  writeFileSync(file, body, 'utf8');
  const rel = path.relative(baseDir, file).split(path.sep).join('/');
  appendFileSync(path.join(baseDir, 'index.jsonl'), JSON.stringify({
    at: now.toISOString(), area: 'collab', agent: who.agent, kind: args.kind, collabArea: args.area, severity: args.severity,
    title: args.title.trim(), file: rel, session: who.sid, group: who.group, role: who.role, depth: who.depth, peer: args.peer || '', space: who.space,
  }) + '\n', 'utf8');
  return file;
}

const collabFeedbackDir = (ctx) => (isAdmin(ctx) ? HARNESS_FEEDBACK_DIR : (ctx && ctx.dataDir ? path.join(ctx.dataDir, 'collab-feedback') : ''));

defineOp({
  name: 'feedback.collab', title: '协作调试：记一条协作机制的反馈',
  access: 'write',
  desc: `协作空间开着「协作调试」时用：把跨 agent 协作机制本身（派活、发消息、汇报回送、回执、看板、工作组、上限、信封、共用记忆、协作说明）的毛病记进本机反馈文件夹，供之后打磨协作。
不发给任何人、不用先问用户；一个问题一条，发现就记；任务本身排第一，别为了记问题停下。
kind：bug=协作机制行为不对；unintuitive=不符合直觉（说明让你误解、写法拿不准、分工让你犹豫、时机出乎意料）；missing=缺的功能；workaround=不得不绕的路；friction=能用但别扭。
area：${CF_AREAS.join(' / ')}。details 写现象，expected 写你当时预期的样子；只写观察到的现象与建议，不抄对话原文、文件内容、密钥。会话、工作组、角色、层数自动记上。`,
  params: {
    kind: { type: 'string', required: true, enum: Object.keys(CF_KINDS), desc: 'bug | unintuitive | missing | workaround | friction' },
    area: { type: 'string', required: true, enum: CF_AREAS, desc: '哪个环节' },
    title: { type: 'string', required: true, max: 120, desc: '一句话标题，如「子会话汇报回来时规划者正在跑，汇报插在了工具结果中间」' },
    details: { type: 'string', required: true, max: 6000, desc: '现象：发生了什么、怎么触发、影响' },
    expected: { type: 'string', max: 2000, desc: '你当时预期的样子（unintuitive 时尽量写）' },
    severity: { type: 'string', enum: ['low', 'medium', 'high'], default: 'medium', desc: 'high=挡住协作或结果错；medium=多花了明显的功夫；low=小瑕疵' },
    peer: { type: 'string', max: 120, desc: '涉及的对方（如 codex 子会话 call_xxxx、grp_xxx 的规划者）' },
    task: { type: 'string', max: 600, desc: '当时在做的事（一两句）' },
    evidence: { type: 'string', max: 4000, desc: '工具返回 / 调用参数 / 信封摘录（去掉隐私）' },
    workaround: { type: 'string', max: 2000, desc: '你是怎么绕过去的（kind=workaround 时必写）' },
    suggestion: { type: 'string', max: 3000, desc: '改进建议' },
    model: { type: 'string', max: 80, desc: '你当前的模型名' },
  },
  handler: async (ctx, args, env = {}) => {
    const baseDir = collabFeedbackDir(ctx);
    if (!baseDir) throw new OpError('forbidden', '这个身份没有数据目录，记不了');
    const who = await collabWho(ctx, env);
    const ref = who.sid ? `${who.agent}:${who.sid}` : '';
    const seen = ref ? (cfSeen.get(ref) || new Map()) : null;
    const dupKey = `${args.area}|${args.title.trim()}`;
    if (seen && seen.has(dupKey)) return { saved: false, duplicate: true, file: seen.get(dupKey), note: '这条这个会话已经记过了，不用再记。继续手头的任务。' };
    if (seen && seen.size >= CF_MAX) return { saved: false, note: `这个会话已经记了 ${CF_MAX} 条，先不再记；继续手头的任务。` };
    let file;
    try { file = saveCollabFeedback({ baseDir, who, args }); }
    catch (e) { throw new OpError('failed', '写反馈文件失败：' + ((e && e.message) || e)); }
    if (seen) { seen.set(dupKey, file); cfSeen.set(ref, seen); if (cfSeen.size > 500) cfSeen.delete(cfSeen.keys().next().value); }
    return { saved: true, file, note: '已记下。继续手头的任务，再遇到协作机制的问题照样顺手记。' };
  },
});

defineOp({
  name: 'feedback.collab_list', title: '协作调试：看记下的协作反馈',
  access: 'read',
  desc: '列出「协作调试」记下的协作反馈（新的在前），可按 kind / area / group / agent 筛；给 file 取那一条全文。用来汇总、去重、排优先级。',
  params: {
    kind: { type: 'string', enum: Object.keys(CF_KINDS), desc: '只看这一类' },
    area: { type: 'string', enum: CF_AREAS, desc: '只看这个环节' },
    group: { type: 'string', max: 40, desc: '只看这个工作组（grp_…）' },
    agent: { type: 'string', max: 16, desc: '只看这一家记的' },
    file: { type: 'string', max: 300, desc: '一条的相对路径（列表里的 file）：取全文' },
    limit: { type: 'integer', min: 1, max: 500, default: 100, desc: '最多几条' },
  },
  returns: '{ dir, total, items: [{ at, agent, kind, collabArea, severity, title, file, session, group, role, depth, peer }] } | { file, text }',
  handler: async (ctx, args) => {
    const baseDir = collabFeedbackDir(ctx);
    if (!baseDir) throw new OpError('forbidden', '这个身份没有数据目录');
    if (args.file) {
      const abs = path.resolve(baseDir, args.file);
      if (!abs.startsWith(path.resolve(baseDir, 'collab') + path.sep)) throw new OpError('bad_args', 'file 要是列表里给的相对路径');
      if (!existsSync(abs)) throw new OpError('not_found', '没有这一条');
      return { file: args.file, text: readFileSync(abs, 'utf8') };
    }
    const idx = path.join(baseDir, 'index.jsonl');
    let rows = [];
    try { rows = readFileSync(idx, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && r.area === 'collab'); } catch {}
    rows = rows.filter((r) => (!args.kind || r.kind === args.kind) && (!args.area || r.collabArea === args.area) && (!args.group || r.group === args.group) && (!args.agent || r.agent === args.agent));
    rows.reverse();
    return { dir: path.join(baseDir, 'collab'), total: rows.length, items: rows.slice(0, args.limit || 100).map(({ area, space, ...r }) => r) };
  },
});
