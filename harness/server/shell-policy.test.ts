// P4（#15、#4）：共享 shell 分词器之上的三条判定——危险命令按命令位判（K5）、Bash 规则按子命令判（A5）、
// 纯读命令在 plan / read-only 档放行（C9）。表驱动，全部走对外入口（deniedCommand、decide）。
import assert from "node:assert/strict";
import test from "node:test";
import { decide, type PermissionRules } from "./agent/permissions.ts";
import { deniedCommand } from "./tools/bash.ts";
import { toolMap } from "./tools/registry.ts";
import { parseShell } from "./tools/shell-words.ts";
import { execFileSync as execFileSyncTop } from "node:child_process";

const tools = toolMap();
const rules = (r: Partial<PermissionRules>): PermissionRules => ({ allow: r.allow ?? [], deny: r.deny ?? [], ask: r.ask ?? [] });
const bash = (command: string, mode: "auto" | "plan" | "read-only" = "auto", r?: PermissionRules) =>
  decide(mode, "Bash", tools, { command }, r);

test("K5: dangerous commands are judged at command position, not by a regex over the whole string", () => {
  // kimi 实测表（§1.5）：参数里出现这些词不是在跑它们——以前是硬拒，用户批准也没用
  const allowed = [
    "grep -rn reboot src",
    "git log --grep=shutdown",
    'echo "format c: 说明"',
    "npm run reboot-server",
    "cat > f.sh <<'EOF'\nreboot\nEOF", // here-document 正文是数据
    "ls # reboot", // 注释
    "rm -rf build dist",
    "rm -- -rf", // `--` 之后是文件名
    "rm -rf \"~\"", // 引号里的 ~ 是个叫 ~ 的目录
    "ssh host 'rm -rf /'", // 别的机器
    "docker run --rm alpine rm -rf /", // 容器里
    "adb shell rm -rf /data/local/tmp/x", // 手机上
  ];
  for (const command of allowed) assert.equal(deniedCommand(command), null, command);

  // 以前漏掉的旗标写法，和藏在包装器、命令替换、here-document、别的 shell 方言里的
  const denied = [
    "rm -fr /",
    "rm -r -f ~",
    "rm --recursive --force /",
    "rm -rf -- /",
    "/bin/rm -Rf /usr",
    'rm -rf "$HOME"',
    "rm -rf 'C:/Users/someone'",
    'bash -c "rm -rf /"',
    "npm test && rm -rf ~",
    "sudo rm -rf /",
    "env FOO=1 rm -rf ~",
    "nice -n 10 ionice -c 3 rm -rf ~/.cache/x",
    "busybox rm -rf /",
    "echo $(rm -rf /)",
    "echo `reboot`",
    "timeout 5 shutdown -h now",
    "if [ -f x ]; then rm -rf /; fi",
    "bash <<'EOF'\nreboot\nEOF", // 喂给 shell 的 here-document 是脚本
    "cat <<EOF\n$(rm -rf /)\nEOF", // 未加引号的 here-document 会展开命令替换
    "$'\\x72\\x6d' -rf /", // $'…' 里拼出来的 rm
    "cmd //c 'rd /s /q C:\\'",
    "powershell -NoProfile -Command 'Remove-Item -Recurse -Force C:\\Windows'",
    `powershell -enc ${Buffer.from("Stop-Computer", "utf16le").toString("base64")}`,
    "reg delete HKCU\\Software\\Foo /f",
    "format c: /q",
    "mkfs.ext4 /dev/sdb1",
    "shutdown /s /t 0",
    ":(){ :|:& };:",
  ];
  for (const command of denied) assert.ok(deniedCommand(command), command);
});

test("K5: what cannot be analyzed, or may delete from the root at run time, is put to the user", () => {
  // 目标运行时才知道、变量为空就落到根上（Steam 那个 bug）：转问，卡片标明是内置复核
  const steam = bash('rm -rf "$DIR/"*');
  assert.equal(steam.effect, "ask");
  assert.match(steam.rule ?? "", /高危/);
  assert.match(steam.reason, /only known at run time/);
  // 分析不了（eval 拼了运行时的值）又带高危程序名：转问
  assert.equal(bash('eval "$CMD"; rm -rf x').effect, "ask");
  // 分析不了但没有高危程序名、或者能分析且无害：照旧放行
  assert.equal(bash('bash -c "$SCRIPT"').effect, "allow");
  assert.equal(bash("rm -rf build").effect, "allow");
  // 用户点过「本会话都允许」（整条命令一字不差的 allow）就不再问
  assert.equal(bash('rm -rf "$DIR/"*', "auto", rules({ allow: ['Bash(rm -rf "$DIR/"*)'] })).effect, "allow");
});

// 2026-10-09：删自己在 C:/Users/<名>/bridge-client-build 下建的临时文件被硬拒、批准也没用。灾难级目标（根、盘符顶层、
// 家目录及以上、系统目录）照旧硬拒；更深的绝对路径改成问人——检查点救不回来，所以「本会话都允许」之外每次都问。
test("K5: recursive deletes of deep absolute paths are asked, catastrophic targets stay refused", () => {
  for (const command of [
    'rm -rf "C:/Users/someone/bridge-client-build/verify-home/config/client.json"',
    "rm -rf /c/Users/someone/proj/build",
    "rm -rf D:/Notes/tmp-out",
    "rm -rf /opt/app/cache",
    "rm -rf /tmp/dimensio-scratch/x",
    "powershell -NoProfile -Command 'Remove-Item -Recurse -Force C:\\Users\\someone\\proj\\dist'",
    "rm -rf C:/Users/someone/proj/build/*",
  ]) {
    assert.equal(deniedCommand(command), null, `not hard-denied: ${command}`);
    const d = bash(command);
    assert.equal(d.effect, "ask", `asked: ${command}`);
    assert.match(d.reason, /checkpoint cannot undo that/);
    assert.equal(bash(command, "auto", rules({ allow: [`Bash(${command})`] })).effect, "allow", "用户的 allow 规则优先");
  }
  for (const command of [
    "rm -rf C:/Users/someone",
    "rm -rf C:/Users/someone/",
    "rm -rf C:/Users",
    "rm -rf C:/Users/someone/*",
    "rm -rf D:/Notes",
    "rm -rf D:/",
    "rm -rf C:/Windows/Temp/x",
    "rm -rf 'C:/Program Files/foo'",
    "rm -rf /c/Users/someone",
    "rm -rf /c",
    "rm -rf /home/someone",
    "rm -rf /usr/local/lib/x",
    "rm -rf /etc/nginx",
    "rm -rf /tmp",
    "rm -rf /srv/*",
    "rm -rf C:/Users/someone/proj/../..",
  ]) {
    assert.ok(deniedCommand(command), `hard-denied: ${command}`);
  }
  assert.equal(bash("rm -rf build").effect, "allow", "工作区相对路径照旧放行");
});

test("A5: Bash rules are judged per sub-command — deny/ask on any, allow only when every one is covered", () => {
  // allow 前缀规则不再连带放行后面串上的命令
  const push = rules({ allow: ["Bash(git push:*)"], ask: ["Bash"] });
  assert.equal(bash("git push origin main", "auto", push).effect, "allow");
  assert.equal(bash("git push && rm -rf build", "auto", push).effect, "ask");
  assert.equal(bash("sudo git push", "auto", push).effect, "ask", "提权的子命令只认一字不差的规则");

  // deny 规则咬住串在后面、藏在包装器里的子命令
  const noRm = rules({ deny: ["Bash(rm -rf:*)"] });
  assert.equal(bash("cd x && rm -rf y", "auto", noRm).effect, "deny");
  assert.equal(bash("sudo rm -rf y", "auto", noRm).effect, "deny");
  assert.equal(bash('bash -c "rm -rf y"', "auto", noRm).effect, "deny");

  // 每条子命令都被覆盖才放行
  const ci = rules({ allow: ["Bash(git status)", "Bash(npm test:*)", "Bash([:*)"], ask: ["Bash"] });
  assert.equal(bash("npm test && git status", "auto", ci).effect, "allow");
  assert.equal(bash("if [ -f x ]; then npm test; fi", "auto", ci).effect, "allow", "关键字不算进子命令");
  assert.equal(bash("npm test && npm publish", "auto", ci).effect, "ask");

  // 带运行时的值、写文件的重定向：前缀规则不算覆盖
  const commit = rules({ allow: ["Bash(git commit:*)", "Bash(cat:*)"], ask: ["Bash"] });
  assert.equal(bash('git commit -m "$(cat msg)"', "auto", commit).effect, "ask");
  const log = rules({ allow: ["Bash(git log:*)"], ask: ["Bash"] });
  assert.equal(bash("git log > out.txt", "auto", log).effect, "ask");
  assert.equal(bash("git log 2>/dev/null", "auto", log).effect, "allow", "丢弃输出不是写文件");

  // 「本会话都允许」写下的整条原文照旧放行（里面有 * 也一样）
  const session = rules({ allow: ["Bash(ls *.ts && echo done)"], ask: ["Bash"] });
  assert.equal(bash("ls *.ts && echo done", "auto", session).effect, "allow");
});

test("C9: plain read-only commands run in plan and read-only mode; anything that writes or runs a program does not", () => {
  const reads = [
    "git status",
    "git --no-pager log -3",
    "git diff HEAD~1 -- src",
    "git branch",
    "git config --get user.name",
    "ls -la src | grep ts",
    "grep -rn foo src 2>/dev/null",
    "find . -name '*.ts' | xargs grep -l foo",
    "[[ -f x ]] && cat x",
    "cat <<'EOF'\n$(rm -rf /)\nEOF",
  ];
  const writes = [
    "npm test",
    "cd sub && git log", // ZCode 的安全阀：cd 与 git 同现不算只读
    "git -C sub status",
    "git -c core.pager=less log",
    "git branch -vD x",
    "git stash",
    "git diff --output=x.patch",
    "find . -name x -delete",
    "sort -o out.txt in.txt",
    "echo hi > f.txt",
    "cat $(rm x)",
    "sudo ls",
    "echo 'unterminated",
  ];
  for (const mode of ["plan", "read-only"] as const) {
    for (const command of reads) assert.equal(bash(command, mode).effect, "allow", `${mode}: ${command}`);
    for (const command of writes) assert.equal(bash(command, mode).effect, "deny", `${mode}: ${command}`);
  }
  // 后台跑的不降级；拒绝理由告诉模型纯读命令可以跑
  assert.equal(decide("plan", "Bash", tools, { command: "git status", background: true }).effect, "deny");
  assert.match(bash("npm test", "plan").reason, /read-only commands such as git status/);
});

// 12-06：git 危险参数的缩写、合并短选项、格式里的 %G 都不算只读（原来只按全名判，--open-files-in-p= 能执行任意命令）；
// 清单与 tools/readonly-shell.ts 的 GIT_BAD_LONG 同一份（共用 gitDangerArg）；第三轮起 -- 之后的照样判
test("C9: abbreviated or bundled dangerous git options are not read-only, before or after --", () => {
  const notRead = [
    "git grep '--open-files-in-p=touch pwned.txt' foo",
    "git grep --open foo",
    "git grep -iO foo",
    "git grep -Ovim foo",
    "git diff --outp=x.patch",
    "git diff --output x.patch",
    "git log -p --ext-d",
    "git show --textc HEAD",
    "git log --show-sig -1",
    "git log --format='%h %G?' -3",
    "git ls-remote --up=x origin",
    "git log --exe=x",
    // 第三轮：-- 不是可靠的分界（带值的选项会把 -- 吃掉），之后的照样判
    "git log --oneline -- '--output=x.txt'",
    "git grep -e foo -- '-O'",
    "git grep -e foo -e -- '--open-files-in-pager=touch pwned1.txt'",
    "git log --decorate-refs -- --output=f.txt",
    "git cat-file --path -- --filters HEAD:a.txt",
    "git show --remerge-diff HEAD",
    "git show --diff-merges remerge HEAD",
    "git diff --submodule=diff",
  ];
  const stillRead = [
    "git status",
    "git log --oneline",
    "git diff --stat",
    "git diff --cached --stat",
    "git show HEAD --stat",
    "git blame -w -L 1,5 a.ts",
    "git grep -n foo -- src",
    "git diff --text HEAD~1",
    "git rev-list --objects --filter=blob:none HEAD",
    "git diff --no-ext-diff --no-textconv HEAD~1",
    "git diff --output-indicator-new=+ HEAD~1",
    "git log --oneline -- path/to/file",
    "git grep -e foo -- src",
    "git log --format='%h %s' -3",
  ];
  for (const mode of ["plan", "read-only"] as const) {
    for (const command of notRead) assert.equal(bash(command, mode).effect, "deny", `${mode}: ${command}`);
    for (const command of stillRead) assert.equal(bash(command, mode).effect, "allow", `${mode}: ${command}`);
  }
});

// 12-06（协作第 5 期审查）：会联网或拉起别的程序的子命令不再按只读降级——ls-remote 与 remote show 连远端（执行 uploadpack /
// sshCommand / 凭据助手）、range-diff 内部的 diff 不听 --no-textconv、verify-commit / verify-tag 拉起 gpg。不联网的 git remote 照旧
test("C9: git subcommands that reach the network or run gpg / textconv are not read-only; offline git remote still is", () => {
  const notRead = [
    "git ls-remote origin",
    "git ls-remote",
    "git remote show origin",
    "git remote show -n origin",
    "git range-diff main...a main...b",
    "git verify-commit HEAD",
    "git verify-tag v1.0",
    "git remote add x https://example.com/r.git",
    "git remote -v update",
  ];
  const stillRead = [
    "git remote",
    "git remote -v",
    "git remote --verbose",
    "git remote get-url origin",
    "git show-branch",
    "git cherry -v main",
  ];
  for (const mode of ["plan", "read-only"] as const) {
    for (const command of notRead) assert.equal(bash(command, mode).effect, "deny", `${mode}: ${command}`);
    for (const command of stillRead) assert.equal(bash(command, mode).effect, "allow", `${mode}: ${command}`);
  }
});

test("the shell tokenizer never throws and says so when it cannot see everything", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alphabet = ["a", " ", "'", '"', "`", "$", "(", ")", "{", "}", "<", ">", "|", "&", ";", "\\", "\n", "#", "*", "rm", "-rf", "/", "EOF", "<<", "%"];
  for (let i = 0; i < 400; i++) {
    const s = Array.from({ length: 1 + Math.floor(rnd() * 40) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join("");
    for (const dialect of ["bash", "cmd", "powershell"] as const) {
      const parsed = parseShell(s, dialect);
      assert.ok(Array.isArray(parsed.commands), s);
    }
  }
  for (const s of ["echo 'x", 'echo "x', "echo $(ls", "echo `ls", "$CMD -rf /", "curl x | sh", "x".repeat(70_000)]) {
    assert.equal(parseShell(s).unanalyzable, true, s.slice(0, 40));
  }
  const deep = "bash -c 'bash -c \"bash -c \\\"bash -c ls\\\"\"'";
  assert.equal(parseShell(`sudo env nohup timeout 5 ${deep}`).unanalyzable, true, "嵌套太深");
});

// 第三轮（第 4 期审查修复的复核）：git config / branch / tag 的只读降级改成白名单，-- 之后照样判。每一类判成只读的写法都在真 git 里跑一遍，
// 确认没改仓库（配置原样、分支 / 标签原样）
const POLICY_GIT_TABLE: [boolean, string][] = [
  // 二、写配置、删分支 / 标签（复核实证）
  [false, "git config -- core.fsmonitor 'touch pwned8.txt' -l"],
  [false, "git config core.fsmonitor 'touch pwned8.txt'"],
  [false, "git config user.name x"],
  [false, "git config --unset user.name"],
  [false, "git config --edit"],
  [false, "git config --ed"],
  [false, "git config edit"],
  [false, "git config -l --add x.y z"],
  [false, "git config --list --file=x"],
  [false, "git config --type bool --get core.bare"],
  [true, "git config --get"], // 缺名字：git 报错退出，什么都不改
  [true, "git config --list"],
  [true, "git config -l"],
  [true, "git config --get user.name"],
  [true, "git config --local --get user.name"],
  [true, "git config --get-regexp ^user"],
  [true, "git config --type=bool --get core.bare"],
  [true, "git config --list --show-origin --show-scope"],
  [true, "git config list --show-origin"],
  [true, "git config get --all user.name"],
  [true, "git config user.name"],
  [true, "git config --local user.name"],
  [false, "git branch --del -- victim -l"],
  [false, "git branch -- foo"],
  [false, "git branch new-one"],
  [false, "git branch -D victim"],
  [false, "git branch --de victim"],
  [true, "git branch -a"],
  [true, "git branch --list 'vic*'"],
  [true, "git branch --color=always"],
  [true, "git branch --merged main"],
  [false, "git tag --del -- v1 -l"],
  [false, "git tag v2"],
  [false, "git tag -d v1"],
  [true, "git tag -l"],
  [true, "git tag --list 'v*'"],
  // 一、-- 不是可靠的分界
  [false, "git grep -e foo -e -- '--open-files-in-pager=touch pwned1.txt'"],
  [false, "git log --decorate-refs -- --output=f.txt"],
  [false, "git remote show origin -- -n"],
  [false, "git cat-file --path -- --filters HEAD:a.txt"],
  [true, "git log -- a.txt"],
  [true, "git diff HEAD~1 -- a.txt"],
  [true, "git show HEAD -- a.txt"],
  [true, "git remote get-url origin"],
  [false, "git remote get-url --foo origin"],
  [false, "git reflog -- show"],
  [true, "git reflog show -n 2"],
  // 第四轮（复核二）：--help 换成 git help 开浏览器；whatchanged 能被别名顶掉；cat-file / blame 的 --text 是 --textconv 的缩写；
  // status -v 跑 textconv；--alternate-refs 执行 core.alternateRefsCommand
  [false, "git status --help"],
  [false, "git log --help"],
  [false, "git diff --help"],
  [false, "git reflog --help"],
  [false, "git var --help"],
  [false, "git version --help"],
  [false, "git log -- --help"],
  [false, "git diff --he"],
  [false, "git whatchanged -1"],
  [false, "git cat-file --text HEAD:a.txt"],
  [false, "git cat-file --filter HEAD:a.txt"],
  [false, "git blame --text a.txt"],
  [false, "git annotate --text a.txt"],
  [false, "git rev-list --text HEAD"],
  [false, "git status -v"],
  [false, "git status -sbv"],
  [false, "git status --verbose"],
  [false, "git status --verb"],
  [false, "git rev-list --alternate-refs HEAD"],
  [false, "git log --alternate-refs -1"],
  [false, "git log --alt -1"],
  [true, "git status -h"],
  [true, "git log -h"],
  [true, "git status -sb"],
  [true, "git diff --text HEAD~1"],
  [true, "git log -p --text -1"],
  [true, "git grep --text foo"],
  [true, "git rev-list --objects --filter=blob:none HEAD"],
  [true, "git log --all --oneline -3"],
];

test("C9 第三轮：config / branch / tag 只读降级改成白名单、-- 之后照样判（对照表）；判成只读的每一类在真 git 里都不改仓库", { skip: !hasGitBin() && "没有 git" }, async () => {
  const { readOnlyCommand } = await import("./tools/shell-policy.ts");
  for (const [want, c] of POLICY_GIT_TABLE) assert.equal(readOnlyCommand(parseShell(c, "bash")), want, `${c} 应${want ? "" : "不"}算只读`);
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "sp-git-r3-"));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const run = (args: string[]) => { try { return execFileSync("git", args, { cwd: repo, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).toString(); } catch (e) { return String((e as { stdout?: unknown }).stdout ?? ""); } };
  try {
    run(["init", "-q", "-b", "main"]);
    fs.writeFileSync(path.join(repo, "a.txt"), "foo\n");
    run(["add", "."]);
    run(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one"]);
    fs.writeFileSync(path.join(repo, "a.txt"), "foo\nbar\n");
    run(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "two"]);
    run(["config", "user.name", "tester"]);
    run(["branch", "victim"]);
    run(["tag", "v1"]);
    run(["remote", "add", "origin", "../nowhere"]);
    const state = () => [fs.readFileSync(path.join(repo, ".git", "config"), "utf8"), run(["for-each-ref", "--format=%(refname)"]), fs.readdirSync(repo).sort().join(",")].join("\n---\n");
    const before = state();
    for (const [want, c] of POLICY_GIT_TABLE) {
      if (!want) continue;
      const argv = parseShell(c, "bash").commands[0].argv;
      run(argv.slice(1));
      assert.equal(state(), before, `${c}（判成只读）没改仓库`);
    }
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});
function hasGitBin(): boolean {
  try { execFileSyncTop("git", ["--version"], { stdio: "ignore", windowsHide: true }); return true; } catch { return false; }
}

// —— 第五轮（第 4 期审查复核收尾）——
test("C9 第五轮：git 的全局 --version 不再提前放行——后面的参数照常判（git --version --help 换成 git help version 会开浏览器）", async () => {
  const { readOnlyCommand } = await import("./tools/shell-policy.ts");
  const ro = (c: string) => readOnlyCommand(parseShell(c, "bash"));
  for (const c of ["git --version --help", "git --no-pager --version --help", "git --version --he", "git -P --version -- --help", "git --version --output=x"]) assert.equal(ro(c), false, c);
  for (const c of ["git --version", "git --no-pager --version", "git --version --build-options", "git version --build-options"]) assert.equal(ro(c), true, c);
});

const PS_BAD_POLICY = [
  "git diff HEAD~1 '--out\"\"put=pwned-ps4.txt'",
  "git log '--out\"put=pwned-ps1.txt' -1",
  "git grep '--open-files-in-pa\"\"ger=./mk.sh' foo",
  "git log -1 “--output=pwned-ps7.txt”",
  "git log -1 ‘--output=pwned-ps8.txt’",
  "git status '--he\"\"lp'",
];

test("C9 第五轮：实际用 PowerShell 跑时，带引号 / 特殊字符的不算只读（六条实证）；正常无引号的查询（含中文路径）照常算；bash 下对照表一条不变", async () => {
  const { readOnlyCommand } = await import("./tools/shell-policy.ts");
  const psRo = (c: string) => readOnlyCommand(parseShell(c, "powershell"), false, { shell: "powershell", command: c });
  for (const c of PS_BAD_POLICY) assert.equal(psRo(c), false, c);
  for (const c of ["git log @args", "git log --% -1", "git log -n.5", "git log --grep \"fix bug\"", "git log --grep 'fix'' bug'"]) assert.equal(psRo(c), false, c);
  for (const c of ["git status", "git log --oneline -5", "git diff HEAD~1 -- src/a.mjs", "git log --oneline -- 文档/说明.md", "ls src", "git log 'main'"]) assert.equal(psRo(c), true, c);
});

test("C9 第五轮收窄：PowerShell 下安全字符只管「判定看参数」的那几段（git、带 UNSAFE_ARGS 条目的）；不看参数的只读命令带引号、管道照常算；弯引号 / 单独的回车 / here-string 整条不算", async () => {
  const { readOnlyCommand } = await import("./tools/shell-policy.ts");
  const psRo = (c: string) => readOnlyCommand(parseShell(c, "powershell"), false, { shell: "powershell", command: c });
  const bashRo = (c: string) => readOnlyCommand(parseShell(c, "bash"));
  // 原来（bash 口径）就算只读、不看参数的：PowerShell 下带引号、带空格、管道照常算
  for (const c of ["cat \"a b.txt\"", "cat 'a b.txt'", "ls src | sort", "dir 'C:/Program Files'", "grep -rn 'foo bar' src", "echo \"hello world\"", "head -n 5 \"说明 文档.md\"", "ls | sort | uniq"]) {
    assert.equal(bashRo(c), true, `${c}（bash 下原来就算只读）`);
    assert.equal(psRo(c), true, c);
  }
  // 带 UNSAFE_ARGS 条目的带引号 / 空格 / 特殊字符：不算（走审批）；不带的照常算
  for (const c of ["sort \"a b.txt\"", "sort 'a\"\"b.txt'", "find . -name \"x y\"", "uniq 'a b'", "ls | sort -r \"x y\"", "rg 'foo bar' src"]) assert.equal(psRo(c), false, c);
  for (const c of ["sort a.txt", "find . -name x.md", "rg foo src", "ls | sort -r"]) assert.equal(psRo(c), true, c);
  // PowerShell 与分词对命令分隔认法不一样的写法（照 harness 的调法实跑：PowerShell 多跑了后面那条 New-Item）：整条不算
  for (const c of ["cat 'a\u2019 ; New-Item -ItemType File x ; \u2018 b'", "cat \"a\u201D ; New-Item -ItemType File x ; \u201C b\"", "cat a\rNew-Item -ItemType File x", "cat @'\n'\n'@ ; New-Item x ; 'y'", "cat \u201Ca b\u201D"]) {
    assert.equal(psRo(c), false, JSON.stringify(c));
  }
  // 反斜杠接引号、反引号：分词按 PowerShell 方言认，与 PowerShell 一致（拆出了 New-Item，本来就不算只读）
  for (const c of ["cat \"a\\\" ; New-Item -ItemType File x ; \"b\"", "cat `'a ; New-Item -ItemType File x ; b`'"]) {
    assert.ok(parseShell(c, "powershell").commands.some((x) => x.name === "new-item"), c);
    assert.equal(psRo(c), false, c);
  }
  // 换行后面的 CRLF 不算单独的回车
  assert.equal(psRo("ls src\r\nls docs"), true);
  // bash / sh：传不传 shell，结果都与原来一样
  for (const c of [...POLICY_GIT_TABLE.map(([, x]) => x), ...PS_BAD_POLICY]) {
    const base = readOnlyCommand(parseShell(c, "bash"));
    assert.equal(readOnlyCommand(parseShell(c, "bash"), false, { shell: "bash", command: c }), base, c);
    assert.equal(readOnlyCommand(parseShell(c, "bash"), false, { shell: "sh", command: c }), base, c);
  }
  for (const [want, c] of POLICY_GIT_TABLE) assert.equal(readOnlyCommand(parseShell(c, "bash"), false, { shell: "bash", command: c }), want, c);
});

test("C9 第五轮收窄实跑（本机 PowerShell 5.1，照 harness 的调法）：弯引号 / 单独的回车让 PowerShell 多跑了一条 New-Item——分词只看到 cat，现在整条不算只读", { skip: process.platform !== "win32" && "要 Windows 的 PowerShell" }, async () => {
  const { readOnlyCommand } = await import("./tools/shell-policy.ts");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "sp-ps-split-"));
  try {
    fs.writeFileSync(path.join(top, "a"), "x");
    const cases = [
      "cat 'a’ ; New-Item -ItemType File pwned-s1.txt ; ‘ b'",
      "cat \"a” ; New-Item -ItemType File pwned-d1.txt ; “ b\"",
      "cat a\rNew-Item -ItemType File pwned-cr.txt",
    ];
    for (const c of cases) {
      const parsed = parseShell(c, "powershell");
      assert.deepEqual(parsed.commands.map((x) => x.name), ["cat"], `分词只看到 cat：${JSON.stringify(c)}`);
      assert.equal(readOnlyCommand(parsed), true, "不看 shell 时（上一版之前）会判成只读");
      assert.equal(readOnlyCommand(parsed, false, { shell: "powershell", command: c }), false, JSON.stringify(c));
      spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", c], { cwd: top, windowsHide: true, timeout: 60_000 });
      const made = fs.readdirSync(top).filter((n) => n.startsWith("pwned"));
      assert.equal(made.length, 1, `实跑依据：PowerShell 把后面的 New-Item 也跑了（${JSON.stringify(c)}）`);
      for (const n of made) fs.rmSync(path.join(top, n));
    }
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});
