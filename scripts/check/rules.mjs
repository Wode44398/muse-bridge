// 检查表：哪类路径触发哪项检查。新增检查只往这里加一行，plan.mjs 不认识具体检查。
//
// 每行的字段：
//   id / title     标识与显示名
//   tier           quick = 默认档（按改动挑着跑，目标两分钟内）；slow = 改到了也只在 --full 跑，默认档里列为「没跑」
//   full           --full 时不看改动、一律跑（全量项与便宜的整体检查）
//   include / exclude   仓库相对路径的通配（见 glob.mjs）；externalDemo = 仓库外的样稿目录
//   kind           files = 把命中的文件交给一条命令；once = 命中任意一个就跑一次；tests = 交给 plan.mjs 找相关单测
//   command(files, ctx)  返回 { argv, cwd?, env?, repro? } 或其数组；argv[0] 写 'node' 即当前 node；'{tmp}' 由 runner 换成本项专用的临时目录
//   judge(result)  可选：退出码之外的判定（i18n-check 对 LEFTOVER 不置非零退出码，这里补上）
//   timeoutMin     超时分钟数，超时整棵进程树结束、记为失败
//   exclusive      要开无头浏览器：不和别的检查同时跑，排在最后一个一个跑
//
// 改 AGENTS.md「演出台」一节列的宿主文件时，同步改 STAGE_HOSTS（rules.test.mjs 会对照那一节）。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CODE = '{mjs,cjs,js,ts,svelte,json}';

// 演出台依赖形状的宿主代码（AGENTS.md「演出台」一节）
export const STAGE_HOSTS = [
  'src/agents/claude.mjs',
  'src/agents/claude/frames.mjs',
  'src/agents/claude/task-events.mjs',
  'src/agents/claude/permission.mjs',
  'src/routes/sessions/history-parse.mjs',
  'src/runtime/session-list.mjs',
  'src/runtime/session-titles.mjs',
  'src/runtime/session-library.mjs',
  'src/claude-projects.mjs',
  'src/runtime/host-timer.mjs',
  'src/mcp/session-tools.mjs',
  'src/runtime/session-family/**',
  'src/runtime/claude-providers.mjs',
  'src/runtime/sse.mjs',
  'src/runtime/session-watch.mjs',
  'web/src/lib/sse.js',
  'src/stage/**',
  'scripts/stage/**',
];

// 单测按测试文件所在位置分给不同的跑法。顺序即匹配优先级。
export const TEST_RUNNERS = [
  {
    id: 'server', title: '单测·服务端与扩展',
    include: ['src/**/*.test.mjs', 'modules/**/*.test.mjs'],
    // 扩展的测试要先装 @bridge/core 解析钩子（AGENTS.md「功能扩展」）
    argv: (files) => ['node', '--import', './src/modules/register.mjs', '--test', '--test-concurrency=4', ...files],
  },
  {
    id: 'web', title: '单测·前端',
    include: ['web/src/**/*.test.{js,mjs}', 'web/scripts/**/*.test.{js,mjs}', 'web/demokit/**/*.test.{js,mjs}'],
    argv: (files) => ['node', '--test', '--test-concurrency=4', ...files],
  },
  {
    id: 'harness', title: '单测·dimensio',
    include: ['harness/server/**/*.test.ts'],
    cwd: 'harness',
    // 同 harness/package.json 的 test：test-setup 把数据目录改道到临时根，test-global 收尾核对受控文件没被改
    argv: (files) => ['node', '--import', './server/test-setup.ts', '--test-global-setup=./server/test-global.ts',
      '--test-timeout=120000', '--test', '--test-concurrency=4', ...files.map((f) => f.replace(/^harness\//, ''))],
  },
  {
    id: 'scripts', title: '单测·脚本',
    include: ['scripts/**/*.test.mjs'],
    argv: (files) => ['node', '--test', '--test-concurrency=4', ...files],
  },
];

// i18n-check 的结尾统计行：「文件 N｜已包裹键 N｜LEFTOVER N｜MISSING N｜…」
export function i18nCounts(out) {
  const counts = {};
  const line = String(out).split(/\r?\n/).reverse().find((l) => /LEFTOVER \d+/.test(l)) || '';
  for (const m of line.matchAll(/([A-Z]+) (\d+)/g)) counts[m[1]] = Number(m[2]);
  return counts;
}

// AGENTS.md：LEFTOVER / MISSING / SHADOW 必须为 0。DICT 里的「同键跨文件译法冲突」是全字典扫的，和这次改的文件未必有关，只提醒。
function judgeI18n({ code, out }) {
  const c = i18nCounts(out);
  if (!('LEFTOVER' in c)) return { ok: false, note: '没读到 i18n-check 的统计行' };
  const bad = ['LEFTOVER', 'MISSING', 'SHADOW', 'PARSE'].filter((k) => c[k] > 0);
  const remind = ['DICT', 'DYNAMIC'].filter((k) => c[k] > 0).map((k) => `${k} ${c[k]}`);
  if (bad.length) return { ok: false, note: bad.map((k) => `${k} ${c[k]}`).join('，') };
  if (code !== 0 && !(c.DICT > 0)) return { ok: false, note: `退出码 ${code}` };
  return { ok: true, note: remind.length ? `提醒：${remind.join('，')}（全字典的既有问题，不算这次的失败）` : '' };
}

// 字典改动：只有点名到这次改过的字典文件的 DICT 才算失败
function judgeDict({ out, files }) {
  const lines = String(out).split(/\r?\n/).filter((l) => l.startsWith('DICT'));
  const norm = (s) => s.replace(/\\/g, '/');
  const mine = lines.filter((l) => files.some((f) => norm(l).includes(f)));
  if (mine.length) return { ok: false, note: `改过的字典里有 ${mine.length} 处冲突或占位符问题` };
  return { ok: true, note: lines.length ? `提醒：其他字典文件有 ${lines.length} 处既有问题` : '' };
}

function judgeBuild({ code, tmp }) {
  if (code !== 0) return { ok: false, note: `退出码 ${code}` };
  try {
    const rep = JSON.parse(readFileSync(join(tmp, 'bridge-modules.json'), 'utf8'));
    const n = Object.values(rep.leaks || {}).reduce((a, v) => a + v.length, 0);
    return n ? { ok: false, note: `核心包里混进 ${n} 个扩展源码（bridge-modules.json 的 leaks）` } : { ok: true, note: '' };
  } catch (e) {
    return { ok: false, note: '没读到构建产物里的 bridge-modules.json：' + e.message };
  }
}

// 指纹脚本在退出码 0 时也可能提醒「别的旧设置文件对不上」，把那一行带到汇总里
const judgeSettings = ({ code, out }) => ({ ok: code === 0, note: code === 0 ? (/^提醒：.*$/m.exec(String(out)) || [''])[0].trim() : `退出码 ${code}` });

export const RULES = [
  {
    id: 'fleet-managed', title: '托管实例的启动配置与平台接口', tier: 'quick', kind: 'once',
    include: ['src/config/fleet*.mjs', 'src/routes/fleet*.mjs', 'src/routes/fleet/**', 'src/runtime/fleet*.mjs', 'src/fleet-managed.test.mjs'],
    command: () => ({ argv: ['node', '--import', './src/modules/register.mjs', '--test', 'src/fleet-*.test.mjs'] }),
  },
  {
    id: 'syntax', title: '语法检查', tier: 'quick', kind: 'files',
    include: ['**/*.{mjs,cjs,js}'],
    exclude: ['**/node_modules/**', '**/dist/**', 'public/**', 'web/src/visuals/**', '**/*.min.js', 'memory-mirror/**',
      'android/**', 'harness/android/**', '.*/**', 'scratch/**'],
    command: (files) => ({ argv: ['node', 'scripts/check/syntax.mjs', ...files] }),
  },
  {
    id: 'names', title: '用了没引入的名字', tier: 'quick', kind: 'files', full: true,
    include: ['{src,modules,scripts,web,fleet}/**/*.{mjs,cjs,js,svelte}', 'harness/web/src/**/*.{js,svelte}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/public/**', '**/visuals/**', '**/*.min.js'],
    command: (files, { full } = {}) => ({ argv: ['node', 'scripts/check/names.mjs', ...(full ? ['--all'] : files)] }),
  },
  {
    id: 'i18n', title: '界面多语言', tier: 'quick', kind: 'files',
    include: ['web/src/**/*.{svelte,js,mjs,ts}', 'harness/web/src/**/*.{svelte,js,ts}'],
    exclude: ['**/*.test.*', 'web/src/visuals/**', '**/i18n/en/**'],
    // --compile：顺带用 svelte 编译器编一遍，语法与 rune 错误在这里就报出来
    command: (files) => ({ argv: ['node', 'web/scripts/i18n-check.mjs', '--compile', ...files] }),
    judge: judgeI18n,
  },
  {
    id: 'i18n-dict', title: '英文字典', tier: 'quick', kind: 'files', full: true,
    include: ['web/src/i18n/en/**', 'harness/web/src/i18n/en/**'],
    command: () => ({ argv: ['node', 'web/scripts/i18n-check.mjs', '--dict'] }),
    judge: judgeDict,
  },
  {
    id: 'stage-anchors', title: '演出台锚点', tier: 'quick', kind: 'once', full: true,
    include: ['web/src/**/*.{svelte,js}', 'src/stage/anchors.json'],
    exclude: ['**/*.test.*'],
    command: () => ({ argv: ['node', '--test', 'src/stage/anchors.test.mjs'] }),
  },
  {
    id: 'unit', title: '相关单测', tier: 'quick', kind: 'tests',
    include: [`{src,modules,scripts,web/src,web/scripts,web/demokit,harness/server}/**/*.${CODE}`],
    exclude: ['**/node_modules/**', 'web/src/visuals/**'],
  },
  {
    id: 'look', title: '多孔桥控件：依赖边界、渲染与标题字体', tier: 'quick', kind: 'once', full: true,
    // 平台前端没有主应用，look/ 引到主应用状态那边就起不来；它引的几份共用文件也算。字体查的是用这套标题字的界面有没有漏字
    include: ['web/src/look/**', 'web/src/{settings,fleet}/**', 'web/scripts/look-font/**', 'web/src/lib/{motion,fadeOverflow,settingsIcons,i18n,distro}.js', 'web/src/i18n/en/look.js', 'web/src/app-main.js'],
    command: () => [
      { argv: ['node', '--test', 'web/src/look/*.test.js', 'web/scripts/look-font/*.test.mjs'] },
      { argv: ['node', 'web/scripts/look-font/chars.mjs'] },
    ],
  },
  {
    id: 'settings', title: '设置清单、类型与旧文件指纹', tier: 'quick', kind: 'once', full: true,
    // 三份注册表加减了键、旧设置页又被改了，都要在新设置里有交代。旧文件散在各处的共用面板也算，见 settings/parity/
    include: ['web/src/settings/**', 'src/config/{claude,studio}-settings.mjs', 'harness/server/prefs/**', 'src/plugins/catalog.mjs', 'web/src/i18n/ZH-STYLE.md', 'web/scripts/settings-*',
      'web/src/components/{settings,admin}/**', 'web/src/desktop/settings/**', 'web/src/lib/settings/**',
      'web/src/components/{claude/dispatch,studio/settings,modelhub,ext,pairing,usage}/**', 'web/src/components/{Settings,ClaudeResets,ClaudeCliStatus}.svelte'],
    exclude: ['web/src/components/**/*.test.*', 'web/src/desktop/**/*.test.*', 'web/src/lib/**/*.test.*'],
    // 只有这次改到的旧文件算失败：主目录里别的会话没提交的旧文件改动，不该让只改注册表或清单的人过不了。--full 看全部
    command: (files, { full } = {}) => [
      { argv: ['node', '--test', 'web/src/settings/**/*.test.js'] },
      { argv: ['node', 'harness/node_modules/typescript/bin/tsc', '-p', 'web/src/settings/jsconfig.json'] },
      { argv: ['node', 'web/scripts/settings-parity.mjs', ...(full ? [] : ['--changed', ...files.filter((f) => !f.startsWith('web/src/settings/'))])] },
    ],
    judge: judgeSettings,
  },
  {
    id: 'stage', title: '演出体检', tier: 'quick', kind: 'once', full: true,
    include: STAGE_HOSTS,
    // stage.test.mjs 起一台真实例逐帧演一遍标准剧本
    command: () => ({ argv: ['node', '--import', './src/modules/register.mjs', '--test', 'src/stage/*.test.mjs'] }),
    timeoutMin: 5,
  },
  {
    id: 'core-compat', title: '扩展与核心导出兼容', tier: 'quick', kind: 'once', full: true,
    include: ['src/**/*.mjs'],
    exclude: ['**/*.test.mjs'],
    // 脚本自己建的数据根不清理，这里给它一个随本项删掉的
    command: () => ({ argv: ['node', 'scripts/check-core-compat.mjs'], env: { BRIDGE_DATA_ROOT: '{tmp}' } }),
  },
  {
    id: 'sdk-contract', title: 'SDK 契约（静态）', tier: 'quick', kind: 'once', full: true,
    include: ['package.json', 'package-lock.json', 'src/runtime/sdk-contract.mjs', 'src/agents/claude/**'],
    command: () => ({ argv: ['node', 'scripts/sdk-contract.mjs'] }),
  },
  {
    id: 'hx-typecheck', title: 'dimensio 类型检查', tier: 'quick', kind: 'once', full: true,
    include: ['harness/server/**/*.ts', 'harness/evals/**/*.ts', 'harness/tsconfig.json'],
    command: () => ({ cwd: 'harness', argv: ['node', 'node_modules/typescript/bin/tsc', '--noEmit'] }),
  },
  {
    id: 'hx-svelte', title: 'dimensio 前端 svelte-check 基线', tier: 'quick', kind: 'once', full: true,
    include: ['harness/web/src/**'],
    command: () => ({ cwd: 'harness', argv: ['node', 'web/scripts/svelte-baseline.ts'] }),
  },
  {
    id: 'web-build', title: '前端构建（临时目录）', tier: 'quick', kind: 'once', full: true,
    include: ['web/src/**', 'harness/web/src/**', 'web/vite.config.js', 'web/package.json', 'web/index.html', 'web/quick.html',
      'web/scripts/module-chunks.mjs', 'web/scripts/pdfjs-assets.mjs'],
    exclude: ['**/*.test.*'],
    // BRIDGE_APK_OUT 让 vite 整份构建到临时目录（出 apk 用的改道），不碰正式服在用的 public/app
    command: () => ({ cwd: 'web', argv: ['node', 'node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn'], env: { BRIDGE_APK_OUT: '{tmp}' },
      repro: 'cd web && BRIDGE_APK_OUT="$(mktemp -d)" node node_modules/vite/bin/vite.js build' }),
    judge: judgeBuild,
    timeoutMin: 15,
  },
  {
    id: 'look-qa', title: '多孔桥控件：真浏览器里走一遍', tier: 'slow', kind: 'once', full: true,
    // 指针、键盘、触屏滚动、三种宽度的排版，服务端渲染看不出来的那些
    include: ['web/src/look/**', 'web/scripts/look-qa/**'],
    exclude: ['web/src/look/README.md', 'web/src/look/fonts/**', 'web/src/look/*.test.js'],
    exclusive: true,
    command: () => ({ argv: ['node', 'web/scripts/look-qa/run.mjs'] }),
    timeoutMin: 10,
  },
  {
    id: 'demokit-selftest', title: '样稿台判据自测', tier: 'slow', kind: 'once', full: true,
    include: ['web/demokit/**'],
    exclude: ['web/demokit/README.md'],
    exclusive: true,
    command: () => ({ argv: ['node', 'web/demokit/check/selftest.mjs'] }),
    timeoutMin: 20,
  },
  {
    id: 'demo-check', title: '样稿闪动检测', tier: 'quick', kind: 'files',
    externalDemo: true,
    exclusive: true,
    // 只看第一个设备、第一个版本；拷到临时目录再测，不改样稿目录里的 index.html 和 检测/
    command: (files, ctx) => [...new Set(files.map((f) => ctx.demoDirOf(f)))].map((dir) => ({
      argv: ['node', 'scripts/check/demo-check.mjs', dir, '{tmp}'],
    })),
    timeoutMin: 20,
  },
  // —— 以下只在 --full 跑：不看改动的全量项 ——
  {
    id: 'unit-all:server', title: '全量单测·服务端与扩展', tier: 'slow', kind: 'once', full: true, always: true, supersedes: 'server',
    command: (files, ctx) => ({ argv: TEST_RUNNERS[0].argv(ctx.testsOf('server')),
      repro: 'node --import ./src/modules/register.mjs --test --test-concurrency=4 $(find src modules -name "*.test.mjs")' }),
    tests: true,
    timeoutMin: 60,
  },
  {
    id: 'unit-all:web', title: '全量单测·前端', tier: 'slow', kind: 'once', full: true, always: true, supersedes: 'web',
    command: (files, ctx) => ({ argv: TEST_RUNNERS[1].argv(ctx.testsOf('web')),
      repro: 'node --test --test-concurrency=4 $(find web/src web/scripts web/demokit -name "*.test.js" -o -name "*.test.mjs" | grep -v node_modules)' }),
    tests: true,
    timeoutMin: 30,
  },
  {
    id: 'unit-all:harness', title: '全量单测·dimensio', tier: 'slow', kind: 'once', full: true, always: true, supersedes: 'harness',
    command: () => ({ cwd: 'harness', argv: TEST_RUNNERS[2].argv(['server/*.test.ts']) }),
    tests: true,
    timeoutMin: 40,
  },
  {
    id: 'unit-all:scripts', title: '全量单测·脚本', tier: 'slow', kind: 'once', full: true, always: true, supersedes: 'scripts',
    command: (files, ctx) => ({ argv: TEST_RUNNERS[3].argv(ctx.testsOf('scripts')) }),
    tests: true,
    timeoutMin: 10,
  },
  {
    id: 'i18n-all', title: '界面多语言（全量）', tier: 'slow', kind: 'once', full: true, always: true,
    command: () => ({ argv: ['node', 'web/scripts/i18n-check.mjs', '--summary'] }),
    judge: judgeI18nAll,
  },
];

// 全量 --summary 的统计行格式不同：「共 N 处未包裹，…｜MISSING N｜DYNAMIC N｜SHADOW N｜DICT N｜PARSE N」
function judgeI18nAll({ out }) {
  const line = String(out).split(/\r?\n/).reverse().find((l) => l.startsWith('共 ')) || '';
  const left = Number((line.match(/共 (\d+) 处未包裹/) || [])[1] ?? NaN);
  const c = {};
  for (const m of line.matchAll(/([A-Z]+) (\d+)/g)) c[m[1]] = Number(m[2]);
  if (Number.isNaN(left)) return { ok: false, note: '没读到 i18n-check 的统计行' };
  const bad = [left ? `LEFTOVER ${left}` : '', ...['MISSING', 'SHADOW', 'PARSE'].filter((k) => c[k] > 0).map((k) => `${k} ${c[k]}`)].filter(Boolean);
  return bad.length ? { ok: false, note: bad.join('，') } : { ok: true, note: c.DICT ? `提醒：DICT ${c.DICT}` : '' };
}
