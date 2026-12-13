// 版本卡 = 图像续改链（studio.views.image.turns）的纯逻辑：哪几格、每格是哪一版、它是怎么来的、比例怎么写。
// 一轮（turn）可能出好几件：SVG 分层回 SVG + 一张 PNG 预览（同一个任务）——这两件算一版，SVG 是这一版，PNG 挂在它身上
// （下载 PNG、接着改都用它）。从墙上重新打开时每件作品各成一轮，所以按任务号（jobId）跨轮归并。

export const isSvg = (a) => /svg/i.test(String(a?.mime || '')) || /\.svg(?:[?#]|$)/i.test(String(a?.url || '').split('&')[0]);
export const isLive = (turn) => turn?.state === 'queued' || turn?.state === 'running';

/**
 * 链上的格子：[{ kind: 'ver', key, asset, png, turn, n } | { kind: 'live', key, turn, n } | { kind: 'fail', key, turn, n }]
 * 版本按出现顺序编号 1…；后面依次是没成的空样（打叉）、在跑的空样（晕着墨），号接着往下排——
 * 没成的那一版不进版本链（样稿 bench.js 的 commit），不夹在版本中间、不挤动已有版本的号。取消了的轮次不出格子。
 */
export function chainSlots(turns) {
  const list = turns || [];
  const svgJobs = new Map();   // jobId → 这一任务出的 SVG 作品
  for (const tn of list) for (const a of tn.assets || []) if (a?.jobId && isSvg(a) && !svgJobs.has(a.jobId)) svgJobs.set(a.jobId, a);
  const slots = [];
  const byId = new Map();
  let nv = 0;
  for (const tn of list) {
    const assets = tn.assets || [];
    if (assets.length) {
      for (const a of assets) {
        if (!a?.id) continue;
        const svg = a.jobId ? svgJobs.get(a.jobId) : null;
        if (svg && svg.id !== a.id && !isSvg(a)) {
          // SVG 的 PNG 预览：挂到那一版上，不另成一格
          const host = byId.get(svg.id);
          if (host) host.png ||= a; else byId.set('png:' + svg.id, a);
          continue;
        }
        const s = { kind: 'ver', key: a.id, asset: a, png: isSvg(a) ? byId.get('png:' + a.id) || null : null, turn: tn, n: ++nv };
        byId.set(a.id, s);
        slots.push(s);
      }
    } else if (isLive(tn)) slots.push({ kind: 'live', key: 'j:' + (tn.jobId || slots.length), turn: tn });
    else if (tn.state === 'error') slots.push({ kind: 'fail', key: 'e:' + (tn.jobId || slots.length), turn: tn });
  }
  const out = [...slots.filter((s) => s.kind === 'ver'), ...slots.filter((s) => s.kind === 'fail'), ...slots.filter((s) => s.kind === 'live')];
  let k = nv;
  for (const s of out) if (s.kind !== 'ver') s.n = ++k;
  return out;
}

export const versOf = (slots) => (slots || []).filter((s) => s.kind === 'ver');

/** 某件作品落在哪一版上（PNG 预览算它那一版） */
export function verOf(slots, id) {
  if (!id) return null;
  for (const s of slots || []) if (s.kind === 'ver' && (s.asset.id === id || s.png?.id === id)) return s;
  return null;
}

/** 改图时拿哪一件当「改这张图」：SVG 版用它的 PNG 预览（后端不收 SVG 当改图对象），没有预览就不能改 */
export const editSource = (ver) => (!ver ? null : isSvg(ver.asset) ? ver.png || null : ver.asset);

/** 这一版是从哪一版改出来的：作品血缘里记的上一件（在链上的），否则链上前一版 */
export function parentOf(slots, ver) {
  if (!ver) return null;
  const vers = versOf(slots);
  const p = ver.asset?.parents?.[0];
  const hit = p ? verOf(vers, p) : null;
  if (hit && hit !== ver) return hit;
  const i = vers.indexOf(ver);
  return i > 0 ? vers[i - 1] : null;
}

/**
 * 这一版是怎么来的：{ k, arg }。k ∈ gen | edit | select | cutout | vector | reframe | upscale。
 * 本页发的轮次记着工具（turn.tool）；从墙上重新打开的按参数认（放大 / SVG / 透明背景 / 任务里带蒙版）。
 */
export function opOf(ver, job = null) {
  if (!ver) return { k: 'gen', arg: '' };
  const tn = ver.turn || {};
  const p = ver.asset?.params || job?.params || {};
  if (tn.tool) return { k: tn.tool, arg: tn.toolArg || '' };
  if (p.task === 'upscale') return { k: 'upscale', arg: p.imageSize || '' };
  if (p.task === 'svg' || isSvg(ver.asset)) return { k: 'vector', arg: '' };
  if (p.background === 'transparent') return { k: 'cutout', arg: '' };
  if ((job?.inputs || []).some((x) => x.role === 'mask')) return { k: 'select', arg: '' };
  return { k: ver.n > 1 || (ver.asset?.parents || []).length ? 'edit' : 'gen', arg: '' };
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/** 比例的写法：作品记的比例和像素对得上（差 1% 以内）就写它，否则按像素约分；约不成小整数比写小数 */
const COMMON = [[1, 1], [4, 5], [5, 4], [3, 4], [4, 3], [2, 3], [3, 2], [9, 16], [16, 9], [9, 21], [21, 9], [1, 2], [2, 1], [1, 4], [4, 1], [1, 8], [8, 1]];
export function ratioLabel(w, h, hint = '') {
  w = Math.round(Number(w) || 0); h = Math.round(Number(h) || 0);
  if (!(w > 0 && h > 0)) return '';
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(hint || ''));
  if (m && Math.abs(Number(m[1]) / Number(m[2]) - w / h) / (w / h) < 0.01) return hint;
  const d = gcd(w, h);
  if (w / d <= 32 && h / d <= 32) return `${w / d}:${h / d}`;
  // 模型出的图常常只是「接近」某个常用比例（1440×1808 ≈ 4:5）：差 1.5% 以内就写常用的那个，不写「1:1.26」
  const near = COMMON.find(([a, b]) => Math.abs(a / b - w / h) / (w / h) < 0.015);
  if (near) return `${near[0]}:${near[1]}`;
  const r = w / h;
  return r >= 1 ? `${r.toFixed(2)}:1` : `1:${(1 / r).toFixed(2)}`;
}

/** 左上胶囊的作品名：链上第一版的提示词，取第一行、压空白（放不下由外壳右缘渐隐） */
export function crumbTitle(slots) {
  const first = versOf(slots)[0]?.asset;
  return String(first?.prompt || '').split(/\r?\n/).find((x) => x.trim())?.replace(/\s+/g, ' ').trim().slice(0, 60) || '';
}

/** 放大到某档后长边大约多少像素（只用来写「放大后约 W×H」，不当真值用） */
export const TIER_EDGE = { '1K': 1024, '2K': 2048, '4K': 4096, '8K': 8192 };
export function upscaledDims(w, h, tier) {
  const e = TIER_EDGE[tier];
  if (!e || !(w > 0 && h > 0)) return null;
  return w >= h ? { w: e, h: Math.round(e * h / w) } : { w: Math.round(e * w / h), h: e };
}
