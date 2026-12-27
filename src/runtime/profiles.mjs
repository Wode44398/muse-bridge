// 个人资料：显示名与头像，按 owner 键（principal.ownerKey：主机 'admin'，成员 'u:<账号 id>'）存一份。
//
// - 显示名和登录名分开：登录名是账号库里的、要唯一、只能字母数字；显示名只在界面上用，可以写中文、可以重名，
//   留空就退回登录名（主机没有登录名，界面写 Admin）。
// - 头像存成很小的 data URL（前端裁成正方形、缩到 256 再压 JPEG，一般十几 KB），直接跟着 /api/auth 下发：
//   离线 App 跨源拿不到带鉴权的图片地址，内联进身份里最省事，也能跟着本机的登录态快照一起离线显示。
// - 文件在账号库旁边（SYSTEM_DIR），删号时由 account-lifecycle 摘掉。
import path from 'node:path';
import { SYSTEM_DIR } from '../config/index.mjs';
import { fleetManaged } from '../config/fleet.mjs';
import { fleetInstanceName } from './fleet-status.mjs';
import { HOST_OWNER } from './principal.mjs';
import { readStore, writeStore } from './system-store.mjs';

const FILE = path.join(SYSTEM_DIR, 'profiles.json');
export const NAME_MAX = 32;
// 托管实例的主人没自己起名时，用平台登记的名称。平台改名会推过来，环境变量里那份只在收到推送之前顶一下。
const managedName = fleetManaged() ? () => cleanName(fleetInstanceName() || process.env.BRIDGE_FLEET_NAME) : () => '';
// 256×256 的 JPEG 正常在 10–40 KB；给 base64 留余量，再大就是没缩过的原图
export const AVATAR_MAX = 120 * 1024;
const AVATAR_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

// 读路径每次 /api/auth 都走，按文件修改时间缓存，免得每个请求都解析一遍
let cache = null;
let cacheAt = 0;
const TTL = 2000;
function all() {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  // 读坏时拿到的是上一次读到的内容（或空表），save 会被 writeStore 拒绝，不会把它写回去
  cache = readStore(FILE, {});
  cacheAt = Date.now();
  return cache;
}
function save(map) {
  writeStore(FILE, map, 0);
  cache = map; cacheAt = Date.now();
}

/** { name, avatar }，没设过的字段是 null。 */
export function getProfile(key) {
  const p = key ? all()[key] : null;
  return { name: p?.name || (key === HOST_OWNER && managedName()) || null, avatar: p?.avatar || null };
}

// 显示名：去掉控制字符、合并空白、按字符（不是 UTF-16 码元）截到上限
export function cleanName(raw) {
  const s = String(raw ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, NAME_MAX).join('');
}

/**
 * 改资料。patch 里出现的字段才改：name 为空串 / null = 清掉（退回登录名）；avatar 为 null = 移除。
 * 返回 { ok, name, avatar } 或 { error }。
 */
export function setProfile(key, patch = {}) {
  if (!key) return { error: '未登录' };
  const map = { ...all() };
  const cur = { ...(map[key] || {}) };
  if (Object.hasOwn(patch, 'name')) {
    const n = cleanName(patch.name);
    if (n) cur.name = n; else delete cur.name;
  }
  if (Object.hasOwn(patch, 'avatar')) {
    const a = patch.avatar;
    if (a == null || a === '') delete cur.avatar;
    else {
      const s = String(a);
      if (s.length > AVATAR_MAX) return { error: '头像图片过大' };
      if (!AVATAR_RE.test(s)) return { error: '头像格式无效' };
      cur.avatar = s;
    }
  }
  if (cur.name || cur.avatar) { cur.at = Date.now(); map[key] = cur; } else delete map[key];
  save(map);
  return { ok: true, ...getProfile(key) };
}

/** 删号时调：摘掉这个人的资料。 */
export function dropProfile(key) {
  const map = all();
  if (!key || !Object.hasOwn(map, key)) return false;
  const next = { ...map }; delete next[key];
  save(next);
  return true;
}
