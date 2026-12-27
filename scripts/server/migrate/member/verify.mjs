// 导出包解开之后的核对，以及技能的聚合目录。读到的一切（包括成员自己写的内容）都按不可信处理。只用 node 自带的模块。
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const OWN = ['move-in/package.json', 'move-in/manifest.jsonl', 'move-in/report.md', 'move-in/report.json', 'move-in/account.json'];
export const say = (code, message) => Object.assign(new Error(message), { code });
export const read = f => JSON.parse(readFileSync(f, 'utf8')), maybe = (f, d) => { try { return read(f); } catch { return d; } };
export const there = f => { try { return lstatSync(f); } catch { return null; } };

export function digest(file, buf) {
  const h = createHash('sha256'), fd = openSync(file, 'r');
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}
export function* files(dir, base = '') {
  for (const e of readdirSync(join(dir, base), { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) yield* files(dir, rel); else if (e.isFile()) yield rel; else throw say('ARCHIVE_LINK', '导出包中有链接或特殊文件，未导入');
  }
}

/** 清单逐行读：文件多的成员有几十万行，整份读进来内存小的机器撑不住。清单也是包里来的，位置先验过再用 */
export function* rows(file) {
  const fd = openSync(file, 'r'), b = Buffer.allocUnsafe(256 * 1024); let rest = '', utf = new TextDecoder();
  try {
    for (let n; (n = readSync(fd, b, 0, b.length, null)) > 0;) { const part = (rest + utf.decode(b.subarray(0, n), { stream: true })).split('\n'); rest = part.pop(); for (const l of part) yield row(l); }
    if (rest) yield row(rest);
  } finally { closeSync(fd); }
}
const inside = rel => typeof rel === 'string' && !rel.includes('\0') && rel.split('/').every(s => s && s !== '.' && s !== '..');
function row(line) {
  let v; try { v = JSON.parse(line); } catch {}
  if (!Array.isArray(v) || !inside(v[0]) || OWN.includes(v[0]) || !Number.isSafeInteger(v[1]) || typeof v[2] !== 'string') throw say('ARCHIVE_FORMAT', '导出包的清单不合要求');
  return { rel: v[0], size: v[1], sha: v[2] };
}

/** 按新布局重新数一遍，和源头数出来的比 */
export function census(root, place = rel => rel) {
  const at = rel => join(root, place(rel + '/').replace(/\/$/, '')), list = (dir, re) => { try { return readdirSync(at(dir)).filter(n => re.test(n)).length; } catch { return 0; } };
  let claude = 0, codex = 0;
  try { for (const d of readdirSync(at('home/.claude/projects'))) claude += list('home/.claude/projects/' + d, /^[0-9a-f-]{36}\.jsonl$/i); } catch {}
  try { for (const f of files(at('home/.codex/sessions'))) codex += /\/rollout-[^/]+\.jsonl$/.test('/' + f); } catch {}
  return {
    'Claude 对话': claude, 'dimensio 对话': list('dimensio/sessions', /^[A-Za-z0-9-]{1,64}\.json$/), 'Codex 对话': list('codex-history', /^[0-9a-f-]{8,}\.json$/i), 'Codex 可续聊的对话': codex,
    'Antigravity 对话': Object.keys(maybe(at('agy/sessions-meta.json'), {})?.sessions || {}).length, 'Claude 工作文件夹': maybe(at('claude-projects.json'), {})?.projects?.length || 0,
    '作品': list('media', /\.json$/), '定时任务': (v => (Array.isArray(v) ? v.length : 0))(maybe(at('routines.json'), [])), '自建技能': maybe(at('extensions/registry.json'), {})?.items?.filter(x => x?.type === 'skill').length || 0,
  };
}

/** 解开的包逐个核对：少一个、多一个、内容不同、数量对不上，都不放行 */
export function verify(stage, { source, place }) {
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const pack = maybe(join(stage, OWN[0])), list = join(stage, OWN[1]), told = maybe(join(stage, 'move-in/report.json'));
  if (pack?.format !== 1 || pack.source !== source || !there(list)?.isFile() || !told?.expect) throw say('ARCHIVE_FORMAT', '不是可识别的成员导出包');
  let seen = 0, bytes = 0, missing = 0, wrong = 0, found = 0;
  for (const rel of files(stage)) if (!OWN.includes(rel)) found++;
  for (const w of rows(list)) {
    const s = there(join(stage, w.rel)); if (!s?.isFile()) { missing++; continue; }
    seen++; bytes += w.size;
    if (s.size !== w.size || digest(join(stage, w.rel), buf) !== w.sha) wrong++;
  }
  if (wrong || missing || seen !== found) throw say('ARCHIVE_DIGEST', `导出包核对不符：缺少 ${missing} 个文件，多出 ${Math.max(0, found - seen)} 个，内容不同 ${wrong} 个。未导入`);
  const expect = told.expect, counts = census(stage, place), off = Object.keys(counts).filter(k => expect[k] !== counts[k]);
  if (off.length) throw say('ARCHIVE_COUNT', '迁移前后数量不一致：' + off.map(k => `${k} ${expect[k]} → ${counts[k] ?? 0}`).join('，') + '。未导入');
  if (maybe(join(stage, place ? place('routines.json') : 'routines.json'), []).some(r => r?.enabled)) throw say('ARCHIVE_ROUTINES', '导出包中有未暂停的定时任务，未导入');

  const folders = told.folders || []; if (!Array.isArray(folders) || !folders.every(inside)) throw say('ARCHIVE_FORMAT', '导出包的清单不合要求');
  return { pack, list, told, counts, folders, files: seen, bytes };
}

/**
 * 与 src/extensions.mjs 的 rebuildAggregate 同形。那边只在登记表改动时才重建，直接放进来的技能不建这一层就不生效。
 * dir：技能目录现在在哪；home：放好之后在哪，链接要写那个位置。folder(rel)：建目录
 */
export function aggregate(dir, home, { name, description }, folder = rel => mkdirSync(join(dir, rel), { recursive: true })) {
  const items = maybe(join(dir, 'registry.json'), {})?.items; if (!Array.isArray(items)) return;
  const agg = join(dir, 'runtime/claude-plugin');
  folder('/runtime/claude-plugin/.claude-plugin'); rmSync(join(agg, 'skills'), { recursive: true, force: true }); mkdirSync(join(agg, 'skills')); rmSync(join(agg, '.claude-plugin/plugin.json'), { recursive: true, force: true });
  writeFileSync(join(agg, '.claude-plugin/plugin.json'), JSON.stringify({ name, description, version: '1.0.0' }, null, 2));
  for (const x of items) {
    if (x?.type !== 'skill' || x.scope === 'shared' || !x.enabled || !x.agents?.claude || !/^skills\/[\w.-]+$/.test(x.dir || '') || basename(x.dir).startsWith('.')) continue;
    if (existsSync(join(dir, x.dir))) symlinkSync(home + '/' + x.dir, join(agg, 'skills', basename(x.dir)), 'junction');
  }
}
