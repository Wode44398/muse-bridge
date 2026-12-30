// 动态工具里哪些免审批：插件工具声明了 access:'read' 的那几个（工具名随插件变，不能写死在 approval.mjs 里）。
// 由插件组列工具时登记（groups/plugins.mjs），approval.mjs 只读这里——这个文件不引任何东西，ACP 客户端的单测也能直接用。

const readOnly = new Map();   // 组 → Map(对外名 → 登记它的插件 id)

/** names：对外名的数组，或 [对外名, 插件 id] 的数组。 */
export function setReadOnlyTools(group, names) {
  readOnly.set(String(group), new Map((names || []).map((x) => (Array.isArray(x) ? [String(x[0]), String(x[1] || '')] : [String(x), '']))));
}

/** 给了 owner 就还要是这个插件登记的。 */
export function isDynamicReadOnly(name, owner) {
  const n = String(name || '');
  for (const map of readOnly.values()) if (map.has(n) && (owner === undefined || (owner && map.get(n) === owner))) return true;
  return false;
}

export function _resetAutoAllowForTest() { readOnly.clear(); }
