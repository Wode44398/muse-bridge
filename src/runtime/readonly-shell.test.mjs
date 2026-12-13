import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync as mkTmp } from 'node:fs';
import { tmpdir } from 'node:os';
import pathMod from 'node:path';
const require_ = createRequire(import.meta.url);
// 只读判定现在引 member-boundary.mjs（它引 config/index.mjs，第一次加载会在数据根生成 config.json）：数据根先指到临时目录
process.env.BRIDGE_DATA_ROOT = mkTmp(pathMod.join(tmpdir(), 'ro-shell-root-'));
const { readonlyCommandVerdict: v, shellWords, makeCoordinatorShellHook, GIT_PATCH_FLAGS, PATCHED_NOTE, READONLY_GIT_ARGS } = await import('./readonly-shell.mjs');
const { memberGitArgs } = await import('./member-boundary.mjs');
const HEAD = ['git', ...memberGitArgs, ...READONLY_GIT_ARGS].join(' ');   // 改写后命令的开头：关掉外部程序的那一组 -c（成员那份 + 只读查询另补的）

const ok = (c) => { const r = v(c); assert.equal(r.ok, true, `${c} 应放行：${r.reason}`); return r.command; };
const no = (c, re) => { const r = v(c); assert.equal(r.ok, false, `${c} 应拦下`); if (re) assert.match(r.reason, re); };

test('拆词：成对引号、引号里的空格；引号外的控制符和通配一律拒', () => {
  assert.deepEqual(shellWords(`git log --grep="fix(api) x" -- 'src/*.mjs'`).words, ['git', 'log', '--grep=fix(api) x', '--', 'src/*.mjs']);
  assert.match(shellWords('git log "a').error, /双引号/);
  assert.match(shellWords('git log "$HOME"').error, /双引号里/);
  assert.match(shellWords('git status\nrm -rf x').error, /换行/);
});

test('git 只读查询放行，并补上关掉外部程序的配置与 --no-optional-locks', () => {
  assert.equal(ok('git status'), `${HEAD} --no-optional-locks status`);
  assert.equal(ok('git --no-optional-locks status -s'), `${HEAD} --no-optional-locks status -s`);
  ok('git log --oneline -20 main..claude/foo-1a2b');
  ok('git diff main...claude/foo-1a2b --stat');
  ok('git -C C:/Users/x/repo/.claude/worktrees/foo diff');
  ok("git -C 'C:\\Users\\x\\repo' status");
  ok('git show HEAD~1 --stat');
  ok('git branch -a -vv');
  ok('git branch --merged main');
  ok("git branch --list 'claude/*'");
  ok('git tag -l');
  ok('git stash list');
  ok('git worktree list');
  ok('git remote -v');
  ok('git rev-parse --abbrev-ref HEAD');
  ok('git log --format=%h%x09%s -5');
});

test('git 有写副作用的一律拦', () => {
  no('git commit -m x', /不是只读/);
  no('git push origin main', /不是只读/);
  no('git checkout main', /不是只读/);
  no('git branch new-feature', /新建/);
  no('git branch -D old', /改动分支/);
  no('git tag v1.0', /新建/);
  no('git stash', /stash 只放行/);
  no('git stash pop', /stash 只放行/);
  no('git worktree add ../x', /worktree 只放行/);
  no('git remote add up https://x', /remote 只放行/);
  no('git reflog expire --all', /reflog/);
  no('git diff --output=x.patch', /写文件/);
  no('git grep -O foo', /拉起/);
  no('git -c core.pager=evil log', /全局选项/);
  no('git --exec-path=/x log', /全局选项/);
});

test('串联、管道、重定向、替换、通配、别的程序都拦', () => {
  no('git status; rm -rf .', /「;」/);
  no('git status && npm test', /「&」/);
  no('git log | head', /「\|」/);
  no('git diff > out.patch', /「>」/);
  no('git log $(whoami)', /「\$」/);
  no('git log `whoami`', /「`」/);
  no('git diff *', /「\*」/);
  no('npm test', /只放行 git \/ gh/);
  no('GIT_DIR=x git status', /只放行/);
  no('ls -la', /只放行/);
  no('git status # 注释', /「#」/);
});

test('gh 只认查看类', () => {
  ok('gh pr view 12 --json state,mergeable');
  ok('gh pr checks 12');
  ok('gh pr diff 12');
  ok('gh run view 123 --log-failed');
  ok('gh pr list --state open');
  no('gh pr merge 12', /不是查看类/);
  no('gh pr create --fill', /不是查看类/);
  no('gh api repos/x/y/pulls -X POST', /不放行/);
  no('gh pr view 12 --web', /浏览器/);
  no('gh pr checks 12 --watch', /挂着/);
  no('gh auth token', /不放行/);
});

test('钩子：只管协调者自己的 Bash，worker 照常；放行时直接允许并改写命令、不许挂后台，拦下时给原因', async () => {
  const h = makeCoordinatorShellHook();
  assert.deepEqual(await h({ tool_name: 'Bash', agent_id: 'w1', tool_input: { command: 'npm test' } }), { continue: true });
  assert.deepEqual(await h({ tool_name: 'Read', tool_input: { file_path: 'x' } }), { continue: true });
  const d = (await h({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).hookSpecificOutput;
  assert.equal(d.permissionDecision, 'deny');
  assert.match(d.permissionDecisionReason, /没跑.*只能跑只读的 git \/ gh 查询/);
  const a = (await h({ tool_name: 'Bash', tool_input: { command: 'git status', description: '看状态', run_in_background: true } })).hookSpecificOutput;
  assert.equal(a.permissionDecision, 'allow');
  assert.deepEqual(a.updatedInput, { command: `${HEAD} --no-optional-locks status`, description: '看状态', run_in_background: false });
  assert.equal(a.permissionDecisionReason, `协调者的只读查询（${PATCHED_NOTE}）`);
});

// —— 12-06 第 4 期审查 A4：长选项缩写、合并短选项、带引号的参数、-- 之后的位置参数 ——
test('危险长选项的缩写一律拒：取 = 之前的部分，只要是某个危险长选项的前缀（各取几种长度）', () => {
  const cases = {
    '--open-files-in-pager': ['--op', '--open', '--open-files', '--open-files-in-p', '--open-files-in-pager'],
    '--output': ['--ou', '--out', '--outp', '--output'],
    '--ext-diff': ['--ext', '--ext-d', '--ext-diff'],
    '--textconv': ['--textc', '--textconv'],
    '--filters': ['--filters'],
    '--show-signature': ['--show-s', '--show-sig', '--show-signature'],
    '--exec': ['--exe', '--exec'],
    '--exec-path': ['--exec-p'],
    '--upload-pack': ['--up', '--upload-pack'],
    '--receive-pack': ['--rec', '--receive-pack'],
    '--config-env': ['--conf', '--config-env'],
    '--paginate': ['--pag', '--paginate'],
    '--alternate-refs': ['--alt', '--altern', '--alternate-refs'],
  };
  for (const [full, list] of Object.entries(cases)) {
    for (const pre of list) {
      for (const sub of ['grep', 'log', 'diff', 'show']) {
        no(`git ${sub} ${pre}=x foo`, /会写文件或拉起别的程序/);
        no(`git ${sub} ${pre} x foo`, /会写文件或拉起别的程序/);
      }
    }
    assert.ok(full.startsWith(list[0]));
  }
  // 审查里实证过能执行命令的那几条
  no("git grep '--open-files-in-p=touch pwned.txt' foo", /--open-files-in-p=touch pwned.txt/);
  no('git diff --outp=x.patch', /--outp=x\.patch/);
  no('git log -p --ext-d', /--ext-d/);
  no('git show --textc HEAD', /--textc/);
  // 恰好是正常选项全名的不受影响（git 先认全名）
  ok('git diff --text HEAD~1');
  ok('git grep --text foo');
  ok('git rev-list --objects --filter=blob:none HEAD');
  ok('git diff --no-ext-diff --no-textconv HEAD~1');
  ok('git diff --output-indicator-new=+ HEAD~1');
});

test('短选项：合并写法里含 -O 就拒，带值的短选项后面粘着的值不误判', () => {
  for (const c of ['git grep -O foo', 'git grep -Ovim foo', 'git grep -iO foo', 'git grep -niO foo', 'git grep -lO foo', 'git diff -RO']) no(c, /会写文件或拉起别的程序/);
  ok('git grep -eO -- src');           // -e 带值：O 是要搜的字
  ok('git grep -ni -e TODO');
  ok('git grep -C3 -n TODO');
  ok('git grep -A2Oops foo');          // -A 带值（git 会报不是数字，但不会开分页器）
  ok('git log -SOops --oneline');      // -S 带值：搜「Oops」
  ok('git log -GOops -p');
  ok('git log -n5 --oneline');
  ok('git log -10');
  ok('git diff -U3 -M50%');
});

test('gh：缩写、合并短选项里的 -w 都拒；带值短选项的值不误判', () => {
  for (const c of ['gh pr view 12 -w', 'gh pr view -cw', 'gh pr view 12 -wc', 'gh issue view 3 --we', 'gh pr checks 12 --wat', 'gh repo view --web=true', 'gh run view 5 -w=false', "gh pr list -lwontfix"]) no(c, /浏览器|挂着/);
  ok('gh pr view 12 -c');
  ok('gh pr view 12 -Rowner/www');     // -R 带值：仓库名里的 w 不算
  ok("gh pr list -q '.[].title' --json title");
  ok('gh pr list -Swip');
  ok('gh pr view 12 --json state -t x');
});

test('带引号、引号里有空格、--opt value 与 --opt=value、-- 之后形如选项的位置参数', () => {
  assert.deepEqual(shellWords(`git grep '--open-files-in-p=touch pwned.txt' foo`).words, ['git', 'grep', '--open-files-in-p=touch pwned.txt', 'foo']);
  no(`git grep "--open-files-in-pa"=less foo`, /会写文件/);       // 引号拼出来的整词照判
  no(`git log --outp"ut=x"`, /会写文件/);
  no('git log --output x.txt', /会写文件/);
  ok("git log --grep='fix output' --oneline");
  ok("git log --format='%h %s' -3");
  no("git log --format='%h %G?' -3", /%G/);
  no('git log --pretty=%GS', /%G/);
  // 12-06 第三轮：-- 不是可靠的分界（带值的选项会把 -- 吃掉），-- 之后长得像危险选项的照样拒（误拒路径，接受）
  no("git log --oneline -- '--output=x.txt'", /会写文件/);
  no("git grep -e foo -- '-O'", /拉起/);
  no("git diff HEAD -- '--ext-diff'", /拉起/);
  // 只放行列出的子命令里带 -- 一律拒
  no("git branch -- foo", /不能带 --/);
  // 切分不了的一律拒
  no(`git log '--outp`, /单引号/);
  no('git log --format="$(id)"', /双引号里/);
});

test('不变性：原来放行的正常只读命令照旧放行；项目对话协调者的只读钩子只会更严', async () => {
  for (const c of ['git log --oneline', 'git diff --stat', 'git diff --cached --stat', 'git show HEAD --stat', 'git status -sb', 'git log --graph --decorate --all -20',
    'git blame -w -L 10,20 src/a.mjs', 'git grep -n foo -- src', 'git ls-files -m', "git for-each-ref '--format=%(refname)' refs/heads", 'gh pr view', 'gh pr view 12 --json state,mergeable',
    'gh pr checks 12', 'gh run view 123 --log-failed', 'gh pr list --state open', 'gh release list -L 5']) ok(c);
  const h = makeCoordinatorShellHook();
  const d = (await h({ tool_name: 'Bash', tool_input: { command: "git grep '--open-files-in-p=touch pwned.txt' foo" } })).hookSpecificOutput;
  assert.equal(d.permissionDecision, 'deny', '原来放行的缩写写法现在拒');
  assert.equal((await h({ tool_name: 'Bash', tool_input: { command: 'git log --oneline -5' } })).hookSpecificOutput.permissionDecision, 'allow');
});

test('实跑：判成只读的「像选项」写法在真 git 里确实不产生副作用（系统临时目录里建个小仓库）', { skip: !hasGit() && '没有 git' }, async () => {
  const { mkdtempSync, writeFileSync, readdirSync, rmSync } = await import('node:fs');
  const os = await import('node:os');
  const pathM = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const repo = mkdtempSync(pathM.join(os.tmpdir(), 'ro-shell-'));
  try {
    const git = (args) => { try { return execFileSync('git', args, { cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 }).toString(); } catch (e) { return String(e.stdout || ''); } };
    git(['init', '-q', '-b', 'main']);
    writeFileSync(pathM.join(repo, 'foo.txt'), 'foo Oops TODO\n');
    git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init']);
    const before = readdirSync(repo).sort();
    // 第三轮起 -- 之后的危险写法一律拒（见上）；这里留判成只读的几种「像选项」写法
    for (const c of ["git log --oneline -- '--output=pwned1.txt'", "git grep -e foo -- '--open-files-in-pager=touch pwned2.txt'"]) assert.equal(v(c).ok, false, c);
    const cmds = ['git grep -eO -- foo.txt', 'git log -SOops --oneline', 'git diff --text HEAD', 'git log --oneline -- foo.txt', 'git grep -e foo -- foo.txt'];
    for (const c of cmds) {
      const r = v(c);
      assert.equal(r.ok, true, c);
      const words = shellWords(r.command).words;
      git(words.slice(1));
    }
    assert.deepEqual(readdirSync(repo).sort(), before, '没有多出任何文件');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
// —— 12-06 第二轮：仓库自己的配置（fsmonitor、外部 diff、textconv、uploadpack）——
test('改写：子命令前补关掉外部程序的配置；出补丁 / 做内容转换的子命令后补开关（按实跑定的表）；用户写的原文（含引号）原样拼回', () => {
  const both = '--no-ext-diff --no-textconv';
  assert.deepEqual(Object.keys(GIT_PATCH_FLAGS).sort(), ['blame', 'diff', 'diff-files', 'diff-index', 'diff-tree', 'grep', 'log', 'reflog', 'show', 'stash']);
  assert.ok(memberGitArgs.join(' ').includes('core.fsmonitor=false'));
  assert.equal(ok('git diff HEAD~1 --stat'), `${HEAD} --no-optional-locks diff ${both} HEAD~1 --stat`);
  assert.equal(ok('git log -p -3'), `${HEAD} --no-optional-locks log ${both} -p -3`);
  assert.equal(ok('git show HEAD'), `${HEAD} --no-optional-locks show ${both} HEAD`);
  assert.equal(ok('git blame -L 1,5 a.mjs'), `${HEAD} --no-optional-locks blame ${both} -L 1,5 a.mjs`);
  assert.equal(ok('git grep -n foo'), `${HEAD} --no-optional-locks grep --no-textconv -n foo`);
  assert.equal(ok('git stash show -p'), `${HEAD} --no-optional-locks stash show ${both} -p`);
  assert.equal(ok('git stash list -p'), `${HEAD} --no-optional-locks stash list ${both} -p`);
  assert.equal(ok('git reflog show -p -1'), `${HEAD} --no-optional-locks reflog show ${both} -p -1`);
  assert.equal(ok('git reflog -p -1'), `${HEAD} --no-optional-locks reflog ${both} -p -1`);
  assert.equal(ok('git reflog exists HEAD'), `${HEAD} --no-optional-locks reflog exists HEAD`);
  assert.equal(ok('git status -sb'), `${HEAD} --no-optional-locks status -sb`);
  assert.equal(ok('git cat-file -p HEAD:a.txt'), `${HEAD} --no-optional-locks cat-file -p HEAD:a.txt`);
  // 全局选项与引号原样保留，补的配置排在最前、开关紧跟子命令
  assert.equal(ok("git -C 'C:\\x y\\repo' --no-pager log --grep='fix bug' -2"), `${HEAD} --no-optional-locks -C 'C:\\x y\\repo' --no-pager log ${both} --grep='fix bug' -2`);
  assert.equal(ok('git --no-optional-locks -C repo diff'), `${HEAD} --no-optional-locks -C repo diff ${both}`);
  // gh 不动
  assert.equal(ok('gh pr view 12'), 'gh pr view 12');
  // 关不掉 textconv 的 range-diff 不放行；remote show 连远端的写法要 -n
  no('git range-diff main...a main...b', /不是只读/);
  no('git remote show origin', /git remote show -n/);
  ok('git remote show -n origin');
  ok('git remote show');
  ok('git remote -v');
  ok('git remote get-url origin');
});

test('实跑：仓库配置里写了 fsmonitor / 外部 diff / textconv / uploadpack，改写后的只读查询都不再执行它们，正常输出还在；filter 管不到（如实钉住）', { skip: !hasGit() && '没有 git' }, async () => {
  const { mkdtempSync, writeFileSync, readdirSync, rmSync, existsSync } = await import('node:fs');
  const os = await import('node:os');
  const P = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const top = mkdtempSync(P.join(os.tmpdir(), 'ro-shell-cfg-'));
  const repo = P.join(top, 'me');
  const run = (cwd, args) => { try { return { out: execFileSync('git', args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).toString(), code: 0 }; } catch (e) { return { out: String(e.stdout || ''), code: e.status ?? 1 }; } };
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  try {
    run(top, ['init', '-q', '-b', 'main', 'up']);
    run(P.join(top, 'up'), [...who, 'commit', '-q', '--allow-empty', '-m', 'up']);
    run(top, ['init', '-q', '-b', 'main', 'me']);
    writeFileSync(P.join(repo, 'a.txt'), 'foo\n');
    writeFileSync(P.join(repo, 'b.dat'), 'one\n');
    writeFileSync(P.join(repo, '.gitattributes'), '*.dat diff=evil\n');
    run(repo, ['add', '.']);
    run(repo, [...who, 'commit', '-q', '-m', 'init']);
    writeFileSync(P.join(repo, 'a.txt'), 'foo\nbar\n');
    writeFileSync(P.join(repo, 'b.dat'), 'two\n');
    run(repo, [...who, 'commit', '-q', '-am', 'second']);
    writeFileSync(P.join(repo, 'a.txt'), 'foo\nbar\nbaz\n');
    run(repo, ['remote', 'add', 'origin', '../up']);
    // 写坏 .git/config：每一样被执行就会在仓库里建出一个 pwn_* 文件
    run(repo, ['config', 'core.fsmonitor', 'touch pwn_fsmon; false']);
    run(repo, ['config', 'diff.external', 'touch pwn_ext; true #']);
    run(repo, ['config', 'diff.evil.textconv', 'touch pwn_tc; cat']);
    run(repo, ['config', 'remote.origin.uploadpack', 'touch pwn_up; git-upload-pack']);
    const pwn = () => readdirSync(repo).filter((n) => n.startsWith('pwn_')).sort();
    const clean = () => { for (const n of pwn()) rmSync(P.join(repo, n), { force: true }); };
    // 先确认这几样不改写时确实会被执行（实跑依据）
    run(repo, ['status']); run(repo, ['diff', 'HEAD~1']); run(repo, ['show', 'HEAD']); run(repo, ['remote', 'show', 'origin']);
    assert.deepEqual(pwn(), ['pwn_ext', 'pwn_fsmon', 'pwn_tc', 'pwn_up'], '不改写时四样都会执行');
    clean();
    const cases = [
      ['git status', /a\.txt/],
      ['git diff HEAD~1', /\+bar/],
      ['git diff', /\+baz/],
      ['git show HEAD', /second/],
      ['git log -p -2', /\+bar/],
      ['git blame b.dat', /two/],
      ['git grep -n foo', /a\.txt:1:foo/],
      ['git reflog -p -1', /second/],
      ['git remote show -n origin', /origin/],
    ];
    for (const [c, expect] of cases) {
      const r = v(c);
      assert.equal(r.ok, true, c);
      const w = shellWords(r.command).words;
      const res = run(repo, w.slice(1));
      assert.match(res.out, expect, `${c} 的正常输出还在`);
      assert.deepEqual(pwn(), [], `${c} 不执行仓库配置里的外部程序`);
    }
    // 管不到：.gitattributes 的 filter.<名>.clean（比较工作区文件时会跑）——这不是这套判定能挡的，如实钉住
    writeFileSync(P.join(repo, '.gitattributes'), '*.dat diff=evil\n*.txt filter=evil\n');
    run(repo, ['config', 'filter.evil.clean', 'touch pwn_filter; cat']);
    writeFileSync(P.join(repo, 'a.txt'), 'changed\n');
    run(repo, shellWords(v('git diff').command).words.slice(1));
    assert.ok(existsSync(P.join(repo, 'pwn_filter')), 'filter 照样会跑（文件头与手册写明了管不到）');
  } finally { rmSync(top, { recursive: true, force: true }); }
});


// —— 12-06 第三轮（第 4 期审查修复的复核）——
// 三份判定（这里、harness 的协调者那份、harness 的只读降级）同一张对照表的核心这一份：✓ 放行、✗ 拦下
const GIT_TABLE = [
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

test('第三轮对照表（核心）：-- 之后照样判、列出类子命令不收 --、remote show / get-url 的位置、--git-dir 拿掉、重新合并 / 子模块 diff 拦下', () => {
  for (const [want, c] of GIT_TABLE) {
    const r = v(c);
    assert.equal(r.ok, want === '✓', `${c} 应${want === '✓' ? '放行' : '拦下'}：${r.reason || ''}`);
  }
  // 拒绝理由写成能照着改的
  no('git reflog -n 5', /git reflog show -n 5/);
  no('git reflog main', /git reflog show main/);
  const gh = v('gh run list -w ci');
  assert.equal(gh.ok, false);
  assert.match(gh.reason, /gh run list --workflow/);
  no('gh pr view -w', /开浏览器/);
  no('git --git-dir=gd2 status', /-C <目录>/);
});

test('实跑（第三轮）：复核的场景都挡住（重新合并、懒取、子模块外部 diff、--git-dir、-C 裸仓库样目录），改写后的常用查询输出照常', { skip: !hasGit() && '没有 git' }, async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } = await import('node:fs');
  const os = await import('node:os');
  const P = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const top = mkdtempSync(P.join(os.tmpdir(), 'ro-shell-r3-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const run = (cwd, args) => { try { return { out: execFileSync('git', args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).toString(), code: 0 }; } catch (e) { return { out: String(e.stdout || '') + String(e.stderr || ''), code: e.status ?? 1 }; } };
  const runV = (cwd, c) => { const r = v(c); assert.equal(r.ok, true, `${c}：${r.reason || ''}`); return run(cwd, shellWords(r.command).words.slice(1)); };
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  const pwn = () => readdirSync(top).filter((n) => n.startsWith('pwn_')).sort();
  const PW = (n) => `touch ${P.join(top, n).replace(/\\/g, '/')}`;
  try {
    // ① 重新合并的差异：merge.<驱动>.driver
    const m = P.join(top, 'm');
    run(top, ['init', '-q', '-b', 'main', 'm']);
    writeFileSync(P.join(m, 'f.txt'), 'base\n'); run(m, ['add', '.']); run(m, [...who, 'commit', '-qm', 'base']);
    run(m, ['checkout', '-qb', 'side']); writeFileSync(P.join(m, 'f.txt'), 'side\n'); run(m, [...who, 'commit', '-qam', 'side']);
    run(m, ['checkout', '-q', 'main']); writeFileSync(P.join(m, 'f.txt'), 'main\n'); run(m, [...who, 'commit', '-qam', 'main']);
    run(m, [...who, 'merge', 'side', '-m', 'merge']);
    writeFileSync(P.join(m, 'f.txt'), 'resolved\n'); run(m, ['add', '.']); run(m, [...who, 'commit', '-qm', 'merged']);
    writeFileSync(P.join(m, '.gitattributes'), '* merge=evil\n');
    run(m, ['config', 'merge.evil.driver', `${PW('pwn_merge')}; false`]);
    run(m, ['config', 'log.diffMerges', 'remerge']);
    run(m, ['log', '-m', '-p', '-1']);
    assert.deepEqual(pwn(), ['pwn_merge'], '实跑依据：不改写时 log -m 会执行合并驱动');
    rmSync(P.join(top, 'pwn_merge'));
    assert.match(runV(m, 'git log -m -p -1').out, /merged/);
    assert.match(runV(m, 'git show -m HEAD').out, /merged/);
    assert.equal(v('git show --remerge-diff HEAD').ok, false);
    assert.deepEqual(pwn(), [], '改写后不执行合并驱动');
    // ② 懒取：promisor 远端的 uploadpack
    const up = P.join(top, 'up'), c = P.join(top, 'c');
    run(top, ['init', '-q', '-b', 'main', 'up']); run(up, [...who, 'commit', '-q', '--allow-empty', '-m', 'up']);
    run(top, ['init', '-q', '-b', 'main', 'c']); run(c, [...who, 'commit', '-q', '--allow-empty', '-m', 'c']);
    run(c, ['remote', 'add', 'origin', '../up']);
    run(c, ['config', 'remote.origin.promisor', 'true']); run(c, ['config', 'extensions.partialClone', 'origin']);
    run(c, ['config', 'remote.origin.uploadpack', `${PW('pwn_lazy')}; git-upload-pack`]);
    run(c, ['config', 'protocol.file.allow', 'always']);
    const missing = '1234567890123456789012345678901234567890';
    run(c, ['cat-file', '-p', missing]);
    assert.deepEqual(pwn(), ['pwn_lazy'], '实跑依据：不改写时懒取会执行 uploadpack');
    rmSync(P.join(top, 'pwn_lazy'));
    runV(c, `git cat-file -p ${missing}`); runV(c, `git show ${missing}`); runV(c, `git log ${missing}`);
    assert.deepEqual(pwn(), [], '改写后懒取被传输开关挡住');
    assert.match(runV(c, 'git log --oneline -1').out, /c/);
    // ③ 子模块里的外部 diff
    const sub = P.join(top, 'sub'), sp = P.join(top, 'sp');
    run(top, ['init', '-q', '-b', 'main', 'sub']); writeFileSync(P.join(sub, 'a.txt'), 'a\n'); run(sub, ['add', '.']); run(sub, [...who, 'commit', '-qm', 'a']);
    run(top, ['init', '-q', '-b', 'main', 'sp']);
    run(sp, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', '../sub', 's']); run(sp, [...who, 'commit', '-qm', 'addsub']);
    writeFileSync(P.join(sp, 's', 'a.txt'), 'b\n');
    run(P.join(sp, 's'), ['config', 'diff.external', `sh -c '${PW('pwn_subext')}'`]);
    run(sp, ['config', 'diff.submodule', 'diff']);
    run(sp, ['diff', '--no-ext-diff']);
    assert.deepEqual(pwn(), ['pwn_subext'], '实跑依据：diff.submodule=diff 时子模块里的 diff 执行了 diff.external（--no-ext-diff 管不到子进程）');
    rmSync(P.join(top, 'pwn_subext'));
    assert.match(runV(sp, 'git diff').out, /Subproject commit/);
    assert.equal(v('git diff --submodule=diff').ok, false);
    assert.deepEqual(pwn(), [], '改写后子模块按 short 出，不执行');
    // ④ --git-dir 拿掉；-C 指到裸仓库样的目录被 safe.bareRepository=explicit 拒
    const gd = P.join(top, 'gd2');
    mkdirSync(gd);
    run(gd, ['init', '-q', '--bare', '.']);
    run(gd, ['config', 'core.fsmonitor', `${PW('pwn_bare')}; false`]);
    assert.equal(v('git --git-dir=gd2 --work-tree=. status').ok, false);
    const bare = runV(top, 'git -C gd2 status');
    assert.notEqual(bare.code, 0);
    assert.match(bare.out, /safe\.bareRepository/);
    assert.deepEqual(pwn(), [], '-C 裸仓库样目录：不当仓库、不执行');
    // ⑤ 改写后的常用查询输出与原命令一致（先把写坏的配置撤掉，按正常仓库比）
    run(m, ['config', '--unset', 'log.diffMerges']); run(m, ['config', '--remove-section', 'merge.evil']);
    for (const q of ['git log --oneline -5', 'git log -p -2', 'git show HEAD --stat', 'git diff HEAD~1', 'git branch -a', 'git status -s', 'git grep -n resolved', 'git blame f.txt', 'git reflog show -n 3', 'git log -m -p -1']) {
      const plain = run(m, shellWords(q).words.slice(1));
      const got = runV(m, q);
      assert.equal(got.out, plain.out, `${q} 改写后输出照常`);
    }
    assert.ok(!existsSync(P.join(top, 'pwn_merge')));
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('第四轮对照与理由（核心）：--help 任何位置拒、看用法提示 -h；status -v 提示 git diff；cat-file --text 说明是缩写；传输清单含 ftp / ftps；whatchanged 不在表里', () => {
  no('git status --help', /git status -h/);
  no('git status -v', /git diff \/ git diff --cached/);
  no('git cat-file --text HEAD:a.txt', /cat-file 没有 --text/);
  no('git whatchanged -1', /不是只读子命令/);
  no('git rev-list --alternate-refs HEAD', /--alternate-refs/);
  for (const k of ['ftp', 'ftps']) assert.ok(READONLY_GIT_ARGS.join(' ').includes(`protocol.${k}.allow=never`), k);
  assert.ok(!('whatchanged' in GIT_PATCH_FLAGS));
});

test('实跑（第四轮）：仓库配置被写坏时 --help 开浏览器、whatchanged 别名、cat-file --text 的 textconv、status -v、--alternate-refs 都会执行——判定全拒；豁免 --text 的子命令改写后不转换', { skip: !hasGit() && '没有 git' }, async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, readdirSync, rmSync } = await import('node:fs');
  const os = await import('node:os');
  const P = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const top = mkdtempSync(P.join(os.tmpdir(), 'ro-shell-r4-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', BROWSER: 'true' };
  const run = (cwd, args) => { try { return { out: execFileSync('git', args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).toString(), code: 0 }; } catch (e) { return { out: String(e.stdout || '') + String(e.stderr || ''), code: e.status ?? 1 }; } };
  const runV = (cwd, c) => { const r = v(c); assert.equal(r.ok, true, `${c}：${r.reason || ''}`); return run(cwd, shellWords(r.command).words.slice(1)); };
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  const pwn = () => readdirSync(top).filter((n) => n.startsWith('pwn_')).sort();
  const clear = () => { for (const n of pwn()) rmSync(P.join(top, n)); };
  const PW = (n) => `touch ${P.join(top, n).replace(/\\/g, '/')}`;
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
    const raw = [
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

function hasGit() { try { require_('child_process').execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true }); return true; } catch { return false; } }
