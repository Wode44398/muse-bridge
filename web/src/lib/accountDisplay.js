// 只合并显示。操作仍指向原记录，避免切换、排序或删除时误用另一份登录的 id。
export function collapseLocalLogin(list, local, matches, activeId) {
  if (!local) return list;
  const other = list.find((a) => a !== local && matches(a));
  if (!other) return list;
  // 当前账号必须能对应「使用中」。其他情况下优先保留可管理的订阅记录。
  const keepLocal = local.id === activeId ||
    (other.id !== activeId && (other.disabled || other.frozen) && !local.disabled && !local.frozen);
  return list.filter((a) => a !== (keepLocal ? other : local));
}

export const accountKey = (value) => String(value || '').trim().toLowerCase();
