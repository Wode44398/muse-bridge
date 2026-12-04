#!/usr/bin/env node
// 发版升号：号 +1、换 versions.mjs 里的说明，同时在 src/config/changelog.json（设置里的「更新日志」）最前面插一条。
//
//   node scripts/bump-version.mjs --expect 797 --title "一句话标题" --notes-file notes.txt [--name 9.85]
//        [--title-en "One-line title"] [--notes-en-file notes-en.txt]
//     --expect   现在的号。和 versions.mjs 对不上就不动（别的会话刚升过号：先合进来再重来）
//     --title    这一版的一句话标题（更新日志里每版一行的那个，二三十个字以内）；说明正文另写
//     --notes / --notes-file   说明正文（人话，写用户看得到的变化；中文参数经 bash → PowerShell 传容易转码，长的用文件）
//     --name     新版本名，不给就是当前版本名 +0.01
//     --title-en / --notes-en / --notes-en-file   英文译文，写进 web/src/i18n/en/server.js 的「有新版本」区块
//
//   node scripts/bump-version.mjs --check
//     只核对：versions.mjs 的当前版本和 changelog.json 最新一条逐字一致。build-apk.ps1 出包前会跑它，对不上就不出包。
//
//   node scripts/bump-version.mjs --adopt [--title "一句话标题"]
//     号已经用别的办法升了（手改 versions.mjs、老的升版脚本）：把 versions.mjs 里的当前版本收进 changelog.json，
//     顺手把「// vX.YY 原 notes：…」注释收进去、从 versions.mjs 删掉（版本号和日期从 git 历史里找）。
//
// 改的都是工作区文件，不提交；跑完照常 git add 这几个文件（versions.mjs、changelog.json、en/server.js）提交。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OLD_NOTE_RE, checkConsistency, deriveTitle, escapeLit, insertRelease, nextName, parseChangelog, parseVersions,
  renderChangelog, renderVersions, today,
} from '../src/config/release-bump.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = {
  versions: path.join(root, 'src', 'config', 'versions.mjs'),
  changelog: path.join(root, 'src', 'config', 'changelog.json'),
  en: path.join(root, 'web', 'src', 'i18n', 'en', 'server.js'),
};
const read = (f) => readFileSync(f, 'utf8');
const die = (msg) => { console.error(msg); process.exit(1); };

function argsOf(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (k === 'check' || k === 'adopt') { out[k] = true; continue; }
    if (i + 1 >= argv.length) die(`--${k} 后面缺值`);
    out[k] = argv[++i];
  }
  return out;
}
const textArg = (a, k) => {
  const v = a[k + '-file'] != null ? read(path.resolve(a[k + '-file'])) : a[k];
  if (v == null) return null;
  const s = String(v).replace(/^﻿/, '').trim();
  if (/[\r\n]/.test(s)) die(`--${k} 里有换行：更新说明写成一段，分点用 ①②③`);
  return s;
};

// 英文译文插到「有新版本」区块最前（键是中文原文，tr() 按原文查；换行风格跟着文件走）
function addEnglish(pairs) {
  pairs = pairs.filter(([zh, en]) => zh && en);
  if (!pairs.length) return;
  let s = read(F.en);
  const anchor = /( {2}\/\/ ——— 手机端「有新版本」说明[^\n]*\r?\n)/;
  const m = anchor.exec(s);
  if (!m) die('web/src/i18n/en/server.js 里找不到「有新版本」区块，英文译文没写进去');
  const eol = m[1].endsWith('\r\n') ? '\r\n' : '\n';
  const lines = pairs.filter(([zh]) => !s.includes(`'${escapeLit(zh)}':`)).map(([zh, en]) => `  '${escapeLit(zh)}':${eol}    '${escapeLit(en)}',${eol}`).join('');
  s = s.replace(anchor, (x) => x + lines);
  writeFileSync(F.en, s);
}

// 「原 notes」注释里只有版本名：版本号和日期去 git 历史里找那次把版本名改成它的提交
function findInGit(name) {
  let log = '';
  try {
    log = execFileSync('git', ['-C', root, 'log', '-p', '-U0', '--format=@@@%aI', '-G', `APP_VERSION_NAME = '${name}'`, '--', 'src/config/versions.mjs'],
      { encoding: 'utf8', maxBuffer: 1 << 28 });
  } catch { return null; }
  let found = null;
  for (const chunk of log.split('@@@').filter(Boolean)) {
    if (!chunk.includes(`+export const APP_VERSION_NAME = '${name}';`)) continue;
    const code = /^\+export const APP_VERSION_CODE = (\d+);/m.exec(chunk);
    if (code) found = { code: Number(code[1]), date: chunk.slice(0, 10) };   // git log 新的在前：留最后一个 = 最早那次
  }
  return found;
}

function check() {
  const problems = checkConsistency(read(F.versions), parseChangelog(read(F.changelog)));
  if (!problems.length) { console.log('更新日志和 versions.mjs 对得上'); return; }
  console.error('更新日志（src/config/changelog.json）和 versions.mjs 对不上：');
  for (const p of problems) console.error('  · ' + p);
  console.error('修法：跑 `node scripts/bump-version.mjs --adopt --title "这一版的一句话标题"` 把当前版本收进更新日志，提交之后再出包。');
  console.error('以后升号直接用 `node scripts/bump-version.mjs --expect <现在的号> --title … --notes-file …`（见它的文件头）。');
  process.exit(1);
}

function adopt(a) {
  let src = read(F.versions);
  let list = parseChangelog(read(F.changelog));
  const v = parseVersions(src);
  // 老办法留下的「原 notes」注释：一条一版，收进更新日志（已经有的就只删注释）
  const olds = [...src.matchAll(OLD_NOTE_RE)];
  for (const m of olds) {
    const name = m[1], notes = m[2].trim();
    if (list.some((e) => e.name === name)) continue;
    const g = findInGit(name);
    if (!g) die(`「v${name} 原 notes」在 git 历史里找不到是哪个版本号，手动把它收进 changelog.json 再跑一次`);
    list = insertRelease(list, { code: g.code, name, date: g.date, title: deriveTitle(notes), notes });
    console.log(`收进 ${name}（${g.code}）`);
  }
  if (olds.length) src = src.replace(new RegExp(OLD_NOTE_RE.source + '\\r?\\n?', 'gm'), '');
  const had = list.find((e) => e.code === v.code);
  const title = textArg(a, 'title') || had?.title || deriveTitle(v.notes);
  list = insertRelease(list, { code: v.code, name: v.name, date: had?.date || today(), title, notes: v.notes });
  writeFileSync(F.versions, src);
  writeFileSync(F.changelog, renderChangelog(list));
  if (!textArg(a, 'title') && !had) console.log(`没给 --title，标题从说明里取的：「${title}」——不合适就带 --title 再跑一次`);
  const problems = checkConsistency(src, list);
  if (problems.length) die('收完还是对不上：\n  · ' + problems.join('\n  · '));
  console.log(`ok ${v.code} / ${v.name} 已在更新日志里`);
}

function bump(a) {
  const src = read(F.versions);
  const list = parseChangelog(read(F.changelog));
  const v = parseVersions(src);
  if (a.expect == null) die(`要带 --expect <现在的号>（现在是 ${v.code}）：防止和别的会话抢同一个号`);
  if (Number(a.expect) !== v.code) die(`versions.mjs 现在是 ${v.code}，不是 --expect 的 ${a.expect}：别的会话刚升过号，合进来之后用 ${v.code} 再来`);
  const before = checkConsistency(src, list);
  if (before.length) die('升号前两边就对不上，先跑 --adopt：\n  · ' + before.join('\n  · '));
  const title = textArg(a, 'title'), notes = textArg(a, 'notes');
  if (!title) die('要带 --title：这一版的一句话标题');
  if (!notes) die('要带 --notes 或 --notes-file：这一版的说明');
  if (title.length > 40) console.warn(`标题有 ${title.length} 个字，偏长：更新日志里一行放不下会折行`);
  const code = v.code + 1, name = a.name || nextName(v.name);
  const next = renderVersions(src, { code, name, notes });
  const out = insertRelease(list, { code, name, date: today(), title, notes });
  const problems = checkConsistency(next, out);
  if (problems.length) die('升完对不上（什么都没写）：\n  · ' + problems.join('\n  · '));
  writeFileSync(F.versions, next);
  writeFileSync(F.changelog, renderChangelog(out));
  addEnglish([[title, textArg(a, 'title-en')], [notes, textArg(a, 'notes-en')]]);
  console.log(`ok ${code} / ${name}`);
}

const a = argsOf(process.argv.slice(2));
if (a.check) check();
else if (a.adopt) adopt(a);
else bump(a);
