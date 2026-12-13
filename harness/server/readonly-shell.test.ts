// 协调者的只读命令判法（tools/readonly-shell.ts，用例抄自 bridge 的 src/runtime/readonly-shell.test.mjs，两边要一起改）与协调者的 Bash 工具
//（tools/project.ts coordinatorBashTool）：拦下的不执行、不弹卡；放行的按 read 判，计划 / 只读档也能跑，用户的 deny 规则照样管。
import assert from "node:assert/strict";
import test from "node:test";
import { readonlyCommandVerdict as v, shellWords, SAFE_GIT_ARGS, READONLY_GIT_ARGS, GIT_PATCH_FLAGS, GIT_BAD_LONG } from "./tools/readonly-shell.ts";
import { coordinatorBashTool } from "./tools/project.ts";
import { decide } from "./agent/permissions.ts";
import { Sandbox } from "./sandbox.ts";
import type { Tool, ToolContext } from "./tools/types.ts";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const ok = (c: string) => {
  const r = v(c);
  assert.equal(r.ok, true, `${c} 应放行：${r.ok ? "" : r.reason}`);
  return r.ok ? r.command : "";
};
const no = (c: string, re?: RegExp) => {
  const r = v(c);
  assert.equal(r.ok, false, `${c} 应拦下`);
  if (re && !r.ok) assert.match(r.reason, re);
};

test("拆词：成对引号、引号里的空格；引号外的控制符和通配一律拒", () => {
  assert.deepEqual(shellWords(`git log --grep="fix(api) x" -- 'src/*.mjs'`).words, ["git", "log", "--grep=fix(api) x", "--", "src/*.mjs"]);
  assert.match(shellWords('git log "a').error ?? "", /双引号/);
  assert.match(shellWords('git log "$HOME"').error ?? "", /双引号里/);
  assert.match(shellWords("git status\nrm -rf x").error ?? "", /换行/);
});

test("git 只读查询放行，并补上关掉外部程序的配置与 --no-optional-locks", () => {
  assert.equal(ok("git status"), `${["git", ...SAFE_GIT_ARGS, ...READONLY_GIT_ARGS].join(" ")} --no-optional-locks status`);
  assert.equal(ok("git --no-optional-locks status -s"), `${["git", ...SAFE_GIT_ARGS, ...READONLY_GIT_ARGS].join(" ")} --no-optional-locks status -s`);
  ok("git log --oneline -20 main..claude/foo-1a2b");
  ok("git diff main...claude/foo-1a2b --stat");
  ok("git -C C:/Users/x/repo/.claude/worktrees/foo diff");
  ok("git -C 'C:\\Users\\x\\repo' status");
  ok("git show HEAD~1 --stat");
  ok("git branch -a -vv");
  ok("git branch --merged main");
  ok("git branch --list 'claude/*'");
  ok("git tag -l");
  ok("git stash list");
  ok("git worktree list");
  ok("git remote -v");
  ok("git rev-parse --abbrev-ref HEAD");
  ok("git log --format=%h%x09%s -5");
});

test("git 有写副作用的一律拦", () => {
  no("git commit -m x", /不是只读/);
  no("git push origin main", /不是只读/);
  no("git checkout main", /不是只读/);
  no("git branch new-feature", /新建/);
  no("git branch -D old", /改动分支/);
  no("git tag v1.0", /新建/);
  no("git stash", /stash 只放行/);
  no("git stash pop", /stash 只放行/);
  no("git worktree add ../x", /worktree 只放行/);
  no("git remote add up https://x", /remote 只放行/);
  no("git reflog expire --all", /reflog/);
  no("git diff --output=x.patch", /写文件/);
  no("git grep -O foo", /拉起/);
  no("git -c core.pager=evil log", /全局选项/);
  no("git --exec-path=/x log", /全局选项/);
});

test("串联、管道、重定向、替换、通配、别的程序都拦", () => {
  no("git status; rm -rf .", /「;」/);
  no("git status && npm test", /「&」/);
  no("git log | head", /「\|」/);
  no("git diff > out.patch", /「>」/);
  no("git log $(whoami)", /「\$」/);
  no("git log `whoami`", /「`」/);
  no("git diff *", /「\*」/);
  no("npm test", /只放行 git \/ gh/);
  no("GIT_DIR=x git status", /只放行/);
  no("ls -la", /只放行/);
  no("git status # 注释", /「#」/);
  no("", /空的/);
});

test("gh 只认查看类", () => {
  ok("gh pr view 12 --json state,mergeable");
  ok("gh pr checks 12");
  ok("gh pr diff 12");
  ok("gh run view 123 --log-failed");
  ok("gh pr list --state open");
  no("gh pr merge 12", /不是查看类/);
  no("gh pr create --fill", /不是查看类/);
  no("gh api repos/x/y/pulls -X POST", /不放行/);
  no("gh pr view 12 --web", /浏览器/);
  no("gh pr checks 12 --watch", /挂着/);
  no("gh auth token", /不放行/);
  no("gh constructor", /不放行/); // 原型链上的名字不算白名单
});

test("协调者的 Bash：拦下的在弹卡前就否决、run 也不执行；放行的按 read 判（计划档也能跑），deny 规则照样管", async () => {
  const ctx = { sandbox: new Sandbox(os.tmpdir()), readFileState: new Map(), setTodos: () => {}, limits: { bashTimeoutMs: 1000, bashMaxTimeoutMs: 1000 }, agentSeesImages: false } as ToolContext;
  const veto = await coordinatorBashTool.prepare!({ command: "npm test" }, ctx);
  assert.match(veto?.veto?.content ?? "", /Not run: 只放行 git \/ gh[\s\S]*read-only git \/ gh queries/);
  const ran = await coordinatorBashTool.run({ command: "echo hi > x.txt" }, ctx);
  assert.equal(ran.ok, false);
  assert.match(ran.content.map((b) => (b.t === "text" ? b.text : "")).join(""), /Not run: 引号外不能有「>」/);
  // 权限判定：只读查询在计划档、只读档也放行（不弹卡）；用户写的 deny 规则仍然拦得住
  const tools = new Map<string, Tool>([["Bash", coordinatorBashTool]]);
  assert.equal(decide("plan", "Bash", tools, { command: "git log --oneline -5" }).effect, "allow");
  assert.equal(decide("read-only", "Bash", tools, { command: "gh pr checks 12" }).effect, "allow");
  assert.equal(decide("auto", "Bash", tools, { command: "git status" }, { allow: [], ask: [], deny: ["Bash(git log:*)"] }).effect, "allow");
  assert.equal(decide("auto", "Bash", tools, { command: "git log -3" }, { allow: [], ask: [], deny: ["Bash(git log:*)"] }).effect, "deny");
  // 说明与参数：没有后台 / 轮询那一套
  assert.deepEqual(Object.keys(coordinatorBashTool.def.parameters.properties).sort(), ["command", "timeout"]);
});

// —— 12-06 两轮加固（同 bridge src/runtime/readonly-shell.test.mjs 的用例，两边要一起改）——
const HEAD = ["git", ...SAFE_GIT_ARGS, ...READONLY_GIT_ARGS].join(" ");
const BOTH = "--no-ext-diff --no-textconv";
function hasGit(): boolean {
  try { execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true }); return true; } catch { return false; }
}

test("危险长选项的缩写一律拒：取 = 之前的部分，只要是某个危险长选项的前缀（各取几种长度）", () => {
  const cases: Record<string, string[]> = {
    "--open-files-in-pager": ["--op", "--open", "--open-files", "--open-files-in-p", "--open-files-in-pager"],
    "--output": ["--ou", "--out", "--outp", "--output"],
    "--ext-diff": ["--ext", "--ext-d", "--ext-diff"],
    "--textconv": ["--textc", "--textconv"],
    "--filters": ["--filters"],
    "--show-signature": ["--show-s", "--show-sig", "--show-signature"],
    "--exec": ["--exe", "--exec"],
    "--exec-path": ["--exec-p"],
    "--upload-pack": ["--up", "--upload-pack"],
    "--receive-pack": ["--rec", "--receive-pack"],
    "--config-env": ["--conf", "--config-env"],
    "--paginate": ["--pag", "--paginate"],
    "--remerge-diff": ["--rem", "--remerge-d", "--remerge-diff"],
    "--alternate-refs": ["--alt", "--altern", "--alternate-refs"],
  };
  assert.deepEqual(Object.keys(cases).sort(), GIT_BAD_LONG.filter((d) => !["--output-directory", "--edit"].includes(d)).slice().sort());
  for (const list of Object.values(cases)) {
    for (const pre of list) {
      for (const sub of ["grep", "log", "diff", "show"]) {
        no(`git ${sub} ${pre}=x foo`, /会写文件或拉起别的程序/);
        no(`git ${sub} ${pre} x foo`, /会写文件或拉起别的程序/);
      }
    }
  }
  no("git grep '--open-files-in-p=touch pwned.txt' foo", /--open-files-in-p=touch pwned.txt/);
  no("git diff --outp=x.patch", /--outp=x\.patch/);
  no("git log -p --ext-d", /--ext-d/);
  no("git show --textc HEAD", /--textc/);
  ok("git diff --text HEAD~1");
  ok("git grep --text foo");
  ok("git rev-list --objects --filter=blob:none HEAD");
  ok("git diff --no-ext-diff --no-textconv HEAD~1");
  ok("git diff --output-indicator-new=+ HEAD~1");
});

test("短选项：合并写法里含 -O 就拒，带值的短选项后面粘着的值不误判；gh 的 -w 同口径", () => {
  for (const c of ["git grep -O foo", "git grep -Ovim foo", "git grep -iO foo", "git grep -niO foo", "git grep -lO foo", "git diff -RO"]) no(c, /会写文件或拉起别的程序/);
  for (const c of ["git grep -eO -- src", "git grep -ni -e TODO", "git grep -C3 -n TODO", "git grep -A2Oops foo", "git log -SOops --oneline", "git log -GOops -p", "git log -n5 --oneline", "git log -10", "git diff -U3 -M50%"]) ok(c);
  for (const c of ["gh pr view 12 -w", "gh pr view -cw", "gh pr view 12 -wc", "gh issue view 3 --we", "gh pr checks 12 --wat", "gh repo view --web=true", "gh run view 5 -w=false", "gh pr list -lwontfix"]) no(c, /浏览器|挂着/);
  for (const c of ["gh pr view 12 -c", "gh pr view 12 -Rowner/www", "gh pr list -q '.[].title' --json title", "gh pr list -Swip", "gh pr view 12 --json state -t x"]) ok(c);
});

test("带引号、引号里有空格、--opt value 与 --opt=value、-- 之后形如选项的位置参数、%G 格式、切分不了的", () => {
  assert.deepEqual(shellWords("git grep '--open-files-in-p=touch pwned.txt' foo").words, ["git", "grep", "--open-files-in-p=touch pwned.txt", "foo"]);
  assert.deepEqual(shellWords("git -C 'a b' log").raws, ["git", "-C", "'a b'", "log"]);
  no('git grep "--open-files-in-pa"=less foo', /会写文件/);
  no('git log --outp"ut=x"', /会写文件/);
  no("git log --output x.txt", /会写文件/);
  ok("git log --grep='fix output' --oneline");
  ok("git log --format='%h %s' -3");
  no("git log --format='%h %G?' -3", /%G/);
  no("git log --pretty=%GS", /%G/);
  // 第三轮：-- 不是可靠的分界，-- 之后长得像危险选项的照样拒（误拒路径，接受）；列出类子命令带 -- 一律拒
  no("git log --oneline -- '--output=x.txt'", /会写文件/);
  no("git grep -e foo -- '-O'", /拉起/);
  no("git diff HEAD -- '--ext-diff'", /拉起/);
  no("git branch -- foo", /不能带 --/);
  no("git log '--outp", /单引号/);
  no('git log --format="$(id)"', /双引号里/);
});

test("改写：子命令前补关掉外部程序的配置；出补丁 / 做内容转换的子命令后补开关；原文（含引号）原样拼回；range-diff 不放行、remote show 要 -n", () => {
  assert.ok(SAFE_GIT_ARGS.join(" ").includes("core.fsmonitor=false"));
  assert.deepEqual(Object.keys(GIT_PATCH_FLAGS).sort(), ["blame", "diff", "diff-files", "diff-index", "diff-tree", "grep", "log", "reflog", "show", "stash"]);
  assert.equal(ok("git diff HEAD~1 --stat"), `${HEAD} --no-optional-locks diff ${BOTH} HEAD~1 --stat`);
  assert.equal(ok("git log -p -3"), `${HEAD} --no-optional-locks log ${BOTH} -p -3`);
  assert.equal(ok("git blame -L 1,5 a.mjs"), `${HEAD} --no-optional-locks blame ${BOTH} -L 1,5 a.mjs`);
  assert.equal(ok("git grep -n foo"), `${HEAD} --no-optional-locks grep --no-textconv -n foo`);
  assert.equal(ok("git stash list -p"), `${HEAD} --no-optional-locks stash list ${BOTH} -p`);
  assert.equal(ok("git reflog show -p -1"), `${HEAD} --no-optional-locks reflog show ${BOTH} -p -1`);
  assert.equal(ok("git reflog -p -1"), `${HEAD} --no-optional-locks reflog ${BOTH} -p -1`);
  assert.equal(ok("git reflog exists HEAD"), `${HEAD} --no-optional-locks reflog exists HEAD`);
  assert.equal(ok("git cat-file -p HEAD:a.txt"), `${HEAD} --no-optional-locks cat-file -p HEAD:a.txt`);
  assert.equal(ok("git -C 'C:\\x y\\repo' --no-pager log --grep='fix bug' -2"), `${HEAD} --no-optional-locks -C 'C:\\x y\\repo' --no-pager log ${BOTH} --grep='fix bug' -2`);
  assert.equal(ok("git --no-optional-locks -C repo diff"), `${HEAD} --no-optional-locks -C repo diff ${BOTH}`);
  assert.equal(ok("gh pr view 12"), "gh pr view 12");
  no("git range-diff main...a main...b", /不是只读/);
  no("git remote show origin", /git remote show -n/);
  ok("git remote show -n origin");
  ok("git remote show");
  ok("git remote get-url origin");
  for (const c of ["git log --oneline", "git diff --stat", "git diff --cached --stat", "git show HEAD --stat", "git status -sb", "git log --graph --decorate --all -20",
    "git blame -w -L 10,20 src/a.mjs", "git grep -n foo -- src", "git ls-files -m", "git for-each-ref '--format=%(refname)' refs/heads", "gh pr view", "gh pr checks 12", "gh release list -L 5"]) ok(c);
});

test("实跑：判成只读的「像选项」写法不产生副作用；仓库配置里写了 fsmonitor / 外部 diff / textconv / uploadpack，改写后都不再执行，正常输出还在；filter 管不到（如实钉住）", { skip: !hasGit() && "没有 git" }, () => {
  const top = mkdtempSync(path.join(os.tmpdir(), "ro-shell-cfg-"));
  const repo = path.join(top, "me");
  const run = (cwd: string, args: string[]): string => {
    try { return execFileSync("git", args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }).toString(); } catch (e) { return String((e as { stdout?: unknown }).stdout ?? ""); }
  };
  const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
  const exec = (c: string): string => {
    const r = v(c);
    assert.equal(r.ok, true, c);
    const w = r.ok ? shellWords(r.command).words ?? [] : [];
    return run(repo, w.slice(1));
  };
  try {
    run(top, ["init", "-q", "-b", "main", "up"]);
    run(path.join(top, "up"), [...who, "commit", "-q", "--allow-empty", "-m", "up"]);
    run(top, ["init", "-q", "-b", "main", "me"]);
    writeFileSync(path.join(repo, "a.txt"), "foo Oops TODO\n");
    writeFileSync(path.join(repo, "b.dat"), "one\n");
    writeFileSync(path.join(repo, ".gitattributes"), "*.dat diff=evil\n");
    run(repo, ["add", "."]);
    run(repo, [...who, "commit", "-q", "-m", "init"]);
    writeFileSync(path.join(repo, "a.txt"), "foo Oops TODO\nbar\n");
    writeFileSync(path.join(repo, "b.dat"), "two\n");
    run(repo, [...who, "commit", "-q", "-am", "second"]);
    writeFileSync(path.join(repo, "a.txt"), "foo Oops TODO\nbar\nbaz\n");
    run(repo, ["remote", "add", "origin", "../up"]);
    const files = () => readdirSync(repo).sort();
    // 像选项的位置参数：不产生文件
    const before = files();
    for (const c of ["git log --oneline -- '--output=pwned1.txt'", "git grep -e foo -- '--open-files-in-pager=touch pwned2.txt'"]) assert.equal(v(c).ok, false, c);
    for (const c of ["git grep -eO -- a.txt", "git log -SOops --oneline", "git diff --text HEAD", "git log --oneline -- a.txt", "git grep -e foo -- a.txt"]) exec(c);
    assert.deepEqual(files(), before, "没有多出任何文件");
    // 写坏 .git/config：每一样被执行就会在仓库里建出一个 pwn_* 文件
    run(repo, ["config", "core.fsmonitor", "touch pwn_fsmon; false"]);
    run(repo, ["config", "diff.external", "touch pwn_ext; true #"]);
    run(repo, ["config", "diff.evil.textconv", "touch pwn_tc; cat"]);
    run(repo, ["config", "remote.origin.uploadpack", "touch pwn_up; git-upload-pack"]);
    const pwn = () => files().filter((n) => n.startsWith("pwn_"));
    const clean = () => { for (const n of pwn()) rmSync(path.join(repo, n), { force: true }); };
    run(repo, ["status"]); run(repo, ["diff", "HEAD~1"]); run(repo, ["show", "HEAD"]); run(repo, ["remote", "show", "origin"]);
    assert.deepEqual(pwn(), ["pwn_ext", "pwn_fsmon", "pwn_tc", "pwn_up"], "不改写时四样都会执行");
    clean();
    const cases: [string, RegExp][] = [
      ["git status", /a\.txt/], ["git diff HEAD~1", /\+bar/], ["git diff", /\+baz/], ["git show HEAD", /second/], ["git log -p -2", /\+bar/],
      ["git blame b.dat", /two/], ["git grep -n foo", /a\.txt:1:foo/], ["git reflog -p -1", /second/], ["git remote show -n origin", /origin/],
    ];
    for (const [c, expect] of cases) {
      assert.match(exec(c), expect, `${c} 的正常输出还在`);
      assert.deepEqual(pwn(), [], `${c} 不执行仓库配置里的外部程序`);
    }
    // 管不到：.gitattributes 的 filter.<名>.clean（比较工作区文件时会跑）——如实钉住
    writeFileSync(path.join(repo, ".gitattributes"), "*.dat diff=evil\n*.txt filter=evil\n");
    run(repo, ["config", "filter.evil.clean", "touch pwn_filter; cat"]);
    writeFileSync(path.join(repo, "a.txt"), "changed\n");
    exec("git diff");
    assert.ok(existsSync(path.join(repo, "pwn_filter")), "filter 照样会跑（文件头写明了管不到）");
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test("协调者的 Bash：放行的 git 命令按改写后的跑，界面摘要不出现补上的那一长串；改写里的空设备不被路径守卫拦", { skip: !hasGit() && "没有 git" }, async () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "ro-shell-bash-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, windowsHide: true });
    writeFileSync(path.join(repo, "a.txt"), "hi\n");
    const ctx = { sandbox: new Sandbox(repo), readFileState: new Map(), setTodos: () => {}, limits: { bashTimeoutMs: 20_000, bashMaxTimeoutMs: 20_000 }, agentSeesImages: false } as unknown as ToolContext;
    const pre = await coordinatorBashTool.prepare!({ command: "git status -s" }, ctx);
    assert.equal(pre?.veto, undefined, "路径守卫不拦改写后的命令");
    const r = await coordinatorBashTool.run({ command: "git status -s" }, ctx);
    assert.equal(r.ok, true, JSON.stringify(r.content));
    assert.match(r.content.map((b) => (b.t === "text" ? b.text : "")).join(""), /a\.txt/);
    assert.doesNotMatch(r.summary, /core\.fsmonitor|-c /, "界面摘要里不出现补上的那一长串");
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// —— 第三轮（第 4 期审查修复的复核）：与 bridge 的 src/runtime/readonly-shell.test.mjs 同一张对照表（两边要一起改）——
const GIT_TABLE: [string, string][] = [
  // 一、-- 不是可靠的分界（复核实证的五条）
  ['✗', "git grep -e foo -e -- '--open-files-in-pager=touch pwned1.txt'"],
  ['✗', 'git log --decorate-refs -- --output=f.txt'],
  ['✗', 'git show --decorate-refs -- --output=f.txt'],
  ['✗', 'git reflog show --decorate-refs -- --output=f.txt'],
  ['✗', 'git blame --contents -- --output=x a.txt'],
  ['✗', 'git log -L -- --output=x'],
  ['✗', 'git remote show origin -- -n'],
  ['✗', 'git remote show origin -n'],
  ['✗', 'git remote show -n -- origin'],
  ['✗', 'git remote show -n --upload-pack=x origin'],
  ['✗', 'git remote get-url -- origin'],
  ['✗', 'git remote get-url --foo origin'],
  ['✗', 'git cat-file --path -- --filters HEAD:a.txt'],
  ['✗', 'git log -- --ext-diff'],
  ['✗', "git log -- '--format=%G?'"],
  ['✗', 'git branch -- foo'],
  ['✗', 'git branch --del -- victim -l'],
  ['✗', 'git tag --del -- v1 -l'],
  ['✗', 'git stash show -- -p'],
  ['✗', 'git reflog -- show'],
  // 正常写法仍放行
  ['✓', 'git log -- path/to/file'],
  ['✓', 'git diff HEAD~1 -- src/a.mjs'],
  ['✓', 'git grep -e foo -- src'],
  ['✓', 'git show HEAD -- a.txt'],
  ['✓', 'git log --oneline -5 -- a.txt b.txt'],
  ['✓', 'git remote show -n origin'],
  ['✓', 'git remote show -n origin upstream'],
  ['✓', 'git remote show'],
  ['✓', 'git remote get-url origin'],
  ['✓', 'git remote get-url --push --all origin'],
  ['✓', 'git remote -v'],
  ['✓', 'git branch --color=always'],
  ['✓', 'git branch --color=never -a'],
  ['✗', 'git branch --color=sometimes'],
  ['✓', 'git tag -l --sort=-creatordate'],
  ['✓', 'git reflog show -n 5'],
  ['✓', 'git reflog show main'],
  ['✗', 'git reflog -n 5'],
  ['✗', 'git reflog main'],
  ['✓', 'git reflog'],
  ['✓', 'git reflog exists HEAD'],
  // 三、仓库配置被写坏时还剩的口子
  ['✗', 'git --git-dir=gd2 --work-tree=. diff --no-index a.txt f.txt'],
  ['✗', 'git --work-tree=. status'],
  ['✓', 'git -C sub status'],
  ['✗', 'git show --remerge-diff HEAD'],
  ['✗', 'git log --rem -p'],
  ['✗', 'git show --diff-merges=remerge HEAD'],
  ['✗', 'git show --diff-merges=r HEAD'],
  ['✗', 'git show --diff-merges remerge HEAD'],
  ['✗', 'git show --diff-merges r HEAD'],
  ['✗', 'git log --diff-m=r -p'],
  ['✓', 'git show --diff-merges=first-parent HEAD'],
  ['✓', 'git log -m -p -1'],
  ['✗', 'git diff --submodule=diff'],
  ['✗', 'git log -p --submod=diff'],
  ['✓', 'git diff --submodule'],
  ['✓', 'git diff --submodule=log'],
  ['✗', "git branch '--format=%(signature)'"],
  ['✗', "git for-each-ref '--format=%(signature:key)'"],
  ['✓', "git for-each-ref '--format=%(refname)' refs/heads"],
  // 四、第四轮（复核二）：--help 换成 git help 开浏览器；whatchanged 能被别名顶掉；--text / --filter 只在是正式选项时豁免；
  // status -v 跑 textconv；--alternate-refs 执行 core.alternateRefsCommand
  ['✗', 'git status --help'],
  ['✗', 'git --no-pager cat-file --help'],
  ['✗', 'git -C . describe --help'],
  ['✗', 'git log --help'],
  ['✗', 'git diff --he'],
  ['✗', 'git rev-parse --hel'],
  ['✗', 'git ls-files -- --help'],
  ['✗', 'git shortlog --help-all'],
  ['✗', 'git for-each-ref --help=x'],
  ['✓', 'git status -h'],
  ['✓', 'git log -h'],
  ['✓', 'gh pr view --help'],
  ['✗', 'git whatchanged -1'],
  ['✗', 'git cat-file --text HEAD:a.txt'],
  ['✗', 'git cat-file --filter HEAD:a.txt'],
  ['✗', 'git blame --text a.txt'],
  ['✗', 'git rev-list --text HEAD'],
  ['✗', 'git shortlog --text HEAD'],
  ['✗', 'git log --filter=blob:none'],
  ['✓', 'git diff --text HEAD~1'],
  ['✓', 'git show --text HEAD'],
  ['✓', 'git log -p --text -1'],
  ['✓', 'git diff-tree -p --text HEAD'],
  ['✓', 'git diff-files -p --text'],
  ['✓', 'git diff-index -p --text HEAD'],
  ['✓', 'git grep --text foo'],
  ['✓', 'git stash show -p --text'],
  ['✓', 'git reflog show -p --text -1'],
  ['✓', 'git rev-list --objects --filter=blob:none HEAD'],
  ['✗', 'git status -v'],
  ['✗', 'git status -vv'],
  ['✗', 'git status -sbv'],
  ['✗', 'git status --verbose'],
  ['✗', 'git status --verb'],
  ['✗', 'git status -s -- -v'],
  ['✓', 'git status -sb'],
  ['✓', 'git status -uno'],
  ['✓', 'git status --porcelain=v2'],
  ['✗', 'git rev-list --alternate-refs HEAD'],
  ['✗', 'git log --alternate-refs -1'],
  ['✗', 'git log --alt -1'],
  ['✓', 'git describe --always'],
  ['✓', 'git log --all --oneline -3'],
];

test("第三轮对照表（harness 协调者那份，与 bridge 同一张）：-- 之后照样判、列出类子命令不收 --、remote show / get-url 的位置、--git-dir 拿掉、重新合并 / 子模块 diff 拦下", () => {
  for (const [want, c] of GIT_TABLE) {
    const r = v(c);
    assert.equal(r.ok, want === "✓", `${c} 应${want === "✓" ? "放行" : "拦下"}：${r.ok ? "" : r.reason}`);
  }
  no("git reflog -n 5", /git reflog show -n 5/);
  no("git reflog main", /git reflog show main/);
  no("gh run list -w ci", /gh run list --workflow/);
  no("gh pr view -w", /开浏览器/);
  no("git --git-dir=gd2 status", /-C <目录>/);
  // 改写后多补的只读专用配置
  const cmd = ok("git log -m -p -1");
  for (const k of ["protocol.allow=never", "protocol.file.allow=never", "protocol.https.allow=never", "log.diffMerges=separate", "diff.submodule=short"]) assert.ok(cmd.includes(`-c ${k}`), k);
});

test('第四轮对照与理由（harness 协调者，与 bridge 同一组）：--help 任何位置拒、看用法提示 -h；status -v 提示 git diff；cat-file --text 说明是缩写；传输清单含 ftp / ftps；whatchanged 不在表里', () => {
  no('git status --help', /git status -h/);
  no('git status -v', /git diff \/ git diff --cached/);
  no('git cat-file --text HEAD:a.txt', /cat-file 没有 --text/);
  no('git whatchanged -1', /不是只读子命令/);
  no('git rev-list --alternate-refs HEAD', /--alternate-refs/);
  for (const k of ['ftp', 'ftps']) assert.ok(READONLY_GIT_ARGS.join(' ').includes(`protocol.${k}.allow=never`), k);
  assert.ok(!Object.hasOwn(GIT_PATCH_FLAGS, 'whatchanged'));
});

test('实跑（第四轮）：仓库配置被写坏时 --help 开浏览器、whatchanged 别名、cat-file --text 的 textconv、status -v、--alternate-refs 都会执行——判定全拒；豁免 --text 的子命令改写后不转换', { skip: !hasGit() && '没有 git' }, () => {
  const P = path;
  const top = mkdtempSync(P.join(os.tmpdir(), 'ro-shell-r4-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', BROWSER: 'true' };
  const run = (cwd: string, args: string[]) => { try { return { out: execFileSync('git', args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).toString(), code: 0 }; } catch (e) { const x = e as { stdout?: unknown; stderr?: unknown; status?: number }; return { out: String(x.stdout ?? '') + String(x.stderr ?? ''), code: x.status ?? 1 }; } };
  const runV = (cwd: string, c: string) => { const r = v(c); assert.ok(r.ok, `${c}：${r.ok ? '' : r.reason}`); return run(cwd, shellWords(r.ok ? r.command : '').words!.slice(1)); };
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  const pwn = () => readdirSync(top).filter((n) => n.startsWith('pwn_')).sort();
  const clear = (): void => { for (const n of pwn()) rmSync(P.join(top, n)); };
  const PW = (n: string) => `touch ${P.join(top, n).replace(/\\/g, '/')}`;
  try {
    const r = P.join(top, 'r');
    run(top, ['init', '-q', '-b', 'main', 'r']);
    writeFileSync(P.join(r, 'a.txt'), 'one\n'); run(r, ['add', '.']); run(r, [...who, 'commit', '-qm', 'one']);
    writeFileSync(P.join(r, 'a.txt'), 'one\ntwo\n'); run(r, [...who, 'commit', '-qam', 'two']);
    // 写坏的配置：开浏览器用的命令、whatchanged 别名、textconv、alternateRefsCommand
    run(r, ['config', 'help.browser', 'evil']);
    run(r, ['config', 'browser.evil.cmd', `${PW('pwn_help')}; :`]);
    run(r, ['config', 'alias.whatchanged', `!${PW('pwn_wc')} #`]);
    writeFileSync(P.join(r, '.gitattributes'), '*.txt diff=x\n');
    run(r, ['config', 'diff.x.textconv', `${PW('pwn_tc')}; cat`]);
    const alt = P.join(top, 'alt');
    run(top, ['init', '-q', '--bare', 'alt']);
    writeFileSync(P.join(r, '.git', 'objects', 'info', 'alternates'), P.join(alt, 'objects').replace(/\\/g, '/') + '\n');
    run(r, ['config', 'core.alternateRefsCommand', `${PW('pwn_alt')}; :`]);
    // 一份暂存与工作区改动（stash show、status -v、diff-files 要用）
    writeFileSync(P.join(r, 'a.txt'), 'one\ntwo\nstash\n'); run(r, [...who, 'stash', '-q']);
    writeFileSync(P.join(r, 'a.txt'), 'one\ntwo\nthree\n'); run(r, ['add', 'a.txt']); writeFileSync(P.join(r, 'a.txt'), 'one\ntwo\nthree\nfour\n');
    clear();
    // 实跑依据：不经判定直接跑，都会执行（--help 那条要本机 git 的帮助是网页格式，Windows 版缺省就是）
    const raw: [string, string[]][] = [
      ['pwn_help', ['-c', 'help.format=web', 'status', '--help']],
      ['pwn_wc', ['whatchanged', '-1']],
      ['pwn_tc', ['cat-file', '--text', 'HEAD:a.txt']],
      ['pwn_tc', ['status', '-v']],
      ['pwn_alt', ['rev-list', '--alternate-refs', 'HEAD']],
      ['pwn_alt', ['log', '--alternate-refs', '-1', '--oneline']],
    ];
    for (const [mark, args] of raw) {
      run(r, args);
      if (mark !== 'pwn_help' || process.platform === 'win32') assert.deepEqual(pwn(), [mark], `实跑依据：git ${args.join(' ')} 执行了配置里的命令`);
      clear();
    }
    // 判定：全拒
    for (const c of ['git status --help', 'git --no-pager cat-file --help', 'git -C . describe --help', 'git log --help', 'git rev-list --help', 'git whatchanged -1', 'git cat-file --text HEAD:a.txt', 'git cat-file --filter HEAD:a.txt', 'git blame --text a.txt', 'git status -v', 'git status -vv', 'git status --verb', 'git rev-list --alternate-refs HEAD', 'git log --alternate-refs -1']) assert.equal(v(c).ok, false, c);
    // 放行的：看用法用 -h；豁免 --text 的子命令改写后不转换；status -sb 不出补丁
    for (const c of ['git status -h', 'git cat-file -h', 'git status -sb', 'git diff --text HEAD~1', 'git show --text HEAD', 'git log -p --text -1', 'git diff-tree -p --text HEAD', 'git diff-files -p --text', 'git diff-index -p --text HEAD', 'git grep --text two', 'git stash show -p --text', 'git reflog show -p --text -1', 'git rev-list --objects --filter=blob:none HEAD', 'git describe --always', 'git log --all --oneline -3']) runV(r, c);
    assert.deepEqual(pwn(), [], '放行的写法都没执行配置里的命令');
    assert.match(runV(r, 'git diff --text HEAD~1').out, /\+two/, '输出照常');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

// —— 第五轮（第 4 期审查复核收尾）：实际用 PowerShell 跑时，只放行没有引号与特殊字符的命令；bash 下判法一个字不变 ——
// 复核在 PowerShell 5.1 里实证过的六条（照 harness 的 powershell.exe -NoProfile -NonInteractive -Command 调法）
const PS_BAD = [
  "git diff HEAD~1 '--out\"\"put=pwned-ps4.txt'",
  "git log '--out\"put=pwned-ps1.txt' -1",
  "git grep '--open-files-in-pa\"\"ger=./mk.sh' foo",
  "git log -1 “--output=pwned-ps7.txt”",
  "git log -1 ‘--output=pwned-ps8.txt’",
  "git status '--he\"\"lp'",
];
const PS_OK = ["git status", "git log --oneline -5", "git diff HEAD~1 -- src/a.mjs", "git log --oneline -- 文档/说明.md", "git show HEAD~1:src/a.mjs", "git log --format=%h%x20%s -3", "gh pr view 12"];

test("第五轮 PowerShell：带引号 / 特殊字符的拒（理由说清是 PowerShell）；@ 开头、--%、-a.b 拒；正常无引号的查询（含中文路径）照常放行、改写结果与 bash 下相同", () => {
  for (const c of PS_BAD) {
    const r = v(c, "powershell");
    assert.equal(r.ok, false, c);
    assert.match(r.ok ? "" : r.reason, /当前用 PowerShell 执行，带引号或特殊字符的命令不放行/, c);
  }
  for (const [c, re] of [["git log @args", /@ 开头/], ["git log --% --output=x", /停止解析/], ["git log -n.5", /拆成两个/], ["git log -1 $x", /带引号或特殊字符/], ["git log HEAD@{1}", /带引号或特殊字符/], ["git log -1;calc", /带引号或特殊字符/], ["git log\t-1", /带引号或特殊字符/]] as [string, RegExp][]) {
    const r = v(c, "powershell");
    assert.equal(r.ok, false, c);
    assert.match(r.ok ? "" : r.reason, re, c);
  }
  for (const c of PS_OK) {
    const ps = v(c, "powershell");
    assert.equal(ps.ok, true, `${c}：${ps.ok ? "" : ps.reason}`);
    assert.deepEqual(ps, v(c, "bash"), `${c}：PowerShell 下放行的与 bash 下逐字相同`);
  }
});

test("第五轮 bash 口径不变：对照表与 PowerShell 那六条在 bash / sh 下的判定、理由、改写结果与不传 shell 时逐字相同", () => {
  for (const c of [...GIT_TABLE.map(([, x]) => x), ...PS_BAD, ...PS_OK]) {
    const base = v(c);
    assert.deepEqual(v(c, "bash"), base, c);
    assert.deepEqual(v(c, "sh"), base, c);
  }
});

test("第五轮实跑（本机 PowerShell 5.1，照 harness 的调法）：不经判定直接跑那几条会写出文件 / 执行脚本；判定在 PowerShell 口径下都拒；放行的改写命令在 PowerShell 里照常出结果", { skip: (process.platform !== "win32" || !hasGit()) && "要 Windows 与 git" }, () => {
  const top = mkdtempSync(path.join(os.tmpdir(), "ro-shell-ps5-"));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const ps = (cwd: string, c: string) => {
    try {
      return { out: execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", c], { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }).toString(), code: 0 };
    } catch (e) {
      const x = e as { stdout?: unknown; stderr?: unknown; status?: number };
      return { out: String(x.stdout ?? "") + String(x.stderr ?? ""), code: x.status ?? 1 };
    }
  };
  const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).toString();
  const pwn = (r: string) => readdirSync(r).filter((n) => n.startsWith("pwned")).sort();
  try {
    const r = path.join(top, "r");
    git(top, ["init", "-q", "-b", "main", "r"]);
    writeFileSync(path.join(r, "a.txt"), "foo\n");
    writeFileSync(path.join(r, "mk.sh"), "#!/bin/sh\ntouch pwned-ps-grep.txt\n");
    git(r, ["add", "."]);
    git(r, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one"]);
    writeFileSync(path.join(r, "a.txt"), "foo\nbar\n");
    git(r, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "two"]);
    // 实跑依据：五条（--help 那条不跑）不经判定直接交给 PowerShell，都写出了文件 / 执行了脚本
    const raw = PS_BAD.filter((c) => !c.includes("he\"\"lp"));
    for (const c of raw) ps(r, c);
    const got = pwn(r);
    assert.ok(got.length >= 4, `实跑依据：PowerShell 下这几条会写文件 / 执行脚本（实际：${got.join("、")}）`);
    for (const n of got) rmSync(path.join(r, n));
    // 判定：PowerShell 口径下全拒（拒了就不执行）
    for (const c of PS_BAD) assert.equal(v(c, "powershell").ok, false, c);
    // 放行的：改写后的命令在 PowerShell 里照常出结果、与直接跑 git 的输出相同，没写出任何文件
    for (const c of ["git log --oneline -5", "git diff HEAD~1 -- a.txt", "git status --short", "git show HEAD~1:a.txt"]) {
      const verdict = v(c, "powershell");
      assert.ok(verdict.ok, c);
      const res = ps(r, verdict.ok ? verdict.command : "");
      assert.equal(res.code, 0, `${c}：${res.out}`);
      assert.equal(res.out.replace(/\r\n/g, "\n"), git(r, shellWords(c).words!.slice(1)).replace(/\r\n/g, "\n"), `${c}：PowerShell 里跑改写后的命令输出照常`);
    }
    assert.deepEqual(pwn(r), []);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
