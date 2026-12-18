import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gitInvocation } from '@bridge/core/runtime/member-boundary.mjs';
import { authorizeProjectPath, getProject } from '../codex-projects.mjs';

const run = promisify(execFile);
const fail = (msg, status = 400) => { throw Object.assign(new Error(msg), { status }); };
const busy = new Set();
const sha = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const split = s => s.split('\0').filter(Boolean);
const stale = () => fail('文件或分支已变更，请刷新后重试。', 409);

async function git(cwd, ...args) {
  const inv = gitInvocation(cwd, ['--literal-pathspecs', '-c', 'core.quotepath=false', ...args], process.env,
    { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' });
  try {
    const { stdout } = await run('git', inv.args, { cwd, windowsHide: true, env: inv.env, timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  } catch (e) {
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') fail('差异过大，无法预览。', 413);
    fail('Git 操作失败，请检查仓库状态和文件权限。', 409);
  }
}

async function checkPath(ws, file) {
  if (typeof file !== 'string' || !file || /[\\:\0]/.test(file) || file.split('/').some(p => !p || p === '.' || p === '..' || /^\.git$/i.test(p))) fail('文件路径无效');
  let p = ws;
  for (const name of file.split('/')) {
    p = path.join(p, name);
    let st;
    try { st = await lstat(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    if (st.isSymbolicLink()) fail('不支持通过符号链接操作文件。');
    if (p === path.join(ws,file)) {
      if (!st.isFile()) fail('请选择单个文件');
      return st;
    }
  }
}

async function overview(ws, offset) {
  const ref = (await git(ws, 'rev-parse', '--show-prefix')).trimEnd();
  const [unstaged, changes, log, branch] = await Promise.all([
    // Windows 恢复文件后 stat 缓存可能仍报告 M，实际差异为空时不能让用户提交空更改。
    git(ws, 'diff', ...diffArgs, '--name-only', '-z', '--', '.'),
    git(ws, 'status', '--porcelain=v1','-z','--no-renames','--untracked-files=all','--','.'),
    git(ws, 'log', '--max-count=51','--skip='+offset,'--format=%H%x00%ct%x00%s','--','.').catch(async e => {
      if (await git(ws, 'rev-parse','--verify','HEAD').catch(() => '')) throw e;
      return '';
    }),
    git(ws, 'rev-parse','--abbrev-ref','HEAD').catch(() => ''),
  ]);
  const actual = new Set(split(unstaged));
  const files = split(changes).filter(s => !s.startsWith(' M') || actual.has(s.slice(3+ref.length))).filter(s => s.slice(3).startsWith(ref)).map(s => ({ status: s.slice(0,2), file: s.slice(3+ref.length) }));
  const commits = log.trimEnd().split('\n').filter(Boolean).map(line => {
    const [rev, time, text] = line.split('\0');
    return { rev, at: Number(time)*1000, text };
  });
  return { repo: true, branch: branch.trim(), files, commits: commits.slice(0,50), more: commits.length > 50 };
}

async function revisionFiles(ws, rev) {
  if (!sha.test(rev) || await git(ws, 'rev-list', '-1', rev, '--', '.').then(x => x.trim()) !== rev) fail('提交不存在');
  await git(ws, 'merge-base', '--is-ancestor', rev, 'HEAD');
  const names = await git(ws,'diff-tree','--root','--first-parent','-m','--no-commit-id','-r','--relative','--no-renames','--name-only','-z',rev,'--','.');
  return [...new Set(split(names))];
}

const diffArgs = ['--no-ext-diff','--no-textconv','--no-renames','--relative'];
async function preview(ws, file, rev) {
  const st = await checkPath(ws, file);
  if (st?.size > 4*1024*1024) fail('差异过大，无法预览。',413);
  const bytes = st ? await readFile(path.join(ws,file)) : Buffer.alloc(0);
  const [head, status, index, branch] = await Promise.all([
    git(ws,'rev-parse','--verify','HEAD').catch(() => ''),
    git(ws,'status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--',file),
    git(ws,'ls-files','--stage','-z','--',file),
    git(ws,'symbolic-ref','-q','HEAD').catch(() => ''),
  ]);
  const token = createHash('sha256').update(JSON.stringify([ws,file,rev,head,branch,status,index,!!st,st?.mode])).update(bytes).digest('hex');
  const state = status.slice(0,2);
  if (/U|AA|DD/.test(state) || /^(160000|120000) /.test(index)) fail('请先处理冲突、子模块或符号链接。');
  const binary = bytes.includes(0);
  const added = state === '??';
  if (!rev && !state) stale();
  if (rev && !(await revisionFiles(ws,rev)).includes(file)) fail('该文件不在本次提交中');
  const target = (rev || head.trim()) && await git(ws, 'ls-tree','-z',rev || head.trim(),'--',file);
  const exists = /^100(644|755) blob /.test(target);
  let diff;
  if (rev) diff = await git(ws,'show','--format=','--diff-merges=first-parent',...diffArgs,rev,'--',file);
  else if (added || !head) diff = binary ? '' : bytes.toString().split('\n').map(x => '+'+x).join('\n');
  else diff = await git(ws,'diff',...diffArgs,'HEAD','--',file);
  const compare = rev && exists && !added ? await git(ws,'diff',...diffArgs,'-R',rev,'--',file) : '';
  const isBinary = binary || /Binary files .* differ/.test(diff + compare);
  return { token, diff, compare, binary: isBinary, state, canCommit: !rev && !isBinary && !!diff,
    canRestore: !!exists && (rev || !!diff) && !isBinary && !added && (rev ? !!compare : state[1] !== ' ' && state[0] === ' ') };
}

export async function projectGit(ctx, body) {
  const p = getProject(ctx.codexProjects, body.project);
  if (!p || p.removed) fail('项目不存在或无权访问',403);
  const ws = authorizeProjectPath(ctx,p.path);
  const { op, file, rev = '' } = body;
  const root = await git(ws,'rev-parse','--show-toplevel').catch(() => '');
  if (!root) return op === 'overview' ? { repo: false, commits: [], files: [] } : fail('当前项目未使用 Git');
  const lock = authorizeProjectPath(ctx, root.trimEnd());
  if (op === 'overview') return overview(ws, Math.max(0,Math.trunc(Number(body.offset)||0)));
  if (op === 'files') return { files: await revisionFiles(ws,rev) };
  if (op === 'preview') return preview(ws,file,rev);
  if (op !== 'restore' && op !== 'commit') fail('不支持此操作');
  if (busy.has(lock)) fail('仓库正在更新，请稍后重试。',409);
  busy.add(lock);
  try {
    const now = await preview(ws,file,rev);
    if (now.token !== body.token) stale();
    if (op === 'restore') {
      if (!now.canRestore) stale();
      await git(ws,'restore','--source='+(rev || 'HEAD'),'--worktree','--',file);
    } else {
      const message = String(body.message || '').trim();
      if (!now.canCommit || !message || message.length > 500 || message.includes('\0')) fail('请输入有效的提交说明');
      // --only 永远不夹带别的会话已经暂存的文件。新增文件先声明意图，失败时撤掉该空条目。
      if (now.state === '??') await git(ws,'add','-N','--',file);
      try { await git(ws,'commit','--only','-m',message,'--',file); }
      catch (e) {
        if (now.state === '??' && !(await git(ws,'diff','--cached','--name-only','--',file))) {
          await git(ws,'rm','--cached','--quiet','--',file).catch(() => {});
        }
        throw e;
      }
    }
    return { ok: true };
  } finally { busy.delete(lock); }
}
