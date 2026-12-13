// Codex 官方素材（字体、Lottie、吉祥物精灵图、提示音）：运行时从本机 Codex 桌面版的安装里读，
// 绝不拷进仓库。26.1123 起网页素材拆进了单独的 webview.asar，有它就读它，没有退回 app.asar。
// 目录在第一次请求时建一次、按 asar 路径 + 大小 + 修改时间缓存（内存 + 数据目录），
// 桌面版更新后自动重建。没装桌面版或不是 Windows：一律空表，不抛。

import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { DATA_ROOT } from '@bridge/core/runtime/paths.mjs';
import { readAsarIndex, readAsarEntry } from './asar.mjs';
import { embeddedJsonObjects } from './js-string.mjs';
import { findCodexResources, forgetCodexResources } from './locate.mjs';

export const FONT_NAMES = ['OpenAISans-Regular', 'OpenAISans-Medium', 'OpenAISans-Semibold'];

// Lottie 的 nm 片段 → 对外名字。桌面版的 nm 带日期前缀（如「260625 | CGPT_Icon_Search_PJ_20x20」），所以按包含匹配。
export const LOTTIE_RULES = [
  ['hello', 'Codex_Hello_SL'],
  ['loader', 'Codex_Thinking_SL'],
  ['memory', 'Cot_Remembering'],
  ['sidebar-new-chat', 'CGPT_Icon_NewChatPencil'],
  ['sidebar-search', 'CGPT_Icon_Search'],
  ['sidebar-projects', 'CGPT_Icon_ProjectsFolder'],
  ['sidebar-tasks', 'CGPT_Icon_Tasks'],
  ['sidebar-plugins', 'CGPT_Icon_Plugins'],
  ['sidebar-library', 'CGPT_Icon_Library'],
  ['sidebar-images', 'CGPT_Icon_Images'],
  ['sidebar-more', 'CGPT_Icon_More'],
];

const ASSETS = 'webview/assets/';
const ASYNC = 'webview/assets/async/';
const MAX_CHUNK = 200 * 1024;
const SOUND_FILE = 'codex-notification.wav';
const RECHECK_MS = 60_000;
const CACHE_VERSION = 2;

export const MIME = { font: 'font/woff2', lottie: 'application/json', pet: 'image/webp', sound: 'audio/wav' };

export function lottieNameOf(nm) {
  const s = String(nm || '');
  for (const [name, part] of LOTTIE_RULES) if (s.includes(part)) return name;
  return null;
}

/** 从 asar 目录里挑字体和吉祥物（同名多版本取 v 最大的）。 */
export function pickStatic(files) {
  const fonts = {};
  const pets = {};
  const petVer = {};
  for (const [p, entry] of files) {
    if (!p.startsWith(ASSETS) || p.indexOf('/', ASSETS.length) >= 0) continue;
    const base = p.slice(ASSETS.length);
    const font = /^(OpenAISans-(?:Regular|Medium|Semibold))\.[0-9a-f]+\.woff2$/i.exec(base);
    if (font && FONT_NAMES.includes(font[1])) { fonts[font[1]] = { ...entry }; continue; }
    const pet = /^([a-z0-9-]+)-spritesheet-v(\d+)\.[0-9a-f]+\.webp$/i.exec(base);
    if (pet) {
      // 同一版本有整张精灵图和一行预览图（1536×208）两份，取体积大的那张
      const v = Number(pet[2]);
      const same = v === petVer[pet[1]] && entry.size > pets[pet[1]].size;
      if (!(pet[1] in petVer) || v > petVer[pet[1]] || same) { petVer[pet[1]] = v; pets[pet[1]] = { ...entry }; }
    }
  }
  return { fonts, pets };
}

/** 扫 async 分块里的 `JSON.parse('…')`，认出要的 Lottie（同名先到先得）。 */
export async function scanLotties(asarFile, base, files) {
  const chunks = [];
  for (const [p, entry] of files) {
    if (p.startsWith(ASYNC) && p.endsWith('.js') && entry.size > 0 && entry.size < MAX_CHUNK) chunks.push(entry);
  }
  chunks.sort((a, b) => a.offset - b.offset);
  const out = {};
  const fh = await open(asarFile, 'r');
  try {
    const BATCH = 32;
    for (let i = 0; i < chunks.length; i += BATCH) {
      const bufs = await Promise.all(chunks.slice(i, i + BATCH).map((e) => readAsarEntry(asarFile, base, e, fh).catch(() => null)));
      for (const buf of bufs) {
        if (!buf) continue;
        const src = buf.toString('utf8');
        if (!src.includes("JSON.parse('{") && !src.includes('JSON.parse("{')) continue;
        for (const text of embeddedJsonObjects(src)) {
          let obj;
          try { obj = JSON.parse(text); } catch { continue; }
          if (!obj || !Array.isArray(obj.layers)) continue;
          const name = lottieNameOf(obj.nm);
          if (name && !(name in out)) out[name] = JSON.stringify(obj);
        }
      }
    }
  } finally {
    await fh.close().catch(() => {});
  }
  return out;
}

/**
 * 给定 resources 目录建目录表。
 * @returns {Promise<{ key:string, asar:string, base:number, fonts:object, pets:object, lottie:object, sound:string|null }>}
 */
export async function buildCatalog(resourcesDir, { cacheDir = null } = {}) {
  const webview = path.join(resourcesDir, 'webview.asar');
  const asar = (await stat(webview).then((x) => x.isFile(), () => false)) ? webview : path.join(resourcesDir, 'app.asar');
  const st = await stat(asar);
  const key = `${asar}|${st.size}|${st.mtimeMs}`;
  const soundPath = path.join(resourcesDir, SOUND_FILE);
  const sound = await stat(soundPath).then((s) => (s.isFile() ? soundPath : null), () => null);
  const cacheFile = cacheDir ? path.join(cacheDir, `catalog-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)}.json`) : null;
  if (cacheFile) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
      if (cached?.v === CACHE_VERSION && cached.key === key) return { ...cached.catalog, key, asar, sound };
    } catch {}
  }
  const { base, files } = await readAsarIndex(asar);
  const { fonts, pets } = pickStatic(files);
  const lottie = await scanLotties(asar, base, files);
  const catalog = { base, fonts, pets, lottie };
  if (cacheFile) {
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(cacheFile, JSON.stringify({ v: CACHE_VERSION, key, catalog }));
    } catch {}
  }
  return { ...catalog, key, asar, sound };
}

const EMPTY = Object.freeze({ key: '', asar: '', base: 0, fonts: {}, pets: {}, lottie: {}, sound: null });

let current = null;
let checkedAt = 0;
let building = null;
let resourcesOverride = null;
let cacheDirOverride = null;

const defaultCacheDir = () => path.join(DATA_ROOT, 'codex', 'asset-cache');

async function rebuild() {
  const dir = resourcesOverride != null ? resourcesOverride : await findCodexResources();
  if (!dir) return EMPTY;
  try {
    return await buildCatalog(dir, { cacheDir: cacheDirOverride != null ? cacheDirOverride : defaultCacheDir() });
  } catch (e) {
    if (e?.code !== 'ENOENT') console.warn('[codex] 读桌面版素材失败：', e?.message || e);
    return EMPTY;
  }
}

/** 当前目录表（必要时建 / 重建）；同一时间只建一次。 */
export async function assetCatalog() {
  if (building) return building;
  const now = Date.now();
  if (current && now - checkedAt < RECHECK_MS) return current;
  building = (async () => {
    if (current && current.asar) {
      const st = await stat(current.asar).catch(() => null);
      if (st && current.key === `${current.asar}|${st.size}|${st.mtimeMs}`) { checkedAt = Date.now(); return current; }
      if (!st) forgetCodexResources();
    } else if (current && now - checkedAt < RECHECK_MS * 10) {
      // 上次没找到桌面版：别每分钟都去问一遍系统
      return current;
    }
    current = await rebuild();
    checkedAt = Date.now();
    return current;
  })().finally(() => { building = null; });
  return building;
}

/** GET /api/codex/assets/index 的内容：只列真的取得到的。 */
export async function assetIndex() {
  const c = await assetCatalog();
  return {
    fonts: FONT_NAMES.filter((n) => c.fonts[n]),
    lottie: LOTTIE_RULES.map(([n]) => n).filter((n) => c.lottie[n]),
    pets: Object.keys(c.pets).sort(),
    sounds: c.sound ? ['notification'] : [],
  };
}

/** 取一个素材的字节；没有回 null。 */
export async function readAsset(kind, name) {
  const c = await assetCatalog();
  const own = (obj) => (Object.hasOwn(obj, name) ? obj[name] : null);
  if (kind === 'lottie') { const text = own(c.lottie); return text ? Buffer.from(text, 'utf8') : null; }
  if (kind === 'sound') return name === 'notification' && c.sound ? readFile(c.sound).catch(() => null) : null;
  const entry = kind === 'font' ? own(c.fonts) : kind === 'pet' ? own(c.pets) : null;
  if (!entry) return null;
  return readAsarEntry(c.asar, c.base, entry).catch(() => null);
}

/** 测试用：指定 resources 目录与缓存目录（null 恢复默认），并清掉缓存的目录表。 */
export function _setAssetSourceForTest(resourcesDir, cacheDir = null) {
  resourcesOverride = resourcesDir;
  cacheDirOverride = cacheDir;
  current = null;
  checkedAt = 0;
}
