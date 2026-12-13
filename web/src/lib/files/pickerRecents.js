// 工作空间文件夹选择器：最近选定路径（按账号隔离存 localStorage，最多 6 条）与路径紧凑显示。
const KEY_PREFIX = 'bridge.picker.recents.';
const MAX_ITEMS = 6;

const isWin = (p) => /^([A-Za-z]:|\\\\)/.test(String(p || ''));
const normKey = (p) => {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^[A-Za-z]:[\\/]?$/.test(s)) return s.slice(0, 2).toLowerCase() + '\\';
  if (s === '/') return '/';
  const cleaned = (isWin(s) ? s.replace(/\//g, '\\') : s).replace(/[\\/]+$/, '');
  return isWin(s) ? cleaned.toLowerCase() : cleaned;
};

const storageKey = (acct) => KEY_PREFIX + (String(acct || 'default').trim() || 'default');

/** 读取最近选定的绝对路径列表（最新在前） */
export function loadPickerRecents(acct = 'default') {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(acct)) || '[]');
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const s = typeof item === 'string' ? item.trim() : '';
      const k = normKey(s);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(s);
      if (out.length >= MAX_ITEMS) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** 记录一条新选定的绝对路径并去重提前 */
export function recordPickerRecent(abs, acct = 'default') {
  const s = String(abs || '').trim();
  const k = normKey(s);
  if (!k) return loadPickerRecents(acct);
  const next = [s, ...loadPickerRecents(acct).filter((p) => normKey(p) !== k)].slice(0, MAX_ITEMS);
  try {
    localStorage.setItem(storageKey(acct), JSON.stringify(next));
  } catch {}
  return next;
}

/** 路径末段目录名（兼容 Windows 盘根 'E:\' 与 POSIX '/'） */
export function pathLeaf(abs) {
  const s = String(abs || '').trim();
  if (!s) return '';
  if (/^[A-Za-z]:[\\/]?$/.test(s)) return s.slice(0, 2).toUpperCase() + '\\';
  if (s === '/') return '/';
  return s.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || s;
}

/** 紧凑显示绝对路径：超长时保留盘符/根与末尾两段，中间以 … 折叠 */
export function compactPath(abs, maxLen = 32) {
  const s = String(abs || '').trim();
  if (!s || s.length <= maxLen) return s;
  const sep = isWin(s) ? '\\' : '/';
  const norm = isWin(s) ? s.replace(/\//g, '\\') : s;
  const parts = norm.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return '…' + norm.slice(-(maxLen - 1));
  const head = isWin(norm) ? (norm.startsWith('\\\\') ? '\\\\' + parts[0] : parts[0]) : '';
  const tail2 = parts.slice(-2).join(sep);
  const cand2 = (head ? head + sep : '/') + '…' + sep + tail2;
  if (cand2.length <= maxLen + 4) return cand2;
  const tail1 = parts[parts.length - 1];
  const cand1 = (head ? head + sep : '/') + '…' + sep + tail1;
  return cand1.length <= maxLen + 4 ? cand1 : '…' + sep + tail1.slice(-(Math.max(8, maxLen - 2)));
}
