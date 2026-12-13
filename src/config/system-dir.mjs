// 账号数据目录（SYSTEM_DIR：账号与密码哈希、邀请码、登录会话、用量、审计……）放在哪。
//
// 缺省是 <usersRoot>/_system，跟成员目录在一起。可以单独指到别处（环境变量 BRIDGE_SYSTEM_DIR > config.json 的
// systemDir，写法与 usersRoot 相同）：成员目录放 NAS 时，NAS 睡眠或抖动不再让所有人登录不了；把用户根挂给成员看的
// 部署，也不会让人看到别人的密码哈希。
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const LEGACY_SYSTEM_DIR_NAME = '_system';

export function resolveSystemDir({ env = process.env, config = {}, usersRoot }) {
  return env.BRIDGE_SYSTEM_DIR || config.systemDir || path.join(usersRoot, LEGACY_SYSTEM_DIR_NAME);
}

const fold = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
const inside = (root, p) => { const b = fold(root); const a = fold(p); return a.startsWith(b.endsWith(path.sep) ? b : b + path.sep); };

// 不合法的配置，返回原因，合法返回 ''：
//   · 两个目录一样（账号文件和成员目录混在一层，成员名能撞上 audit 这类子目录），或者用户根在账号数据目录里面；
//   · 放在用户根里面、第一层名字不以 _ 开头：那一层可能就是某个成员的目录（principal.mjs 约定用户根下 _ 开头的名字
//     留给系统、账号名不许以 _ 开头），成员能在文件面板里读写别人的密码哈希、改自己的权限。
export function systemDirProblem(usersRoot, systemDir) {
  if (fold(usersRoot) === fold(systemDir)) return '账号数据目录不能就是用户根';
  if (inside(systemDir, usersRoot)) return '用户根不能放在账号数据目录里面';
  const first = systemDirMemberName(usersRoot, systemDir);
  if (first && !first.startsWith('_')) return `账号数据目录放在用户根里时，第一层目录名要以 _ 开头（现在是 ${first}，可能和成员目录重名）`;
  return '';
}

// 账号数据目录配在用户根里面时占掉的第一层名字（小写；不在用户根里返回 ''）。
// 这一层不是谁的账号目录：建号、导入、删号都要避开（systemDirProblem 已要求它以 _ 开头，这里再挡一层）。
export function systemDirMemberName(usersRoot, systemDir) {
  if (!inside(usersRoot, systemDir)) return '';
  const rel = path.relative(path.resolve(usersRoot), path.resolve(systemDir));
  return rel.split(/[\\/]+/)[0].toLowerCase();
}

const isEmptyDir = (dir) => { try { return readdirSync(dir).length === 0; } catch (e) { return !!(e && e.code === 'ENOENT'); } };

// 复制成功后写在旧目录里的标记：旧目录从此是过期副本。没有它，新目录以后被清空、或者单独挂载的盘开机时没挂上，
// 下次启动都会把过期的旧库静默复制回去（删掉的账号、旧密码、用过的邀请码全回来）。
export const MOVED_MARKER = 'MOVED-TO.json';
export function readMovedMarker(legacyDir) {
  try { const m = JSON.parse(readFileSync(path.join(legacyDir, MOVED_MARKER), 'utf8')); return m && typeof m.to === 'string' ? m : null; }
  catch { return null; }
}

// 第一次换到新位置：新目录不存在或是空的、老位置 <usersRoot>/_system 里有东西且没有迁出标记，就整份复制过去
// （老目录不删，随时能改回去），然后在老目录里写迁出标记。
// 先复制到旁边的临时目录再改名：复制到一半失败不会留下半份账号库（下次启动看到「新目录不空」就再也不复制了）。
// 有迁出标记而新目录缺失或为空：不复制，返回 error 让启动停下。
// 改回老位置（systemDir 就是 <usersRoot>/_system）时删掉标记：老目录重新是正本。
// 返回 { copied, from?, error? }；没有要做的返回 { copied: false }。
export function seedSystemDir({ systemDir, usersRoot, log = console.log }) {
  const legacy = path.join(usersRoot, LEGACY_SYSTEM_DIR_NAME);
  const marker = readMovedMarker(legacy);
  if (fold(legacy) === fold(systemDir)) {
    if (marker) {
      try { rmSync(path.join(legacy, MOVED_MARKER), { force: true }); } catch {}
      log(`[账号数据] 账号数据目录改回了 ${legacy}，删掉迁出标记；这里的内容停在当初迁到 ${marker.to} 的那一刻，之后在那边的改动不会带回来。`);
    }
    return { copied: false };
  }
  if (!isEmptyDir(systemDir)) return { copied: false };
  if (marker) {
    return { copied: false, from: legacy, error: `账号数据目录是空的或不存在；${legacy} 已在 ${marker.at || '之前'} 迁到 ${marker.to}，里面是过期副本，不再自动复制。确认盘已挂上、路径没写错；确实要从旧目录恢复，删掉其中的 ${MOVED_MARKER} 再启动` };
  }
  if (!existsSync(legacy) || isEmptyDir(legacy)) return { copied: false };
  const tmp = `${path.resolve(systemDir)}.seed-${process.pid}`;
  try {
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(path.dirname(path.resolve(systemDir)), { recursive: true });
    cpSync(legacy, tmp, { recursive: true, errorOnExist: false });
    if (existsSync(systemDir)) rmdirSync(systemDir);   // 只删空目录：上面确认过是空的
    renameSync(tmp, systemDir);
  } catch (e) {
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
    return { copied: false, from: legacy, error: String((e && e.message) || e) };
  }
  try { writeFileSync(path.join(legacy, MOVED_MARKER), JSON.stringify({ to: path.resolve(systemDir), at: new Date().toISOString() }, null, 2)); }
  catch (e) { log(`[账号数据] 没能在 ${legacy} 写迁出标记（${(e && e.message) || e}）：以后新目录若被清空，启动时会再从旧目录复制一次`); }
  log(`[账号数据] 已把 ${legacy} 复制到新的账号数据目录 ${systemDir}。旧目录原样保留（改回原位置即可回退）；确认新位置正常后，可以手动删掉旧目录，免得成员目录里还留着一份密码哈希。`);
  return { copied: true, from: legacy };
}
