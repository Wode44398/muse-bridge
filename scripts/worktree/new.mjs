// worktree.mjs new：建树、挂联接。
import fs from 'node:fs';
import path from 'node:path';
import { git, gitOut, refExists } from './git.mjs';
import { APK_COPIES, APK_LINKS, DEFAULT_LINKS, copyFiles, createLinks } from './links.mjs';
import { BRANCH_PREFIX, DIR_PREFIX } from './roles.mjs';

export async function newWorktree({ repo, name, base = 'main', detach = false, dir, branch, apk = false, links = [], log = () => {} }) {
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`名字只能用字母、数字、点、下划线、连字符：${name ?? '（空）'}`);
  }
  const parent = path.resolve(dir || path.dirname(repo));
  const wtPath = path.join(parent, DIR_PREFIX + name);
  const branchName = detach ? null : (branch || BRANCH_PREFIX + name);

  // 几条会话常同时起同名的树，mkdir / worktree add 不会替你发现已有的东西。
  if (fs.existsSync(wtPath)) throw new Error(`${wtPath} 已存在，换个名字（可能是别的会话建的）`);
  if (branchName && await refExists(repo, `refs/heads/${branchName}`)) {
    throw new Error(`分支 ${branchName} 已存在，换个名字或用 --branch 指定`);
  }
  const baseSha = (await git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd: repo, allowFail: true })).stdout.trim();
  if (!baseSha) throw new Error(`找不到基线 ${base}`);

  const args = ['worktree', 'add'];
  if (branchName) args.push('-b', branchName); else args.push('--detach');
  args.push(wtPath, baseSha);
  await git(args, { cwd: repo });
  log(`已建 ${wtPath}（${branchName ? `分支 ${branchName}` : '游离 HEAD'}，基线 ${base} = ${baseSha.slice(0, 8)}）`);

  const rels = [...DEFAULT_LINKS, ...(apk ? APK_LINKS : []), ...links];
  const linkResults = createLinks(repo, wtPath, [...new Set(rels)]);
  for (const r of linkResults) {
    log(r.status === 'linked' ? `  联接 ${r.rel} → ${r.target}` : `  跳过 ${r.rel}：${r.reason}`);
  }
  const copyResults = apk ? copyFiles(repo, wtPath, APK_COPIES) : [];
  for (const r of copyResults) log(r.status === 'copied' ? `  拷贝 ${r.rel}` : `  跳过拷贝 ${r.rel}：${r.reason}`);

  return { path: wtPath, branch: branchName, base: baseSha, links: linkResults, copies: copyResults, head: await gitOut(['rev-parse', 'HEAD'], { cwd: wtPath }) };
}
