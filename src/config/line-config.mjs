// 公网线路在 config.json 里的样子（纯函数：读一份配置对象、算出线路清单；把清单写回配置对象）。
//
//   publicAltOrigins  启用中的备用线路（字符串数组；手写成逗号分隔的字符串也认）。只认得它的旧版本照样读得到全部启用中的线路，
//                     所以「哪条启用」以它为准，不在别处另记一份。
//   publicLines       界面登记时附带的信息：{ primaryLabel, items: [{ origin, label, off, addedAt, check }] }。
//                     off:true = 停用（因此不在 publicAltOrigins 里）；check = 最近一次检查（时间、谁访问的、有哪些提醒；没通过的另有 code）。旧版本不认识这个键，原样保留。
//   shareOrigin       分享链接用哪个地址；空 = 跟主地址。
//
// 顺序以 publicAltOrigins 为准：只下发前几条，按界面里的顺序排会让手工插到最前面的那条轮不上。
// 两处对不上（有人手改过 publicAltOrigins，或旧版本运行过一阵）时：publicAltOrigins 里有的一律算启用；
// publicLines 里有、没标 off、publicAltOrigins 里又没有的，是被手工删掉的，不再列出。
// 环境变量 BRIDGE_PUBLIC_ALT_ORIGINS / BRIDGE_SHARE_ORIGIN 设了就以它为准，配置里存的不动。

export const MAX_ALT_LINES = 4;   // 设备端地址簿最多记这么多条（web/src/lib/server.js）
export const LABEL_MAX = 40;

/** 地址只留 scheme://host[:port]，主机名末尾的点去掉；不是 http(s) 的回 ''。 */
export function cleanLineOrigin(v) {
  try {
    const u = new URL(String(v || '').trim());
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname) return '';
    if (u.hostname.endsWith('.')) u.hostname = u.hostname.slice(0, -1);
    return u.origin;
  } catch { return ''; }
}

/** 写的就是一个完整的 origin（结尾的 / 不计），没有另带路径、查询或账号。 */
export function isPlainOrigin(v) {
  try { const u = new URL(String(v || '').trim()); return !!cleanLineOrigin(v) && u.pathname === '/' && !u.search && !u.hash && !u.username; } catch { return false; }
}

export const cleanLabel = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, LABEL_MAX);

export function parseOriginList(raw) {
  const out = [];
  for (const item of Array.isArray(raw) ? raw : String(raw || '').split(',')) {
    const o = cleanLineOrigin(item);
    if (o && !out.includes(o)) out.push(o);
  }
  return out;
}

const cleanCheck = (c) => (c && typeof c === 'object' && Number(c.at) > 0
  ? { at: Number(c.at), by: c.by === 'client' ? 'client' : 'server', warn: (Array.isArray(c.warn) ? c.warn : []).map((w) => String(w).slice(0, 40)).slice(0, 8), ...(c.code && c.code !== 'ok' ? { code: String(c.code).slice(0, 40) } : {}) } : null);

/** 配置对象 + 环境变量 → { lines, share, primaryLabel, env:{ lines, share }, known }。 */
export function parseLineConfig(config, env = {}) {
  const c = config && typeof config === 'object' ? config : {};
  const saved = c.publicLines && typeof c.publicLines === 'object' && !Array.isArray(c.publicLines) ? c.publicLines : {};
  const envLines = !!String(env.BRIDGE_PUBLIC_ALT_ORIGINS || '').trim();
  const envShare = !!String(env.BRIDGE_SHARE_ORIGIN || '').trim();
  const on = parseOriginList(envLines ? env.BRIDGE_PUBLIC_ALT_ORIGINS : c.publicAltOrigins);
  const lines = [];
  const known = new Set([...on, ...parseOriginList(c.publicAltOrigins)]);
  for (const it of Array.isArray(saved.items) ? saved.items : []) {
    const origin = cleanLineOrigin(it && it.origin);
    if (!origin || lines.some((l) => l.origin === origin)) continue;
    known.add(origin);
    const enabled = on.includes(origin);
    if (!enabled && (envLines || it.off !== true)) continue;
    lines.push({ origin, enabled, label: cleanLabel(it.label), addedAt: Number(it.addedAt) || 0, check: cleanCheck(it.check) });
  }
  for (const origin of on) if (!lines.some((l) => l.origin === origin)) lines.push({ origin, enabled: true, label: '', addedAt: 0, check: null });
  // 停用的留在原位，启用中的按 on 的顺序填进其余位置
  const next = on.map((origin) => lines.find((l) => l.origin === origin))[Symbol.iterator]();
  for (let i = 0; i < lines.length; i++) if (lines[i].enabled) lines[i] = next.next().value;
  return {
    lines,
    share: String((envShare ? env.BRIDGE_SHARE_ORIGIN : c.shareOrigin) || '').trim().replace(/\/+$/, ''),
    primaryLabel: cleanLabel(saved.primaryLabel),
    env: { lines: envLines, share: envShare },
    known: [...known],   // 登记过的全部地址（含停用的、被环境变量盖住的）：判「不是本机直连」用
  };
}

/** 把改过的清单写回配置对象（就地改）。由环境变量指定的那一项不写：写了也不生效，还会冲掉原来存的。 */
export function writeLineConfig(raw, next) {
  const saved = raw.publicLines && typeof raw.publicLines === 'object' && !Array.isArray(raw.publicLines) ? raw.publicLines : {};
  const out = { ...saved, primaryLabel: next.primaryLabel || '' };
  if (!next.env.lines) {
    raw.publicAltOrigins = next.lines.filter((l) => l.enabled).map((l) => l.origin);
    out.items = next.lines.map((l) => ({ origin: l.origin, label: l.label || '', ...(l.enabled ? {} : { off: true }), addedAt: l.addedAt || 0, ...(l.check ? { check: l.check } : {}) }));
  }
  raw.publicLines = out;
  if (!next.env.share && next.share !== String(raw.shareOrigin || '').trim().replace(/\/+$/, '')) raw.shareOrigin = next.share;
  return raw;
}

/** 启用中、且不是主地址的备用线路（下发给设备的就是这几条）。 */
export function activeAltOrigins(cfg, primary = '') {
  const main = cleanLineOrigin(primary);
  return cfg.lines.filter((l) => l.enabled && l.origin !== main).map((l) => l.origin).slice(0, MAX_ALT_LINES);
}
