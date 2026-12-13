// 协调者（项目对话，runtime/project-mode.mjs）的只读命令白名单（2026-11-04）。
// 协调者不改文件、不跑命令，但得能核对讨论串的成果：看分支改动、提交记录、PR 与 CI。这里只放行 git / gh 的只读子命令，
// 别的一律拦下。挂在 claude.mjs 的 PreToolUse（Bash）上：钩子在权限模式之前生效，「绕过权限」档也拦得住；
// 协调者派出去的 worker（钩子输入带 agent_id）不经这里。
//
// 规则（宁可误拦，不可误放）：
//   ① 只能是一条简单命令：引号外不许 ; & | < > ` $ ( ) { } # * ? [ ] 和反斜杠（不能串联、管道、重定向、命令替换、
//      变量展开、通配——通配会把文件名展开成参数，比如一个叫 --output=x 的文件）；双引号里不许 $ ` \；任何地方不许换行。
//      Windows 路径写正斜杠，或放进单引号。
//   ② 第一个词必须是 git 或 gh（前缀环境变量、别的程序都不行）。
//   ③ git：全局选项只认 -C <目录> / --no-pager / -P / --no-optional-locks；子命令按白名单，
//      branch / tag / stash / worktree / remote / reflog 只认列出与查看（这几个里带 -- 一律拒）；--output（写文件）、-O（开编辑器）这类参数拦下。
//      放行时补 --no-optional-locks：git status 不去抢讨论串正在用的 index 锁。
//   ④ gh：只认 pr view/list/checks/diff/status、run list/view、issue view/list、repo view、release list/view、
//      workflow list/view；--web（开浏览器）、--watch（一直挂着）拦下；gh api 不给（能发写请求）。
//
// 选项判定（12-06 修第 4 期审查 A4：老代码只按全名判危险长选项，git grep '--open-files-in-p=touch x' 被放行并真的执行了命令）：
//   · 长选项：一个 -- 开头的参数，取 = 之前的部分，只要是任何一个危险长选项的前缀（至少 -- 加一个字符）就拒——git 的 parse-options
//     接受无歧义的前缀（gitcli「you can abbreviate long options」），这里不去猜 git 那边有没有歧义。唯一的例外是恰好等于某个正常选项
//     全名的（--text 是 --textconv 的前缀、--filter 是 --filters 的前缀）：git 先认全名，按全名算——但只在它确实是那个子命令的正式选项时
//     才豁免（12-06 第四轮：cat-file 没有 --text，git cat-file --text 就是 --textconv 的缩写，实跑执行了 textconv；blame 同样没有 --text）。
//     --text 只对 diff / show / log / diff-tree / diff-files / diff-index / grep / stash / reflog 豁免（实跑：补了 --no-textconv 之后再带
//     --text 不转换），--filter 只对 rev-list 豁免；别的子命令里两个都按缩写拒（GIT_SAFE_EXACT_BY_SUB）。
//   · 短选项：- 开头的一簇（-iO、-cw）逐个字母看，碰到危险字母就拒；碰到要带值的字母（-e 模式、-A3、-Rowner/repo）就停，后面粘着的是值。
//     「要带值的字母」按子命令分开（git grep 的 -l 不带值、git diff 的 -l<n> 带值），拿不准的字母一律当不带值、接着往下看（只会更严）。
//   · 扫全部参数，-- 这个词本身跳过、后面的照样判（12-06 第三轮：上一轮「-- 之后算位置参数」是回归——git 里要带值的选项会把紧跟的
//     -- 吃成自己的值，后面的照样当选项：git grep -e foo -e -- '--open-files-in-pager=…' 执行了命令，git log --decorate-refs --
//     --output=f 覆盖了已跟踪的文件；判定这边不知道每个选项带不带值）。代价：-- 之后恰好长得像危险选项的路径被误拒，接受。
//     切分不了（引号不配对、有展开字符）的整条拒。
//   · 要看值的：--diff-merges=remerge / r（= 与分开写都认）、--submodule=diff（见下）。
//   · --help（及它的缩写 --he / --hel）任何位置都拒（12-06 第四轮）：紧跟在子命令后面时 git 把它换成 git help <子命令>，本机缺省是网页
//     格式，走 git web--browse 开浏览器；配置写坏时（help.browser=evil、browser.evil.cmd=<命令>）执行任意命令（实跑建出了文件）。
//     看用法用 -h（只打印用法）。gh 的 --help 只打印文字，不管。
//   · git status 拒 --verbose（含缩写）与短选项簇里的 v（12-06 第四轮）：status -v 会出补丁、跑 textconv（实跑），status 不认 --no-textconv。
//   危险长选项的依据（git 2.54 的 git-diff / git-log / git-grep / git-cat-file / git-blame / git 文档，及 gh 2.x 的命令帮助）：
//     会写文件：--output（diff 系列、log、show）、--output-directory（format-patch，不在白名单里，列上兜底）；
//     会执行外部程序：--open-files-in-pager（grep，短选项 -O）、--ext-diff（外部 diff 驱动）、--textconv（textconv 过滤器）、
//       --filters（cat-file 的过滤器）、--show-signature（拉起 gpg）、--exec / --exec-path、--upload-pack / --receive-pack（拉起远端程序）；
//     能塞配置或改执行路径的全局选项：-c、--config-env、--exec-path、--paginate（全局选项本来就只认白名单那几个，这里在子命令参数里再列一遍）；
//     开编辑器：--edit（tag / branch 的说明编辑，branch / tag 另有白名单）；
//     跑合并驱动：--remerge-diff、--diff-merges=remerge|r（重新合并的差异，执行 merge.<驱动>.driver，实跑）；
//     子模块里的外部 diff：--submodule=diff（子模块里起的 git diff 不带 --no-ext-diff，实跑执行了子模块配置的 diff.external）；
//     --alternate-refs（rev-list / log：执行 core.alternateRefsCommand，实跑；不用 -c 把那项置空——空值会被当成命令交给 shell）。
//   git 的格式占位符 %G（%G?、%GS、%GK…）与 ref-filter 的 %(signature…) 会验签名、拉起 gpg：出现就拒。
//   gh：--web / -w（开浏览器）、--watch（一直挂着）；gh 用 pflag，不认长选项缩写，但同样按前缀拒（只会更严）。
//
// 仓库自己的配置（12-06 第二轮）：命令里塞不进配置，但被核对的仓库的 .git/config 里如果写了 core.fsmonitor、diff.external、
// diff.<驱动>.textconv，git status / diff / show / log -p / blame 照样会执行它们（本机 git 2.54 实跑过：都会建出文件）。
// 所以放行时改写命令：
//   · 子命令之前补 member-boundary.mjs 的 memberGitArgs（-c core.fsmonitor=false、core.hooksPath=空设备、gpg 那几个指到空设备、
//     log.showSignature=false、protocol.ext.allow=never、safe.bareRepository=explicit、core.sshCommand=ssh…，同一份清单）、
//     本文件的 READONLY_GIT_ARGS（传输一律 never——挡懒取执行 uploadpack；log.diffMerges=separate；diff.submodule=short）
//     和 --no-optional-locks（git status 不去抢讨论串正在用的 index 锁）；命令行的 -c 优先级最高，include.path 引进来的同名项也压得住。
//   · 会出补丁 / 做内容转换的子命令之后补 MEMBER_GIT_DIFF_FLAGS（--no-ext-diff --no-textconv）——按实跑定（GIT_PATCH_FLAGS）：
//     diff / show / log / diff-tree / diff-files / diff-index / blame 两个都补；grep 只认 --no-textconv；
//     stash 补在 list / show 之后；reflog 补在 show 之后（没写 show、也没有别的位置参数时补在 reflog 之后）；
//     status / cat-file 两个都不认，不补（status 靠 core.fsmonitor=false；cat-file 只有显式 --textconv / --filters 才转换，那两个本来就拒）。
//   · range-diff 拿掉：它内部的 diff 不听 --no-textconv（实跑：带了照样执行 textconv），关不掉就不放行。
//   · whatchanged 拿掉（12-06 第四轮）：被弃用的内建命令能被别名顶掉——alias.whatchanged = "!<命令> #" 时 git whatchanged 执行了别名，
//     末尾的 # 把补在后面的开关注释掉（实跑）。本机 git --list-cmds=deprecated 只有它和 pack-redundant；别的白名单子命令设别名不生效。
//   · git remote show <名字> 要加 -n：不加会连远端，远端是本地路径时执行仓库配置里的 remote.<名>.uploadpack（实跑建出了文件），
//     走 https 时还会调仓库配置里的凭据助手。
//   管不到的（没有总开关）：仓库自定义的 filter（.gitattributes + filter.<名>.clean / smudge，git status / diff 比较工作区文件时会跑）；
//   仓库配置自己把某个自定义传输标成 protocol.<名>.allow=always（我们只压得住列出的几种）。
//   挡懒取的代价：部分克隆（--filter=blob:none 之类）里缺的对象取不到——git log --oneline 照常，git log -p、git show HEAD:<路径>、
//   git diff --stat、git blame 报「transport 'file' not allowed」「could not fetch … from promisor remote」（实跑）。不改（PATCHED_NOTE 的原文被严格判定的测试逐字钉着，不在这一轮的范围里，没加）。
//   被核对的仓库如果被写坏了 .git/config，
//   只读查询仍可能执行其中的 filter——这套判定挡不了，防线在「写不进 .git」（见 member-boundary.mjs 的 gitInternalsViolation）。
//   这条防线以前还能被 --git-dir= / --work-tree= 绕过（手工拼一个普通目录当 git 目录，不碰 .git 也能让 git 读它的 config），
//   所以这两个全局选项拿掉了；-C <目录> 留着：指到裸仓库样的目录会因 safe.bareRepository=explicit 被拒（实跑确认）。
// harness 里有一份同口径的移植（harness/server/tools/readonly-shell.ts，dimensio 的项目对话协调者用）：清单、依据、改写规则两边要一起改。
// 与 harness 那份的差别：harness 在找不到 Git Bash 时用 PowerShell 跑命令，那份多一条「用 PowerShell 跑时只放行没有引号与特殊字符的命令」
// （powershellPlainReason，12-06 第五轮）；这里走 Claude Code 的 Bash 工具（Git Bash），没有这一条。

import { memberGitArgs, MEMBER_GIT_DIFF_FLAGS } from './member-boundary.mjs';

const UNQUOTED_BAD = new Set([';', '&', '|', '<', '>', '`', '$', '(', ')', '{', '}', '#', '*', '?', '[', ']', '\\']);

/**
 * 按 shell 规则拆词（只认成对的单 / 双引号）。不合规则返回 { error }。
 * 另给 raws：每个词在原命令里的原文（连引号）——改写命令时原样拼回去，引号与展开的语义一点不变。
 */
export function shellWords(cmd) {
  const s = String(cmd ?? '');
  if (/[\r\n\0]/.test(s)) return { error: '不能有换行' };
  const words = [];
  const raws = [];
  let cur = null, i = 0, from = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { if (cur !== null) { words.push(cur); raws.push(s.slice(from, i)); cur = null; } i++; continue; }
    if (cur === null) from = i;
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return { error: '单引号没有配对' };
      cur = (cur ?? '') + s.slice(i + 1, j); i = j + 1; continue;
    }
    if (c === '"') {
      const j = s.indexOf('"', i + 1);
      if (j < 0) return { error: '双引号没有配对' };
      const q = s.slice(i + 1, j);
      if (/[$`\\]/.test(q)) return { error: '双引号里不能有 $ ` \\（要原样的字符就用单引号）' };
      cur = (cur ?? '') + q; i = j + 1; continue;
    }
    if (UNQUOTED_BAD.has(c)) return { error: `引号外不能有「${c}」——只能是一条简单命令，不能串联、管道、重定向、展开或通配` };
    cur = (cur ?? '') + c; i++;
  }
  if (cur !== null) { words.push(cur); raws.push(s.slice(from)); }
  return { words, raws };
}

const GIT_READ = new Set([
  'status', 'log', 'show', 'diff', 'blame', 'shortlog', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'merge-base',
  'describe', 'grep', 'cat-file', 'cherry', 'show-ref', 'for-each-ref', 'diff-tree', 'diff-files', 'diff-index',
  'name-rev', 'branch', 'tag', 'stash', 'worktree', 'remote', 'reflog',
]);
// 带写副作用 / 会拉起别的程序的长选项（任何 git 子命令里都拦；依据见文件头）
export const GIT_BAD_LONG = Object.freeze([
  '--output', '--output-directory', '--open-files-in-pager', '--ext-diff', '--textconv', '--filters', '--show-signature',
  '--exec', '--exec-path', '--upload-pack', '--receive-pack', '--config-env', '--paginate', '--edit',
  // 12-06 第三轮：重新合并的差异会跑仓库配置里的 merge.<驱动>.driver（实跑：show --remerge-diff 建出了文件）
  '--remerge-diff',
  // 12-06 第四轮：执行 core.alternateRefsCommand（实跑：rev-list / log --alternate-refs 都建出了文件）
  '--alternate-refs',
]);
// 要看值才知道危不危险的长选项：--diff-merges=remerge / r（同 --remerge-diff；= 与分开写两种都认）、
// --submodule=diff（子模块里起的 git diff 不带 --no-ext-diff，实跑：执行了子模块配置里的 diff.external）
const GIT_BAD_VALUE = Object.freeze([
  { name: '--diff-merges', bad: /^(?:remerge|r)$/i, separate: true },
  { name: '--submodule', bad: /^diff$/i, separate: false },
]);
// 恰好是某个危险长选项前缀的正常选项全名：git 先认全名（--text = 二进制按文本，--filter = rev-list 的对象过滤）——只在它确实是那个
// 子命令的正式选项时豁免（cat-file / blame 没有 --text，那里它就是 --textconv 的缩写；2.50 之前的 cat-file --filter 是 --filters 的缩写）。
// 拿不准的子命令不豁免（shortlog / rev-list 也认 --text，但用不着，不放）
const TEXT_SUBS = ['diff', 'show', 'log', 'diff-tree', 'diff-files', 'diff-index', 'grep', 'stash', 'reflog'];
export const GIT_SAFE_EXACT_BY_SUB = Object.freeze(Object.fromEntries([
  ...TEXT_SUBS.map((k) => [k, new Set(['--text'])]),
  ['rev-list', new Set(['--filter'])],
]));
// git status 的 --verbose：出补丁、跑 textconv，status 不认 --no-textconv
const STATUS_BAD_LONG = Object.freeze(['--verbose']);
// 危险短选项：-O（grep 是开分页器 / 指定的程序；diff 是 orderfile，无害，但老代码就拦，照拦）
const GIT_BAD_SHORT = new Set(['O']);
// 要带值的短选项（后面粘着的是值，不再当选项看）：按子命令分（拿不准的不列，按不带值往下看——只会更严）
const GIT_VALUE_SHORT = {
  grep: new Set(['e', 'f', 'A', 'B', 'C', 'm']),
  // log / show / diff 系列：-n<数>、-S / -G <字符串>、-L <范围>、-U / -M / -C / -B / -l <数>、-X <参数>
  diff: new Set(['n', 'S', 'G', 'L', 'U', 'M', 'C', 'B', 'l', 'X']),
};
const GH_BAD_LONG = Object.freeze(['--web', '--watch']);
const GH_BAD_SHORT = new Set(['w']);
// gh 查看类命令里只在这几个字母上带值（-R 仓库、-q jq、-t 模板、-L 条数、-S 搜索、-A 作者、-B / -H 分支、-j 任务）；
// -s / -a / -l / -b / -c 这些在不同子命令里有的带值、有的是开关，不列（按开关往下看，只会更严）
const GH_VALUE_SHORT = new Set(['R', 'q', 't', 'L', 'S', 'A', 'B', 'H', 'j']);

/** 长选项是不是某个危险长选项（或它的缩写）。arg 以 -- 开头。 */
function badLong(arg, list, safeExact = null) {
  const name = arg.split('=')[0];
  if (name.length < 3) return false;
  if (safeExact && safeExact.has(name)) return false;
  return list.some((d) => d.startsWith(name));
}
/** 短选项簇里有没有危险字母（碰到带值的字母就停）。arg 以单个 - 开头。 */
function badShortCluster(arg, bad, value) {
  for (const ch of arg.slice(1)) {
    if (bad.has(ch)) return true;
    if (value && value.has(ch)) return false;
  }
  return false;
}
/** 要看值的长选项（GIT_BAD_VALUE）：arg 的名字是它（或缩写）、值危险 → true。next = 紧跟的那个词（分开写的值）。 */
function badValued(arg, next, values) {
  const eq = arg.indexOf('=');
  const name = eq < 0 ? arg : arg.slice(0, eq);
  if (name.length < 3) return false;
  for (const v of values) {
    if (!v.name.startsWith(name)) continue;
    if (eq >= 0) { if (v.bad.test(arg.slice(eq + 1))) return true; continue; }
    if (v.separate && typeof next === 'string' && v.bad.test(next)) return true;
  }
  return false;
}
/**
 * 一组参数里第一个危险的（没有 → ''）。opts = { long, safeExact, short, value, values }。
 * 扫【全部】参数：-- 这个词本身跳过，它后面的照样判（12-06 第三轮：git 里要带值的选项会把紧跟的 -- 吃成自己的值，后面的照样当选项
 * 解析——git grep -e foo -e -- '--open-files-in-pager=…'、git log --decorate-refs -- --output=f 都实跑执行了；判定这边不知道每个
 * 选项带不带值，所以不能在 -- 处停）。代价是 -- 之后恰好长得像危险选项的路径会被误拒，接受。
 */
function firstBadOpt(args, { long, safeExact = null, short, value = null, values = null }) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') continue;
    if (a.startsWith('--')) {
      if (badLong(a, long, safeExact)) return a;
      if (values && badValued(a, args[i + 1], values)) return a;
      continue;
    }
    if (a.startsWith('-') && a.length > 1 && badShortCluster(a, short, value)) return a;
  }
  return '';
}
// 格式里会验签名、拉起 gpg 的占位符：log 系列的 %G（%G?、%GS、%GK…），ref-filter（branch / tag / for-each-ref）的 %(signature…)
const SIG_FAMILY = new Set(['log', 'show', 'diff', 'diff-tree', 'diff-files', 'diff-index', 'shortlog', 'reflog', 'stash', 'blame', 'cat-file', 'rev-list', 'for-each-ref', 'branch', 'tag']);
const SIG_FORMAT = /%G|%\(signature/;
// branch / tag 的列出模式：只认这些参数；有位置参数时必须带一个列出类参数（否则 git branch foo = 新建分支）
export const BRANCH_OPTS = /^(-a|--all|-r|--remotes|-v|-vv|--verbose|-l|--list|--show-current|--merged|--no-merged|--contains|--no-contains|--points-at|--sort=.+|--format=.+|--column|--no-column|--color|--color=(?:always|never|auto)|--no-color|--abbrev=\d+|--omit-empty|-i|--ignore-case|-n\d*)$/;
export const LIST_MODE = new Set(['-l', '--list', '--merged', '--no-merged', '--contains', '--no-contains', '--points-at']);
// 这几个子命令只放行列出 / 查看，用不着 --；带了 -- 一律拒（-- 不是可靠的分界，见 firstBadOpt）
const NO_DASHDASH = new Set(['branch', 'tag', 'stash', 'worktree', 'remote', 'reflog']);

// --help 与它的缩写（--he、--hel；--h 太短、git 那边有歧义，一并拒），带不带 =值 都算；--help-all 同样
const isHelpArg = (a) => {
  if (!a.startsWith('--')) return false;
  const name = a.split('=')[0];
  return name.length >= 3 && ('--help'.startsWith(name) || '--help-all'.startsWith(name));
};
// status 的短选项簇里有没有 v（-u 带值、粘着写：-uno，碰到 u 就停）
const statusShortVerbose = (a) => {
  for (const ch of a.slice(1)) { if (ch === 'v') return true; if (ch === 'u') return false; }
  return false;
};

/** git 子命令参数里第一个危险的（没有 → ''）：危险选项（含缩写、要看值的）、签名占位符。三份判定（这里、harness 的两份）同一口径。 */
export function gitDangerArg(sub, args) {
  const help = args.find(isHelpArg);
  if (help) return `参数 ${help} 不放行：git 会把它换成 git help <子命令>、去开浏览器（配置能指定开浏览器用的命令）。看用法写成 git ${sub} -h`;
  if (sub === 'status') {
    const v = args.find((a) => a !== '--' && (a.startsWith('--') ? badLong(a, STATUS_BAD_LONG) : /^-[^-]/.test(a) && statusShortVerbose(a)));
    if (v) return `git status 的 ${v} 会出补丁、跑仓库配置里的 textconv（status 关不掉）：要看改动用 git diff / git diff --cached`;
  }
  const bad = firstBadOpt(args, { long: GIT_BAD_LONG, safeExact: Object.hasOwn(GIT_SAFE_EXACT_BY_SUB, sub) ? GIT_SAFE_EXACT_BY_SUB[sub] : null, short: GIT_BAD_SHORT, value: sub === 'grep' ? GIT_VALUE_SHORT.grep : GIT_VALUE_SHORT.diff, values: GIT_BAD_VALUE });
  if (bad) return `参数 ${bad} 会写文件或拉起别的程序（缩写的写法同样拦${/^--(?:text|filter)(?:=|$)/.test(bad) ? `；git ${sub} 没有 ${bad.split('=')[0]} 这个选项，它是 --textconv / --filters 的缩写` : ''}）`;
  if (SIG_FAMILY.has(sub) && args.some((a) => SIG_FORMAT.test(a))) return '格式里的 %G / %(signature) 占位符会验签名、拉起 gpg';
  return '';
}

/**
 * 只放行列出 / 查看的那几个子命令的参数判定（三份同口径；全部参数都看，-- 一律拒）。不归它管的子命令回 ''。
 * branch / tag：每一个以 - 开头的参数都要在白名单里；有位置参数必须带列出类参数。
 * remote：列出（可带 -v）、show（不带名字）、show -n <名字…>（-n 紧跟在 show 后面）、get-url [--push] [--all] <名字>。
 * reflog：子命令是第一个不以 - 开头的词，只认 show / exists（没有就是 show）。
 */
export function gitListOnlyVerdict(sub, args) {
  if (!NO_DASHDASH.has(sub)) return '';
  if (args.includes('--')) return `git ${sub} 里不能带 --（只放行列出 / 查看，用不着它；git 里带值的选项会把 -- 吃掉，后面的照样当选项）`;
  const pos = args.filter((a) => !a.startsWith('-'));
  if (sub === 'branch' || sub === 'tag') {
    const off = args.find((a) => a.startsWith('-') && !BRANCH_OPTS.test(a));
    if (off) return `git ${sub} ${off} 会改动分支 / 标签，只放行列出（排序、格式写成 --sort=…、--format=…）`;
    if (pos.length && !args.some((a) => LIST_MODE.has(a))) return `git ${sub} 带名字是新建，只放行列出（要按名字筛就加 --list）`;
    return '';
  }
  if (sub === 'stash') return ['list', 'show'].includes(args[0]) ? '' : 'git stash 只放行 list / show';
  if (sub === 'worktree') return args[0] === 'list' ? '' : 'git worktree 只放行 list';
  if (sub === 'remote') {
    if (!args.length || args.every((a) => a === '-v' || a === '--verbose')) return '';
    if (args[0] === 'show') {
      if (args.length === 1) return '';
      if (args[1] !== '-n' || args.length < 3 || args.slice(2).some((a) => a.startsWith('-'))) {
        return 'git remote show <名字> 要写成 git remote show -n <名字>（-n 紧跟在 show 后面、名字不以 - 开头；不加 -n 会连远端，执行仓库配置里的 uploadpack / 凭据助手）';
      }
      return '';
    }
    if (args[0] === 'get-url') {
      const rest = args.slice(1);
      if (!rest.some((a) => !a.startsWith('-')) || rest.some((a) => a.startsWith('-') && a !== '--push' && a !== '--all')) return 'git remote get-url 只放行 [--push] [--all] <名字>';
      return '';
    }
    return 'git remote 只放行列出 / show -n <名字> / get-url';
  }
  if (sub === 'reflog') {
    if (!pos.length || pos[0] === 'show' || pos[0] === 'exists') return '';
    return `git reflog 的子命令是第一个不以 - 开头的词（这里是「${pos[0]}」），只放行查看：看前几条写成 git reflog show -n 5，看某个引用写成 git reflog show main`;
  }
  return '';
}

function gitVerdict(w) {
  let i = 1;
  // 全局选项：只认 -C <目录> 与几个只改输出的。--git-dir / --work-tree 拿掉了（12-06 第三轮：手工拼一个普通目录当 git 目录，
  // 就能执行那个目录的 config 里的 filter，根本不用碰 .git）；-C 指到裸仓库样的目录不会被当成仓库（改写时补的 safe.bareRepository=explicit，实跑确认）
  while (i < w.length && w[i].startsWith('-')) {
    const o = w[i];
    if (o === '-C') { if (i + 1 >= w.length) return '-C 后面要跟目录'; i += 2; continue; }
    if (o === '--no-pager' || o === '-P' || o === '--no-optional-locks') { i++; continue; }
    return `git 的全局选项 ${o} 不放行（-c、--git-dir、--work-tree、--exec-path、--paginate 这类能换仓库、改配置或拉起别的程序；换目录用 -C <目录>）`;
  }
  const sub = w[i];
  if (!sub) return '缺子命令';
  if (!GIT_READ.has(sub)) return `git ${sub} 不是只读子命令`;
  const args = w.slice(i + 1);
  return gitDangerArg(sub, args) || gitListOnlyVerdict(sub, args);
}

// 改写：子命令之前补关掉外部程序的配置，会出补丁 / 做内容转换的子命令之后补开关（依据与实跑结果见文件头）
// 只读查询另补的配置（不进 member-boundary.mjs 的 memberGitArgs——成员自己的 git 也用那一份，这几项只对只读查询成立）：
//   · 传输一律不许（git 自带的几种全列上，含 ftp / ftps；懒取：仓库配置把远端标成 promisor 后，cat-file / show / log 一个不存在的对象会去取，执行 remote.<名>.uploadpack；
//     实跑：补了这几项就报「transport 'file' not allowed」、不再执行，仓库配置写了 protocol.file.allow=always 也压得住——命令行的 -c
//     优先，懒取起的子进程经 GIT_CONFIG_PARAMETERS 继承）。不用 --no-lazy-fetch：老版本 git 不认，会让整条查询失败；
//   · log.diffMerges=separate：配置写成 remerge 时 git log -m / show -m 会跑 merge.<驱动>.driver（实跑），补了就不跑；
//   · diff.submodule=short：配置写成 diff 时，子模块里起的 git diff 不带 --no-ext-diff（实跑执行了子模块配置的 diff.external）。
export const READONLY_GIT_ARGS = Object.freeze([
  ...['allow', 'file.allow', 'git.allow', 'ssh.allow', 'http.allow', 'https.allow', 'ftp.allow', 'ftps.allow'].flatMap((k) => ['-c', `protocol.${k}=never`]),
  '-c', 'log.diffMerges=separate',
  '-c', 'diff.submodule=short',
]);
const BOTH = MEMBER_GIT_DIFF_FLAGS;
export const GIT_PATCH_FLAGS = Object.freeze({
  diff: BOTH, show: BOTH, log: BOTH, 'diff-tree': BOTH, 'diff-files': BOTH, 'diff-index': BOTH, blame: BOTH,
  stash: BOTH, reflog: BOTH, grep: Object.freeze(['--no-textconv']),
});
function rewriteGit(words, raws) {
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += words[i] === '-C' ? 2 : 1;
  const sub = words[i];
  let at = i;
  let flags = GIT_PATCH_FLAGS[sub] || null;
  if (sub === 'stash') at = i + 1;                       // list / show 之后（判定已保证有）
  if (sub === 'reflog') {
    const k = words.indexOf('show', i + 1);
    if (k > 0) at = k;
    else if (words.slice(i + 1).some((a) => !a.startsWith('-'))) flags = null;   // reflog exists <引用>：不出补丁
  }
  const head = ['git', ...memberGitArgs, ...READONLY_GIT_ARGS, ...(words.includes('--no-optional-locks') ? [] : ['--no-optional-locks'])];
  return [...head, ...raws.slice(1, at + 1), ...(flags || []), ...raws.slice(at + 1)].join(' ');
}

const GH_READ = { pr: ['view', 'list', 'checks', 'diff', 'status'], run: ['list', 'view'], issue: ['view', 'list'], repo: ['view'], release: ['list', 'view'], workflow: ['list', 'view'] };
function ghVerdict(w) {
  const grp = w[1], sub = w[2];
  if (!grp || !GH_READ[grp]) return `gh${grp ? ' ' + grp : ''} 不放行（只认 pr / run / issue / repo / release / workflow 的查看类命令）`;
  if (!GH_READ[grp].includes(sub)) return `gh ${grp} ${sub || ''} 不是查看类命令（gh ${grp} 只放行 ${GH_READ[grp].join(' / ')}）`;
  const bad = firstBadOpt(w.slice(3), { long: GH_BAD_LONG, short: GH_BAD_SHORT, value: GH_VALUE_SHORT });
  // gh run list -w <工作流> 是按工作流筛，但 -w 在 gh 别的子命令里是开浏览器：不放宽，告诉它换长写法
  if (bad && grp === 'run' && sub === 'list' && /^-[^-]*w/.test(bad)) return `参数 ${bad} 不放行（-w 在 gh 别的命令里是开浏览器）：按工作流筛写成 gh run list --workflow <名>`;
  if (bad) return `参数 ${bad} 会开浏览器或一直挂着（缩写、合并写法同样拦）`;
  return '';
}

/**
 * 这条命令能不能给协调者跑。返回 { ok:true, command, patched? } 或 { ok:false, reason }。
 * git 的放行命令是改写过的（子命令前补关掉外部程序的配置与 --no-optional-locks，出补丁的子命令后补 --no-ext-diff / --no-textconv），
 * patched = true；gh 原样。
 */
export function readonlyCommandVerdict(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd) return { ok: false, reason: '命令是空的' };
  const { words, raws, error } = shellWords(cmd);
  if (error) return { ok: false, reason: error };
  const prog = words[0];
  if (prog === 'git') {
    const why = gitVerdict(words);
    if (why) return { ok: false, reason: why };
    return { ok: true, command: rewriteGit(words, raws), patched: true };
  }
  if (prog === 'gh') {
    const why = ghVerdict(words);
    return why ? { ok: false, reason: why } : { ok: true, command: cmd };
  }
  return { ok: false, reason: `只放行 git / gh 的只读查询，${prog} 不行` };
}

/**
 * PreToolUse（matcher Bash）钩子：协调者自己的 Bash 只放行只读查询；它派出去的 worker（agent_id 有值）照常。
 * 放行的直接 allow（只读查询不弹审批卡），git 补成 --no-optional-locks，不许挂后台。
 */
export function makeCoordinatorShellHook() {
  return async (input) => {
    if (!input || input.agent_id || input.tool_name !== 'Bash') return { continue: true };
    const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
    const v = readonlyCommandVerdict(ti.command);
    if (!v.ok) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `这条命令没跑：${v.reason}。${READONLY_DENY_HINT}` } };
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: v.patched ? `协调者的只读查询（${PATCHED_NOTE}）` : '协调者的只读查询', updatedInput: { ...ti, command: v.command, run_in_background: false } } };
  };
}

// 放行的 git 命令改写过：回显里多出一长串 -c 与开关，提示里说一句是怎么回事
export const PATCHED_NOTE = 'bridge 给这条 git 命令补了几个关掉外部程序的开关（fsmonitor、外部 diff、textconv、签名程序），输出照常';
export const READONLY_DENY_HINT = '协调者的 Bash 只能跑只读的 git / gh 查询（git status / log / diff / show / branch / blame…，gh pr view / checks / diff、gh run view…），一次一条简单命令，不带管道、重定向和通配。要改文件、跑测试、提交推送，开讨论串去做。';
