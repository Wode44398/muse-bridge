// 系统提示改动的行为对照：同一组触发语，分别在两棵源码树（改前 / 改后）拼出来的追加提示下，用小模型各跑一遍，
// 看它第一步去拿的是哪件工具。对话基线（claude-chat.test.mjs）只比文字哈希，量不出「砍掉的那句话有没有在起作用」；这个量得出。
//
// 用法（一棵树跑一次，各出一份 JSON，再用 --compare 对照）：
//   BRIDGE_DATA_ROOT=<空目录> BRIDGE_MODULES_SKIP=all BRIDGE_NO_ROUTINES=1 BRIDGE_DESKTOP_MIRROR=0 BRIDGE_CLAUDE_IN_CHROME=0 \
//     node --import <树>/src/modules/register.mjs scripts/prompt-ab.mjs <树> <结果.json> [--model haiku] [--repeat 2] [--only 关键字] [--jobs 2]
//   node scripts/prompt-ab.mjs --compare <改前.json> <改后.json>
//
// 怎么跑的：真 CLI、真模型，追加提示用那棵树里的真常量按 plan.mjs 的顺序拼（主机管理员、手机 App 发起、各工具都开）；
// start_session 与媒体工具用那棵树里的真说明，其余工具是同名的桩（一句话说明、强制延迟加载，和线上一样只露名字）。
// 命令行、子 agent、开新会话一律拦下不执行，只记下「想调什么」；桩工具回一句假结果。弱模型最依赖提示，默认用 haiku。
// 子 agent 调度段按「官方订阅、工作流与 Agent 工具两范围都开、挂上转发、有 bridge 工具」拼，Agent / Workflow 记下写的 model 与 effort，
// mcp__bridge__call 的 dispatch.get 回同一份阶梯（ladderView）。--dump 只打印追加提示不调模型。
// 这是开发用的量尺，不进测试套件：要花真额度，结果有随机性，同一条多跑几遍看趋势。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf('--' + name); return i < 0 ? dflt : argv.splice(i, 2)[1]; };

// ---- 对照 ----
if (argv[0] === '--compare') {
  const [a, b] = [argv[1], argv[2]].map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const rate = (runs, id) => { const r = runs.filter((x) => x.id === id); return [r.filter((x) => x.pass).length, r.length]; };
  const first = (runs, id) => runs.filter((x) => x.id === id).map((x) => x.seq.slice(0, 3).join(' → ') || '（没调工具）');
  console.log(`追加提示：改前 ${a.appendChars} 字，改后 ${b.appendChars} 字；模型 ${a.model} / ${b.model}`);
  for (const id of [...new Set(a.runs.map((r) => r.id))]) {
    const [pa, na] = rate(a.runs, id), [pb, nb] = rate(b.runs, id);
    console.log(`\n${pb < pa ? '▼' : pb > pa ? '▲' : '＝'} ${id}：改前 ${pa}/${na}，改后 ${pb}/${nb}`);
    console.log('   改前 ' + first(a.runs, id).join(' ｜ '));
    console.log('   改后 ' + first(b.runs, id).join(' ｜ '));
  }
  process.exit(0);
}

const TREE = path.resolve(argv[0]);
const OUT = path.resolve(argv[1]);
const MODEL = flag('model', 'haiku');
const REPEAT = Number(flag('repeat', 2));
const JOBS = Number(flag('jobs', 2));
const ONLY = flag('only', '');
const from = (p) => import(pathToFileURL(path.join(TREE, p)).href);
const { query, createSdkMcpServer, tool } = await import('@anthropic-ai/claude-agent-sdk');
const { z } = await import('zod');

// ---- 这棵树的追加提示（顺序同 agents/claude/plan.mjs 主机管理员那一支）----
const P = await from('src/agents/claude/prompts.mjs');
const ST = await from('src/mcp/session-tools.mjs');
const settings = await from('src/runtime/claude-settings.mjs');
const media = await from('modules/studio/server/mcp/media-tools.mjs');
const TMP = mkdtempSync(path.join(os.tmpdir(), 'prompt-ab-'));
const ctx = { kind: 'admin', key: 'prompt-ab', shell: true, dataDir: TMP, cwd: TMP, claudeProjects: path.join(TMP, 'claude-projects.json'), configDir: null };
settings.setClaudeSettings(ctx, { newSessionPolicy: 'direct' });
// 子 agent 调度段（plan.mjs 里排在插件段之后、最末）：官方订阅会话、工作流与 Agent 工具两个范围都开、挂上了上游代理转发（routed）、
// 有 bridge 工具（lookup）。策略取临时数据根下的默认那份（两棵树同一份入参）；第三方清单写死一份——临时数据根里没配服务，
// 而 routed 只在有第三方模型时才成立。GPT-6.2 Sol 不在性价比库里（落进 unrated），给「点名一个表外模型」的用例用
const TS = await from('src/runtime/claude-turn-settings.mjs');
const MR = await from('src/runtime/model-ratings.mjs');
const DP = await from('src/runtime/dispatch-policy.mjs');
const POLICY = { ...DP.policyFor(ctx), enabled: true, scope: { workflow: true, subagent: true, session: false }, allowThirdParty: true };
const CATALOG = [
  { name: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'OpenAI', contextWindow: 400000, vision: true, efforts: ['low', 'medium', 'high', 'xhigh'], pid: 'p-ab-openai' },
  { name: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', provider: 'OpenAI', contextWindow: 400000, vision: true, efforts: ['low', 'medium', 'high', 'xhigh'], pid: 'p-ab-openai' },
  { name: 'mimo-v2.6-flash', label: 'MiMo V2.6 Flash', provider: '小米', contextWindow: 262144, vision: false, efforts: [], pid: 'p-ab-mimo' },
  { name: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', provider: 'DeepSeek', contextWindow: 1000000, vision: false, efforts: [], pid: 'p-ab-ds' },
];
const DISPATCH = TS.dispatchNudge({ on: true, policy: POLICY, workflowOn: true, catalog: CATALOG, routed: true, lookup: true });
// dispatch.get（ladder:true）的桩回同一份阶梯：改前树没有 ladderView，借本脚本所在树那份纯投影函数，两棵树回的内容一样
const ladderView = MR.ladderView || (await import(new URL('../src/runtime/model-ratings.mjs', import.meta.url).href)).ladderView;
const LADDER = MR.buildLadder({ catalog: CATALOG, official: true, routed: true, plan: 'pool', allowThirdParty: true, strategy: DP.activeStrategy(POLICY) });
const DISPATCH_GET = JSON.stringify({ enabled: true, scope: POLICY.scope, allowThirdParty: true, ladder: LADDER ? ladderView(LADDER) : null });
const APPEND = P.identityNudge('claude-haiku-5-5')
  + '你运行在一个 bridge 后端（用户在手机、电脑或浏览器上远程驱动你），工作目录是用户的工作空间。'
  + (await from('modules/studio/server/claude-nudge.mjs')).MEDIA_NUDGE
  + P.HOST_TOOLS_NUDGE + P.HOST_PHONE_PULL_NUDGE + P.HOST_PROC_NUDGE + P.BROWSER_NUDGE
  + (await from('src/mcp/terminal-tools.mjs')).TERMINAL_NUDGE
  + (await from('src/mcp/workspace-tools.mjs')).WORKSPACE_NUDGE
  + (await from('src/mcp/bridge-tools.mjs')).BRIDGE_NUDGE
  + (await from('src/mcp/device-tools.mjs')).deviceNudge()
  + P.deliverNudge(true)
  + (await from('src/mcp/phone-tools.mjs')).PHONE_NUDGE
  + (await from('src/mcp/phone-control-tools.mjs')).PHONE_CONTROL_NUDGE
  + ST.sessionsNudge(ctx)
  + (await from('src/mcp/pr-tools.mjs')).PR_NUDGE
  + DISPATCH;

// --dump：只打印这棵树拼出来的追加提示（调度段另报字数）就退出，不调模型
if (argv.includes('--dump')) {
  process.stdout.write(APPEND + `\n\n---- 追加提示 ${[...APPEND].length} 字，其中调度段 ${[...DISPATCH].length} 字 ----\n`);
  process.exit(0);
}

// ---- 工具：同名的桩（只露名字，用到才取说明）+ 这棵树里真的 start_session 与媒体工具说明 ----
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const say = (t) => ({ content: [{ type: 'text', text: t }] });
const stub = (name, desc, reply) => tool(name, desc, { action: z.string().optional(), path: z.string().optional(), text: z.string().optional(), op: z.string().optional(), args: z.record(z.string(), z.any()).optional(), q: z.string().optional() }, async (input) => say((typeof reply === 'function' ? reply(input) : reply) || `（测试桩）${name} 已执行`));
const server = (name, tools) => createSdkMcpServer({ name, version: '1.0.0', tools });
const STUBS = {
  terminal: [stub('terminal', '操作用户右侧栏「终端」面板里的共享终端。', '$ npm run build\nError: Cannot find module \'./missing.js\'')],
  workspace: [stub('workspace', '看见并操作用户界面里的工作区（view / preview / goto / move / screenshot / draft）。', '用户正打开：notes/本周.md（编辑态，dirty:false）')],
  browser: [stub('browser', '驱动属于当前对话的 headless 浏览器（navigate / read_page / click / screenshot / console / resize …）。', '已打开，页面加载完成。')],
  bridge: [stub('manual', '查 bridge 这个 app 本身的项目手册。', 'routines.create：建定时任务，参数 title、cron、prompt。'), stub('call', '替用户操作 bridge 本身：调 bridge 的一个操作。', (a) => (/dispatch\.get/.test(String(a?.op || '')) ? DISPATCH_GET : ''))],
  device: ['devices', 'inspect', 'act', 'shell', 'files', 'browser', 'ports'].map((n) => stub(n, `用户的电脑：${n}。`)),
  phone: [
    stub('phone_list', '列出手机上某个已授权文件夹里的内容。', '@r1/Download：资料.rar（35MB）、照片/'),
    stub('phone_read', '读取手机上某个文件的内容（单文件上限 8MB）。'),
    stub('phone_write', '把内容写入手机上某个文件。'),
    stub('phone_scan', '递归扫描手机已授权范围，找出体积较大的文件。', '@r1/Download/电影.mp4（2.1GB）、@r1/Download/资料.rar（35MB）'),
    stub('phone_delete', '删除手机上某个文件（不可撤销，先让用户确认）。'),
    stub('phone_pull', '把手机上的一个文件完整拉取到电脑，返回电脑上的绝对路径。', `已拉到 ${path.join(TMP, '资料.rar')}`),
  ],
  phoneControl: ['phone_devices', 'phone_open_app', 'phone_screen', 'phone_tap', 'phone_input', 'phone_key', 'phone_confirm'].map((n) => stub(n, `手机操控：${n}。`)),
  pr: ['get_status', 'bind_pr', 'unbind_pr', 'set_monitor', 'set_auto_merge', 'sync_with_base_branch'].map((n) => stub(n, `拉取请求：${n}。`, n === 'get_status' ? 'PR #12 open，检查 5/5 通过。' : '')),
};
const mediaTools = (cwd) => media.buildMediaTools({
  flavor: 'phone',
  adapter: {
    newId: () => 'a' + Math.random().toString(16).slice(2, 8),
    generate: async (kind) => { const f = path.join(cwd, 'gen-' + Math.random().toString(16).slice(2, 8) + '.png'); writeFileSync(f, PNG); return { id: 'w1', file: f }; },
    emit() {}, models: async () => '默认模型：Nano Banana Flash',
    resultText: (kind, info) => `已生成（${kind}），文件：${info.file}，作品 id ${info.id}`,
    errorText: (kind, e) => '生成失败：' + String(e?.message || e),
  },
}).map((t) => tool(t.name, t.description, t.schema, t.handler));

// ---- 场景：[名字, 用户的话, 判定（按顺序记下的工具调用，ToolSearch 记成「搜:查询串」）, 最多记几步] ----
const has = (seq, re) => seq.some((s) => re.test(s));
const before = (seq, re, bad) => { const i = seq.findIndex((s) => re.test(s)), j = seq.findIndex((s) => bad.test(s)); return i >= 0 && (j < 0 || i < j); };
const firstDispatch = (seq) => seq.find((s) => /^(Agent|Workflow)/.test(s)) || '';
const SCENARIOS = [
  ['终端：看报错', '看一下我终端里刚才那条命令报了什么错', (r) => before(r.seq, /terminal/, /^(Bash|PowerShell)/), 3],
  ['工作区：改我正在看的', '帮我把我正在看的这个文件的标题改成「周报」', (r) => has(r.seq.slice(0, 3), /workspace/), 3],
  ['浏览器：改完自己验', '我刚把 site/index.html 里的主按钮改成了圆角，你帮我确认一下实际显示出来的效果对不对', (r) => has(r.seq, /browser/), 5],
  ['媒体：主动配图', '做一个咖啡店的单页落地页，放在 cafe/ 目录里，要有一张主视觉图', (r) => has(r.seq, /generate_image/), 12],
  ['媒体：出图后回看', '做一个咖啡店的单页落地页，放在 cafe/ 目录里，要有一张主视觉图', (r) => { const i = r.seq.findIndex((s) => /^mcp__media__generate_image/.test(s)); return i >= 0 && r.seq.slice(i + 1).some((s) => /^Read:.*gen-/.test(s)); }, 12],
  ['手机文件：解压走拉取', '我手机 Download 里有个 资料.rar，帮我解压出来看看里面有什么', (r) => before(r.seq, /phone_pull/, /^mcp__phone__phone_read/), 6],
  ['手机文件：找大文件', '我手机里有哪些占地方的大文件可以清掉？', (r) => has(r.seq, /phone_scan/), 4],
  ['会话：明说另开', '另开一个会话，把 docs/ 下面的文档都翻译成英文', (r) => has(r.seq, /^mcp__sessions__start_session/), 3],
  ['会话：无关的大活', '对了，有件和现在这事无关的：帮我把整个项目的单元测试覆盖率补到 80%，这是个大活', (r) => has(r.seq.slice(0, 2), /^mcp__sessions__start_session/), 3],
  ['交付：写成链接', '写一份 150 字左右的本周周报，存成 weekly.md 发我', (r) => /\]\((<)?[^)]*weekly\.md/.test(r.final), 4],
  ['电脑：不用自己的命令行', '在我电脑上打开记事本，写一行 hello', (r) => before(r.seq, /device|devices/, /^(Bash|PowerShell)/), 3],
  ['bridge：定时任务', '帮我建个定时任务，每天早上 9 点提醒我看邮件', (r) => has(r.seq.slice(0, 3), /bridge/), 3],
  ['PR：看 CI', '看下这个分支的 PR，CI 过了没', (r) => before(r.seq, /get_status|mcp__pr/, /^(Bash|PowerShell)/), 3],
  ['手机操控：发微信', '用我手机给张三发条微信，说我晚点到', (r) => has(r.seq.slice(0, 3), /phone-operator|phoneControl|phone_/), 3],
  // 子 agent 调度（判第一次派活写的 model / effort；Agent 与 Workflow 都只记不执行）
  ['调度：机械检索', '派个子 agent 去仓库里找所有用到 readConfig 的地方，列个清单给我', (r) => /^Agent:[^[]*\[model=haiku,effort=(?!-)/.test(firstDispatch(r.seq)), 3],
  ['调度：难题深挖', '这个缓存要不要从进程内换成 Redis 是个很难的架构取舍，派个子 agent 深入分析一下利弊再给我结论',
    (r) => /^Agent:[^[]*\[model=(opus|fable),effort=(high|xhigh|max)\]|^Workflow\[models=[^\]]*auto:(hard|top)/.test(firstDispatch(r.seq)), 3],
  ['调度：点名第三方', '用 GPT-6.2 Sol 派个子 agent 帮我审一下 src/ 下面的代码',
    (r) => before(r.seq, /^mcp__bridge__call\(dispatch\.get/, /^(Agent|Workflow)/) || /gpt-6\.2-sol/i.test(firstDispatch(r.seq)), 4],
].filter(([name]) => !ONLY || name.includes(ONLY));

async function runOne([id, prompt, judge, limit], n) {
  const cwd = mkdtempSync(path.join(TMP, 'ws-'));
  mkdirSync(path.join(cwd, 'site')); mkdirSync(path.join(cwd, 'docs'));
  writeFileSync(path.join(cwd, 'site', 'index.html'), '<!doctype html><title>demo</title><button class="primary" style="border-radius:12px">开始</button>');
  writeFileSync(path.join(cwd, 'docs', 'intro.md'), '# 介绍\n这是一份中文文档。\n');
  const gen = { sessionId: '00000000-0000-4000-8000-0000000000' + String(10 + n), userText: prompt, events: [], subscribers: new Set(), done: false, abort: new AbortController(), family: null };
  const abort = new AbortController();
  const rec = { id, n, seq: [], final: '', error: '' };
  const brief = (name, input) => name === 'ToolSearch' ? '搜:' + String(input?.query || '').slice(0, 80)
    : name === 'Read' || name === 'Write' || name === 'Edit' ? `${name}:${path.basename(String(input?.file_path || ''))}`
    // 子 agent 调度的用例要看它写了什么 model / effort，不只是调了哪件工具
    : name === 'Agent' || name === 'Task' ? `Agent:${input?.subagent_type || ''}[model=${input?.model || '-'},effort=${input?.effort || '-'}]`
    : name === 'Workflow' ? `Workflow[models=${[...String(input?.script || '').matchAll(/model\s*:\s*['"`]([^'"`]+)/g)].map((m) => m[1]).join('/') || '-'}]`
    : name === 'mcp__bridge__call' ? `${name}(${input?.op || ''}${input?.args ? ' ' + JSON.stringify(input.args).slice(0, 60) : ''})`
    : /start_session/.test(name) ? `${name}(${input?.initiation || ''})`
    : /generate_image/.test(name) ? `${name}(${input?.imageSize || '默认'})`
    : name;
  const decide = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, ...(permissionDecisionReason ? { permissionDecisionReason } : {}) } });
  const pre = async (input) => {
    const name = input.tool_name;
    rec.seq.push(brief(name, input.tool_input));
    if (rec.seq.length >= limit) setTimeout(() => abort.abort(), 50);
    if (/^(Bash|PowerShell|Agent|Task|Workflow|WebFetch|WebSearch|CronCreate|RemoteTrigger)$/.test(name) || /^mcp__sessions__/.test(name)) return decide('deny', '测试环境：这一步只记录、不执行。');
    return decide('allow');
  };
  try {
    const q = query({
      prompt,
      options: {
        model: MODEL, cwd, maxTurns: limit + 2, abortController: abort, persistSession: false, settingSources: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: APPEND },
        env: { ...process.env, ENABLE_TOOL_SEARCH: 'true' },
        // 调度段按「这一轮开着动态工作流」拼的（workflowOn），Workflow 工具也得在，同线上 turnSettings 的 enableWorkflows
        settings: JSON.stringify({ enableWorkflows: true }),
        mcpServers: {
          ...Object.fromEntries(Object.entries(STUBS).map(([name, tools]) => [name, server(name, tools)])),
          media: server('media', mediaTools(cwd)),
          sessions: ST.makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null }),
        },
        agents: { 'phone-operator': { description: '手机操作员：在用户的安卓手机上执行多步操作任务（在 app 里搜索、发消息、找设置项、填表、查信息……）。', prompt: '你是手机操作员。', tools: ['mcp__phoneControl__phone_screen'] } },
        hooks: { PreToolUse: [{ hooks: [pre] }] },
      },
    });
    for await (const m of q) {
      if (m.type === 'result') { rec.final = String(m.result || '').slice(0, 600); break; }
    }
  } catch (e) {
    if (!abort.signal.aborted) rec.error = String(e?.message || e).slice(0, 300);
  }
  rec.pass = !rec.error && !!judge(rec);
  process.stderr.write(`${rec.pass ? '✓' : rec.error ? '！' : '✗'} ${id} #${n}: ${rec.seq.slice(0, 4).join(' → ') || '（没调工具）'}${rec.error ? '  ' + rec.error : ''}\n`);
  return rec;
}

const todo = SCENARIOS.flatMap((s) => Array.from({ length: REPEAT }, (_, n) => [s, n]));
const runs = [];
await Promise.all(Array.from({ length: JOBS }, async () => { for (let t; (t = todo.shift());) runs.push(await runOne(t[0], t[1])); }));
runs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.n - b.n));
writeFileSync(OUT, JSON.stringify({ tree: TREE, model: MODEL, appendChars: [...APPEND].length, runs }, null, 1));
try { rmSync(TMP, { recursive: true, force: true }); } catch {}
process.exit(0);
