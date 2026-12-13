// 项目对话的协调者（project-mode.ts）的只读命令白名单——判法移植自 bridge 的 src/runtime/readonly-shell.mjs（2026-11-04，12-06 两轮加固同步）。
// 协调者不改文件、不跑命令，但得能核对讨论串的成果：看分支改动、提交记录、PR 与 CI。这里只放行 git / gh 的只读子命令，
// 别的一律拦下。由 coordinatorBashTool 在执行前判定（工具层拦，权限档、allow 规则都放不开它）。
// 【两边要一起改】清单、依据、改写规则与 bridge 那份是同一份口径；改了哪边都要同步另一边，测试也是同一组用例。
//
// 规则（宁可误拦，不可误放）：
//   ① 只能是一条简单命令：引号外不许 ; & | < > ` $ ( ) { } # * ? [ ] 和反斜杠（不能串联、管道、重定向、命令替换、
//      变量展开、通配——通配会把文件名展开成参数，比如一个叫 --output=x 的文件）；双引号里不许 $ ` \；任何地方不许换行。
//      Windows 路径写正斜杠，或放进单引号。
//   ② 第一个词必须是 git 或 gh（前缀环境变量、别的程序都不行）。
//   ③ git：全局选项只认 -C <目录> / --no-pager / -P / --no-optional-locks；子命令按白名单，
//      branch / tag / stash / worktree / remote / reflog 只认列出与查看（这几个里带 -- 一律拒）；--output（写文件）、-O（开编辑器）这类参数拦下。
//   ④ gh：只认 pr view/list/checks/diff/status、run list/view、issue view/list、repo view、release list/view、
//      workflow list/view；--web（开浏览器）、--watch（一直挂着）拦下；gh api 不给（能发写请求）。
//   ⑤ 实际用 PowerShell 跑时（第五轮；harness 在 Program Files 下找不到 Git Bash 就回落到 powershell.exe -Command，bash/env.ts）：先要求
//      每个字符都在安全集合里（各种文字的字母与数字、空格、_ . / \ : = @ ~ ^ , + % -），@ 开头的词、--%、单个 - 开头带 . 的词也拒
//      （powershellPlainReason）——PowerShell 5.1 交给 git 的参数里双引号不转义，git log '--out"put=x' 实跑写出了文件，弯引号在它那里也是引号。
//      bash / sh 下判法一个字不变。bridge 那份走 Claude Code 的 Bash 工具（Git Bash），没有这一条。
//
// 选项判定（bridge 第 4 期审查 A4：老代码只按全名判危险长选项，git grep '--open-files-in-p=touch x' 被放行并真的执行了命令）：
//   · 长选项：一个 -- 开头的参数，取 = 之前的部分，只要是任何一个危险长选项的前缀（至少 -- 加一个字符）就拒——git 的 parse-options
//     接受无歧义的前缀，这里不去猜有没有歧义。恰好等于某个正常选项全名的（--text、--filter）按全名算——只在它确实是那个子命令的
//     正式选项时豁免（第四轮：cat-file / blame 没有 --text，那里它是 --textconv 的缩写，实跑执行了 textconv）：--text 只对 diff / show / log /
//     diff-tree / diff-files / diff-index / grep / stash / reflog，--filter 只对 rev-list（GIT_SAFE_EXACT_BY_SUB）。
//   · --help（及 --he / --hel 这类缩写）任何位置都拒（第四轮）：紧跟在子命令后面时 git 换成 git help <子命令>、走 git web--browse 开浏览器，
//     配置写坏时（help.browser / browser.<名>.cmd）执行任意命令（实跑）。看用法用 -h。gh 的 --help 只打印文字，不管。
//   · git status 拒 --verbose（含缩写）与短选项簇里的 v（第四轮：status -v 出补丁、跑 textconv，status 不认 --no-textconv）。
//   · 短选项：- 开头的一簇逐个字母看，碰到危险字母（git 的 O、gh 的 w）就拒；碰到要带值的字母就停（按子命令分；拿不准的当不带值）。
//   · 扫全部参数，-- 这个词本身跳过、后面的照样判（第三轮：上一轮「-- 之后算位置参数」是回归——带值的选项会把紧跟的 -- 吃成自己的值，
//     后面的照样当选项：git grep -e foo -e -- '--open-files-in-pager=…' 执行了命令）。-- 之后长得像危险选项的路径被误拒，接受。
//     切分不了的整条拒。要看值的：--diff-merges=remerge / r、--submodule=diff。
//   危险长选项的依据（git 2.54 的 git-diff / git-log / git-grep / git-cat-file / git-blame / git 文档，及 gh 2.x 的命令帮助）：
//     写文件：--output、--output-directory；执行外部程序：--open-files-in-pager（短 -O）、--ext-diff、--textconv、--filters、
//     --show-signature（gpg）、--exec / --exec-path、--upload-pack / --receive-pack；能塞配置的全局选项：-c、--config-env、--exec-path、
//     --paginate；开编辑器：--edit；跑合并驱动：--remerge-diff、--diff-merges=remerge|r；子模块里的外部 diff：--submodule=diff；
//     执行 core.alternateRefsCommand：--alternate-refs（第四轮，实跑；不用 -c 把那项置空——空值会被当成命令交给 shell）。
//     格式里的 %G 与 ref-filter 的 %(signature…)（验签名、拉起 gpg）拒。gh：--web / -w、--watch。
//
// 仓库自己的配置（12-06 第二轮）：被核对的仓库的 .git/config 里写了 core.fsmonitor、diff.external、diff.<驱动>.textconv 时，
// git status / diff / show / log -p / blame 照样会执行它们（git 2.54 实跑：都会建出文件）。所以放行时改写命令：
//   · 子命令之前补 SAFE_GIT_CONFIG 那一组 -c（照抄 bridge 的 src/runtime/member-boundary.mjs MEMBER_GIT_CONFIG，两边要一起改）、
//     READONLY_GIT_ARGS（git 自带的传输一律 never，含 ftp / ftps；log.diffMerges=separate、diff.submodule=short，同 bridge 的 readonly-shell.mjs）
//     和 --no-optional-locks（git status 不去抢讨论串正在用的 index 锁）；命令行的 -c 优先级最高，include.path 引进来的同名项也压得住。
//   · 会出补丁 / 做内容转换的子命令之后补 --no-ext-diff --no-textconv（GIT_PATCH_FLAGS，按实跑定）：diff / show / log /
//     diff-tree / diff-files / diff-index / blame 两个都补；grep 只认 --no-textconv；stash 补在 list / show 之后；reflog 补在 show 之后
//     （没写 show、也没有别的位置参数时补在 reflog 之后）；status / cat-file 两个都不认，不补。
//   · whatchanged 拿掉（第四轮：被弃用的内建命令能被别名顶掉，alias.whatchanged = "!<命令> #" 时执行了别名、# 把补的开关注释掉，实跑）。
//   · range-diff 拿掉（它内部的 diff 不听 --no-textconv）；git remote show <名字> 要加 -n（连远端会执行 remote.<名>.uploadpack / 凭据助手）。
//   管不到的（没有总开关）：仓库自定义的 filter（.gitattributes + filter.<名>.clean / smudge，git status / diff 比较工作区文件时会跑）；
//   仓库配置自己把某个自定义传输标成 protocol.<名>.allow=always。
//   挡懒取的代价：部分克隆（--filter=blob:none 之类）里本地缺的对象取不到——git log --oneline 照常，git log -p、git show HEAD:<路径>、
//   git diff --stat、git blame 报「transport 'file' not allowed」「could not fetch … from promisor remote」（实跑）。不改。
//   被核对的仓库如果被写坏了 .git/config，只读查询仍可能执行其中的
//   filter——这套判定挡不了，防线在「写不进 .git」；以前还能被 --git-dir= / --work-tree= 绕过（拼一个普通目录当 git 目录），所以这两个拿掉了。

const UNQUOTED_BAD = new Set([";", "&", "|", "<", ">", "`", "$", "(", ")", "{", "}", "#", "*", "?", "[", "]", "\\"]);

/**
 * 按 shell 规则拆词（只认成对的单 / 双引号）。不合规则返回 { error }。
 * 另给 raws：每个词在原命令里的原文（连引号）——改写命令时原样拼回去，引号与展开的语义一点不变。
 */
export function shellWords(cmd: unknown): { words: string[]; raws: string[]; error?: undefined } | { words?: undefined; raws?: undefined; error: string } {
  const s = String(cmd ?? "");
  if (/[\r\n\0]/.test(s)) return { error: "不能有换行" };
  const words: string[] = [];
  const raws: string[] = [];
  let cur: string | null = null;
  let i = 0;
  let from = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === " " || c === "\t") {
      if (cur !== null) {
        words.push(cur);
        raws.push(s.slice(from, i));
        cur = null;
      }
      i++;
      continue;
    }
    if (cur === null) from = i;
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return { error: "单引号没有配对" };
      cur = (cur ?? "") + s.slice(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      const j = s.indexOf('"', i + 1);
      if (j < 0) return { error: "双引号没有配对" };
      const q = s.slice(i + 1, j);
      if (/[$`\\]/.test(q)) return { error: "双引号里不能有 $ ` \\（要原样的字符就用单引号）" };
      cur = (cur ?? "") + q;
      i = j + 1;
      continue;
    }
    if (UNQUOTED_BAD.has(c)) return { error: `引号外不能有「${c}」——只能是一条简单命令，不能串联、管道、重定向、展开或通配` };
    cur = (cur ?? "") + c;
    i++;
  }
  if (cur !== null) {
    words.push(cur);
    raws.push(s.slice(from));
  }
  return { words, raws };
}

const GIT_READ = new Set([
  "status", "log", "show", "diff", "blame", "shortlog", "ls-files", "ls-tree", "rev-parse", "rev-list", "merge-base",
  "describe", "grep", "cat-file", "cherry", "show-ref", "for-each-ref", "diff-tree", "diff-files", "diff-index",
  "name-rev", "branch", "tag", "stash", "worktree", "remote", "reflog",
]);
// 带写副作用 / 会拉起别的程序的长选项（任何 git 子命令里都拦；依据见文件头）
export const GIT_BAD_LONG: readonly string[] = Object.freeze([
  "--output", "--output-directory", "--open-files-in-pager", "--ext-diff", "--textconv", "--filters", "--show-signature",
  "--exec", "--exec-path", "--upload-pack", "--receive-pack", "--config-env", "--paginate", "--edit",
  // 第三轮：重新合并的差异会跑仓库配置里的 merge.<驱动>.driver（实跑：show --remerge-diff 建出了文件）
  "--remerge-diff",
  // 第四轮：执行 core.alternateRefsCommand（实跑：rev-list / log --alternate-refs 都建出了文件）
  "--alternate-refs",
]);
// 要看值才知道危不危险的长选项：--diff-merges=remerge / r（同 --remerge-diff；= 与分开写两种都认）、
// --submodule=diff（子模块里起的 git diff 不带 --no-ext-diff，实跑：执行了子模块配置里的 diff.external）
const GIT_BAD_VALUE: readonly { name: string; bad: RegExp; separate: boolean }[] = Object.freeze([
  { name: "--diff-merges", bad: /^(?:remerge|r)$/i, separate: true },
  { name: "--submodule", bad: /^diff$/i, separate: false },
]);
// 恰好是某个危险长选项前缀的正常选项全名：git 先认全名（--text = 二进制按文本，--filter = rev-list 的对象过滤）——只在它确实是那个
// 子命令的正式选项时豁免（cat-file / blame 没有 --text，那里它就是 --textconv 的缩写；2.50 之前的 cat-file --filter 是 --filters 的缩写）。
// 拿不准的子命令不豁免（同 bridge 的 GIT_SAFE_EXACT_BY_SUB）
const TEXT_SUBS = ["diff", "show", "log", "diff-tree", "diff-files", "diff-index", "grep", "stash", "reflog"];
export const GIT_SAFE_EXACT_BY_SUB: Readonly<Record<string, Set<string>>> = Object.freeze(Object.fromEntries([
  ...TEXT_SUBS.map((k): [string, Set<string>] => [k, new Set(["--text"])]),
  ["rev-list", new Set(["--filter"])],
]));
// git status 的 --verbose：出补丁、跑 textconv，status 不认 --no-textconv
const STATUS_BAD_LONG: readonly string[] = Object.freeze(["--verbose"]);
// 危险短选项：-O（grep 是开分页器 / 指定的程序；diff 是 orderfile，无害，但老代码就拦，照拦）
const GIT_BAD_SHORT = new Set(["O"]);
// 要带值的短选项（后面粘着的是值）：按子命令分（拿不准的不列，按不带值往下看——只会更严）
const GIT_VALUE_SHORT_GREP = new Set(["e", "f", "A", "B", "C", "m"]);
// log / show / diff 系列：-n<数>、-S / -G <字符串>、-L <范围>、-U / -M / -C / -B / -l <数>、-X <参数>
const GIT_VALUE_SHORT_DIFF = new Set(["n", "S", "G", "L", "U", "M", "C", "B", "l", "X"]);
const GH_BAD_LONG: readonly string[] = Object.freeze(["--web", "--watch"]);
const GH_BAD_SHORT = new Set(["w"]);
// gh 查看类命令里只在这几个字母上带值；-s / -a / -l / -b / -c 有的带值、有的是开关，不列（按开关往下看，只会更严）
const GH_VALUE_SHORT = new Set(["R", "q", "t", "L", "S", "A", "B", "H", "j"]);

/** 长选项是不是某个危险长选项（或它的缩写）。arg 以 -- 开头。 */
function badLong(arg: string, list: readonly string[], safeExact: Set<string> | null): boolean {
  const name = arg.split("=")[0];
  if (name.length < 3) return false;
  if (safeExact && safeExact.has(name)) return false;
  return list.some((d) => d.startsWith(name));
}
/** 短选项簇里有没有危险字母（碰到带值的字母就停）。arg 以单个 - 开头。 */
function badShortCluster(arg: string, bad: Set<string>, value: Set<string> | null): boolean {
  for (const ch of arg.slice(1)) {
    if (bad.has(ch)) return true;
    if (value && value.has(ch)) return false;
  }
  return false;
}
/** 要看值的长选项（GIT_BAD_VALUE）：arg 的名字是它（或缩写）、值危险 → true。next = 紧跟的那个词（分开写的值）。 */
function badValued(arg: string, next: string | undefined, values: readonly { name: string; bad: RegExp; separate: boolean }[]): boolean {
  const eq = arg.indexOf("=");
  const name = eq < 0 ? arg : arg.slice(0, eq);
  if (name.length < 3) return false;
  for (const v of values) {
    if (!v.name.startsWith(name)) continue;
    if (eq >= 0) {
      if (v.bad.test(arg.slice(eq + 1))) return true;
      continue;
    }
    if (v.separate && typeof next === "string" && v.bad.test(next)) return true;
  }
  return false;
}
/**
 * 一组参数里第一个危险的（没有 → ''）。扫【全部】参数：-- 这个词本身跳过，它后面的照样判（第三轮：带值的选项会把紧跟的 -- 吃成自己的值，
 * 后面的照样当选项解析；判定这边不知道每个选项带不带值）。代价是 -- 之后恰好长得像危险选项的路径被误拒，接受。
 */
function firstBadOpt(
  args: string[],
  o: { long: readonly string[]; safeExact?: Set<string> | null; short: Set<string>; value?: Set<string> | null; values?: typeof GIT_BAD_VALUE | null },
): string {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") continue;
    if (a.startsWith("--")) {
      if (badLong(a, o.long, o.safeExact ?? null)) return a;
      if (o.values && badValued(a, args[i + 1], o.values)) return a;
      continue;
    }
    if (a.startsWith("-") && a.length > 1 && badShortCluster(a, o.short, o.value ?? null)) return a;
  }
  return "";
}
// 格式里会验签名、拉起 gpg 的占位符：log 系列的 %G（%G?、%GS、%GK…），ref-filter（branch / tag / for-each-ref）的 %(signature…)
const SIG_FAMILY = new Set(["log", "show", "diff", "diff-tree", "diff-files", "diff-index", "shortlog", "reflog", "stash", "blame", "cat-file", "rev-list", "for-each-ref", "branch", "tag"]);
const SIG_FORMAT = /%G|%\(signature/;
// branch / tag 的列出模式：只认这些参数；有位置参数时必须带一个列出类参数（否则 git branch foo = 新建分支）
export const BRANCH_OPTS = /^(-a|--all|-r|--remotes|-v|-vv|--verbose|-l|--list|--show-current|--merged|--no-merged|--contains|--no-contains|--points-at|--sort=.+|--format=.+|--column|--no-column|--color|--color=(?:always|never|auto)|--no-color|--abbrev=\d+|--omit-empty|-i|--ignore-case|-n\d*)$/;
export const LIST_MODE = new Set(["-l", "--list", "--merged", "--no-merged", "--contains", "--no-contains", "--points-at"]);
// 这几个子命令只放行列出 / 查看，用不着 --；带了 -- 一律拒（-- 不是可靠的分界，见 firstBadOpt）
const NO_DASHDASH = new Set(["branch", "tag", "stash", "worktree", "remote", "reflog"]);

// --help 与它的缩写（--he、--hel；--h 太短、git 那边有歧义，一并拒），带不带 =值 都算；--help-all 同样
const isHelpArg = (a: string): boolean => {
  if (!a.startsWith("--")) return false;
  const name = a.split("=")[0];
  return name.length >= 3 && ("--help".startsWith(name) || "--help-all".startsWith(name));
};
// status 的短选项簇里有没有 v（-u 带值、粘着写：-uno，碰到 u 就停）
const statusShortVerbose = (a: string): boolean => {
  for (const ch of a.slice(1)) {
    if (ch === "v") return true;
    if (ch === "u") return false;
  }
  return false;
};

/**
 * git 子命令参数里第一个危险的（没有 → ''）：危险选项（含缩写、要看值的）、签名占位符。
 * 本文件的协调者判定与 shell-policy.ts 的只读降级共用这一个函数；与 bridge 的 src/runtime/readonly-shell.mjs 同口径。
 */
export function gitDangerArg(sub: string, args: string[]): string {
  const help = args.find(isHelpArg);
  if (help) return `参数 ${help} 不放行：git 会把它换成 git help <子命令>、去开浏览器（配置能指定开浏览器用的命令）。看用法写成 git ${sub} -h`;
  if (sub === "status") {
    const v = args.find((a) => a !== "--" && (a.startsWith("--") ? badLong(a, STATUS_BAD_LONG, null) : /^-[^-]/.test(a) && statusShortVerbose(a)));
    if (v) return `git status 的 ${v} 会出补丁、跑仓库配置里的 textconv（status 关不掉）：要看改动用 git diff / git diff --cached`;
  }
  const safeExact = Object.hasOwn(GIT_SAFE_EXACT_BY_SUB, sub) ? GIT_SAFE_EXACT_BY_SUB[sub] : null;
  const bad = firstBadOpt(args, { long: GIT_BAD_LONG, safeExact, short: GIT_BAD_SHORT, value: sub === "grep" ? GIT_VALUE_SHORT_GREP : GIT_VALUE_SHORT_DIFF, values: GIT_BAD_VALUE });
  if (bad) return `参数 ${bad} 会写文件或拉起别的程序（缩写的写法同样拦${/^--(?:text|filter)(?:=|$)/.test(bad) ? `；git ${sub} 没有 ${bad.split("=")[0]} 这个选项，它是 --textconv / --filters 的缩写` : ""}）`;
  if (SIG_FAMILY.has(sub) && args.some((a) => SIG_FORMAT.test(a))) return "格式里的 %G / %(signature) 占位符会验签名、拉起 gpg";
  return "";
}

/**
 * 只放行列出 / 查看的那几个子命令的参数判定（全部参数都看，-- 一律拒）。不归它管的子命令回 ''。shell-policy.ts 的只读降级同样用它。
 * branch / tag：每一个以 - 开头的参数都要在白名单里；有位置参数必须带列出类参数。
 * remote：列出（可带 -v）、show（不带名字）、show -n <名字…>（-n 紧跟在 show 后面）、get-url [--push] [--all] <名字>。
 * reflog：子命令是第一个不以 - 开头的词，只认 show / exists（没有就是 show）。
 */
export function gitListOnlyVerdict(sub: string, args: string[]): string {
  if (!NO_DASHDASH.has(sub)) return "";
  if (args.includes("--")) return `git ${sub} 里不能带 --（只放行列出 / 查看，用不着它；git 里带值的选项会把 -- 吃掉，后面的照样当选项）`;
  const pos = args.filter((a) => !a.startsWith("-"));
  if (sub === "branch" || sub === "tag") {
    const off = args.find((a) => a.startsWith("-") && !BRANCH_OPTS.test(a));
    if (off) return `git ${sub} ${off} 会改动分支 / 标签，只放行列出（排序、格式写成 --sort=…、--format=…）`;
    if (pos.length && !args.some((a) => LIST_MODE.has(a))) return `git ${sub} 带名字是新建，只放行列出（要按名字筛就加 --list）`;
    return "";
  }
  if (sub === "stash") return ["list", "show"].includes(args[0]) ? "" : "git stash 只放行 list / show";
  if (sub === "worktree") return args[0] === "list" ? "" : "git worktree 只放行 list";
  if (sub === "remote") {
    if (!args.length || args.every((a) => a === "-v" || a === "--verbose")) return "";
    if (args[0] === "show") {
      if (args.length === 1) return "";
      if (args[1] !== "-n" || args.length < 3 || args.slice(2).some((a) => a.startsWith("-"))) {
        return "git remote show <名字> 要写成 git remote show -n <名字>（-n 紧跟在 show 后面、名字不以 - 开头；不加 -n 会连远端，执行仓库配置里的 uploadpack / 凭据助手）";
      }
      return "";
    }
    if (args[0] === "get-url") {
      const rest = args.slice(1);
      if (!rest.some((a) => !a.startsWith("-")) || rest.some((a) => a.startsWith("-") && a !== "--push" && a !== "--all")) return "git remote get-url 只放行 [--push] [--all] <名字>";
      return "";
    }
    return "git remote 只放行列出 / show -n <名字> / get-url";
  }
  if (sub === "reflog") {
    if (!pos.length || pos[0] === "show" || pos[0] === "exists") return "";
    return `git reflog 的子命令是第一个不以 - 开头的词（这里是「${pos[0]}」），只放行查看：看前几条写成 git reflog show -n 5，看某个引用写成 git reflog show main`;
  }
  return "";
}

function gitVerdict(w: string[]): string {
  let i = 1;
  // 全局选项：只认 -C <目录> 与几个只改输出的（--git-dir / --work-tree 第三轮拿掉：手工拼一个普通目录当 git 目录，不碰 .git 也能让 git
  // 读它的 config、执行其中的 filter；-C 指到裸仓库样的目录会因 safe.bareRepository=explicit 被拒）
  while (i < w.length && w[i].startsWith("-")) {
    const o = w[i];
    if (o === "-C") {
      if (i + 1 >= w.length) return "-C 后面要跟目录";
      i += 2;
      continue;
    }
    if (o === "--no-pager" || o === "-P" || o === "--no-optional-locks") {
      i++;
      continue;
    }
    return `git 的全局选项 ${o} 不放行（-c、--git-dir、--work-tree、--exec-path、--paginate 这类能换仓库、改配置或拉起别的程序；换目录用 -C <目录>）`;
  }
  const sub = w[i];
  if (!sub) return "缺子命令";
  if (!GIT_READ.has(sub)) return `git ${sub} 不是只读子命令`;
  const args = w.slice(i + 1);
  return gitDangerArg(sub, args) || gitListOnlyVerdict(sub, args);
}

// 关掉外部程序的那一组配置：照抄 bridge 的 src/runtime/member-boundary.mjs MEMBER_GIT_CONFIG（两边要一起改）。
// 空设备不能写空串——git 会去执行一个空命令、整条报错；指到 NUL / /dev/null（没人能在那儿摆程序）。
const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";
const SAFE_GIT_CONFIG: readonly (readonly [string, string])[] = Object.freeze([
  ["core.fsmonitor", "false"],
  ["core.hooksPath", NULL_DEVICE],
  ["safe.bareRepository", "explicit"],
  ["core.sshCommand", "ssh"],
  ["protocol.ext.allow", "never"],
  ["log.showSignature", "false"],
  ["gpg.program", NULL_DEVICE],
  ["gpg.openpgp.program", NULL_DEVICE],
  ["gpg.ssh.program", NULL_DEVICE],
  ["gpg.x509.program", NULL_DEVICE],
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
] as const);
export const SAFE_GIT_ARGS: readonly string[] = Object.freeze(SAFE_GIT_CONFIG.flatMap(([k, v]) => ["-c", `${k}=${v}`]));
// 只读查询另补的配置（同 bridge 的 src/runtime/readonly-shell.mjs READONLY_GIT_ARGS，依据见那边）：传输一律 never（挡懒取执行
// remote.<名>.uploadpack；不用 --no-lazy-fetch，老版本 git 不认）、log.diffMerges=separate（配置写成 remerge 时 log -m / show -m 跑合并驱动）、
// diff.submodule=short（配置写成 diff 时子模块里的 diff 不带 --no-ext-diff）
export const READONLY_GIT_ARGS: readonly string[] = Object.freeze([
  ...["allow", "file.allow", "git.allow", "ssh.allow", "http.allow", "https.allow", "ftp.allow", "ftps.allow"].flatMap((k) => ["-c", `protocol.${k}=never`]),
  "-c", "log.diffMerges=separate",
  "-c", "diff.submodule=short",
]);
const BOTH: readonly string[] = Object.freeze(["--no-ext-diff", "--no-textconv"]);
export const GIT_PATCH_FLAGS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  diff: BOTH, show: BOTH, log: BOTH, "diff-tree": BOTH, "diff-files": BOTH, "diff-index": BOTH, blame: BOTH,
  stash: BOTH, reflog: BOTH, grep: Object.freeze(["--no-textconv"]),
});
function rewriteGit(words: string[], raws: string[]): string {
  let i = 1;
  while (i < words.length && words[i].startsWith("-")) i += words[i] === "-C" ? 2 : 1;
  const sub = words[i];
  let at = i;
  let flags: readonly string[] | null = Object.hasOwn(GIT_PATCH_FLAGS, sub) ? GIT_PATCH_FLAGS[sub] : null;
  if (sub === "stash") at = i + 1; // list / show 之后（判定已保证有）
  if (sub === "reflog") {
    const k = words.indexOf("show", i + 1);
    if (k > 0) at = k;
    else if (words.slice(i + 1).some((a) => !a.startsWith("-"))) flags = null; // reflog exists <引用>：不出补丁
  }
  const head = ["git", ...SAFE_GIT_ARGS, ...READONLY_GIT_ARGS, ...(words.includes("--no-optional-locks") ? [] : ["--no-optional-locks"])];
  return [...head, ...raws.slice(1, at + 1), ...(flags ?? []), ...raws.slice(at + 1)].join(" ");
}

const GH_READ: Record<string, string[]> = { pr: ["view", "list", "checks", "diff", "status"], run: ["list", "view"], issue: ["view", "list"], repo: ["view"], release: ["list", "view"], workflow: ["list", "view"] };
function ghVerdict(w: string[]): string {
  const grp = w[1];
  const sub = w[2];
  if (!grp || !Object.hasOwn(GH_READ, grp)) return `gh${grp ? " " + grp : ""} 不放行（只认 pr / run / issue / repo / release / workflow 的查看类命令）`;
  if (!GH_READ[grp].includes(sub)) return `gh ${grp} ${sub || ""} 不是查看类命令（gh ${grp} 只放行 ${GH_READ[grp].join(" / ")}）`;
  const bad = firstBadOpt(w.slice(3), { long: GH_BAD_LONG, short: GH_BAD_SHORT, value: GH_VALUE_SHORT });
  // gh run list -w <工作流> 是按工作流筛，但 -w 在 gh 别的子命令里是开浏览器：不放宽，告诉它换长写法
  if (bad && grp === "run" && sub === "list" && /^-[^-]*w/.test(bad)) return `参数 ${bad} 不放行（-w 在 gh 别的命令里是开浏览器）：按工作流筛写成 gh run list --workflow <名>`;
  if (bad) return `参数 ${bad} 会开浏览器或一直挂着（缩写、合并写法同样拦）`;
  return "";
}

export type ReadonlyVerdict = { ok: true; command: string; patched?: boolean } | { ok: false; reason: string };

/** 实际执行命令的 shell（bash/env.ts 的 ShellInfo.kind）。 */
export type ShellKind = "bash" | "sh" | "powershell";

// PowerShell 下才可能放行的字符（第五轮）：各种文字的字母与数字（中文路径能用）、空格，和 _ . / \ : = @ ~ ^ , + % -。
// 任何引号（直的、弯的、反引号）、$ ; | & ( ) { } < > # * ? [ ] ! 都不在里面
const PS_PLAIN = /^[\p{L}\p{N} _./\\:=@~^,+%-]*$/u;
/**
 * 用 PowerShell 执行时这条命令能不能进只读判定：不能 → 理由；能 → ''。本文件的协调者判定与 shell-policy.ts 的只读降级共用。
 * 依据（PowerShell 5.1 实跑，照 harness 的 powershell.exe -NoProfile -NonInteractive -Command 调法）：
 *   · 交给原生程序的参数里的双引号不转义，git 那边重新拆参数会拼回危险选项：git log '--out"put=x' -1 写出了文件，
 *     git grep '--open-files-in-pa""ger=./mk.sh' foo 执行了 mk.sh；弯引号（“ ” ‘ ’）在 PowerShell 里本身就是引号。
 *     按 bash 规则判的拆词对不上 PowerShell，所以不逐个补，只认没有引号、没有特殊字符的命令。
 *   · 安全集合里还剩三处 PowerShell 自己的语法，也拒：@ 开头的词是 splatting（@x 展开变量 x，实跑：参数直接没了）；
 *     --% 是停止解析记号（之后的 %环境变量% 会被展开）；单个 - 开头、带 . 的词会被 PowerShell 5.1 拆成两个（-a.b → -a .b，实跑）。
 */
export function powershellPlainReason(command: string): string {
  const head = "当前用 PowerShell 执行";
  if (!PS_PLAIN.test(command)) return `${head}，带引号或特殊字符的命令不放行（PowerShell 交给 git 的参数会被重新拆开，引号里的写法能拼回危险选项）：只用字母、数字、空格和 _ . / \\ : = @ ~ ^ , + % - 写，路径里有空格的换个写法`;
  for (const w of command.split(" ")) {
    if (w.startsWith("@")) return `${head}，@ 开头的词（${w}）在 PowerShell 里是展开变量，不放行`;
    if (w === "--%") return `${head}，--% 是 PowerShell 的停止解析记号，不放行`;
    if (/^-[^-]/.test(w) && w.includes(".")) return `${head}，单个 - 开头又带 . 的词（${w}）会被 PowerShell 拆成两个参数，不放行`;
  }
  return "";
}

// 一个（解码后的）参数词在 PowerShell 下交给原生程序时不会被重新拆开：同 PS_PLAIN 但不含空格（含空格的词要加引号传，
// git log --grep "fix bug" 这种不在这里放行），再加上 powershellPlainReason 的三条（@ 开头、--%、单个 - 开头带 .）
const PS_PLAIN_WORD = /^[\p{L}\p{N}_./\\:=@~^,+%-]+$/u;
/** shell-policy.ts 的只读降级用：「判定看参数」的那一段（git、带 UNSAFE_ARGS 的）每个词都要过这一关。 */
export function powershellPlainWords(words: readonly string[]): boolean {
  return words.every((w) => PS_PLAIN_WORD.test(w) && !w.startsWith("@") && w !== "--%" && !(/^-[^-]/.test(w) && w.includes(".")));
}
// PowerShell 与 harness 的 PowerShell 方言分词（shell-words.ts）对「命令从哪里分开」认法不一样的写法——都按 harness 的调法实跑过，
// 我们拆出一条只读命令、PowerShell 却多跑了后面的：
//   · 弯引号 ‘ ’ ‚ ‛ “ ” „：PowerShell 里与直引号同类、可以互相收尾（'a’ ; New-Item x ; ‘b' 是三条命令），分词只认直引号；
//   · 单独的回车（后面不是换行）：PowerShell 当换行、分开两条命令，分词当空白；
//   · here-string 的开头 @' / @"：PowerShell 里直到行首的 '@ / "@ 都是字符串，分词按普通引号一对对算。
// 反斜杠接引号（"a\" ; x ; "b"）、反引号转义两边认法一致（分词按 PowerShell 方言：反斜杠不转义、反引号转义），不在这里。
const PS_SPLIT_MISMATCH = /[‘-„]|\r(?!\n)|@['"]/;
/** 这条命令里有没有 PowerShell 与分词对命令分隔认法不一样的写法（有就不能按分词结果放行）。 */
export function powershellSplitMismatch(command: string): boolean {
  return PS_SPLIT_MISMATCH.test(command);
}

/**
 * 这条命令能不能给协调者跑。git 的放行命令是改写过的（子命令前补关掉外部程序的配置与 --no-optional-locks，出补丁的子命令后补
 * --no-ext-diff / --no-textconv），patched = true；gh 原样。
 * shell = 实际执行它的 shell（project.ts 传 bash/env.ts 的 shell.kind）：powershell 时先过 powershellPlainReason，bash / sh 时判法不变。
 */
export function readonlyCommandVerdict(command: unknown, shell: ShellKind = "bash"): ReadonlyVerdict {
  const cmd = String(command ?? "").trim();
  if (!cmd) return { ok: false, reason: "命令是空的" };
  if (shell === "powershell") {
    const why = powershellPlainReason(cmd);
    if (why) return { ok: false, reason: why };
  }
  const parsed = shellWords(cmd);
  if (parsed.error !== undefined) return { ok: false, reason: parsed.error };
  const words = parsed.words;
  const prog = words[0];
  if (prog === "git") {
    const why = gitVerdict(words);
    if (why) return { ok: false, reason: why };
    return { ok: true, command: rewriteGit(words, parsed.raws), patched: true };
  }
  if (prog === "gh") {
    const why = ghVerdict(words);
    return why ? { ok: false, reason: why } : { ok: true, command: cmd };
  }
  return { ok: false, reason: `只放行 git / gh 的只读查询，${prog} 不行` };
}

export const READONLY_DENY_HINT =
  "The coordinator's Bash only runs read-only git / gh queries (git status / log / diff / show / branch / blame …, gh pr view / checks / diff, gh run view …), one simple command at a time — no pipes, redirects, globs or chaining. To change files, run tests or builds, commit or push, start a thread to do it.";
