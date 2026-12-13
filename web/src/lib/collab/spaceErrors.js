// 协作空间接口（POST /api/collab/space、POST /api/collab/agents）被服务端拒绝时归成界面上的几类（纯函数，node --test 直接测）。
// 设置 ›「协作」（components/settings/collab/core.js 转出同一个函数）与四个分页文件夹菜单里的开关（lib/collab/spaceSwitch.svelte.js）共用。

/**
 * 服务端拒绝 → 界面上的一类。e = lib/api.js 抛的 Error（.status、.body）；连不上（没有 status）算 offline。
 * 服务端的说明是给开发者看的（带字段名），这里只拿它判类，任何一类都不把原话放上界面。
 *   outside 不在你的工作空间里 | system 系统目录 | data 数据目录 | root 盘根 | network 网络路径
 *   self 协作空间本身或上级 | broad 家目录 / 整个工作空间或上级 | missing 路径不存在 | notdir 不是文件夹
 *   range 上限越界 | long 擅长表太长 | full 协作空间数量已满 | denied 没有权限（其余 401 / 403）
 *   offline 连不上 | server 其余 5xx | other 其余——这两类界面上只写「保存失败（状态码）」
 */
export function errorKind(e) {
  const status = Number(e && e.status) || 0;
  const b = e && e.body;
  const msg = String((b && typeof b === 'object' && typeof b.error === 'string' ? b.error : typeof b === 'string' ? b : '') || '');
  if (!status) return 'offline';
  if (/必须在你的工作空间里|必须位于你的工作空间内/.test(msg)) return 'outside';
  if (/\.bridge 系统目录/.test(msg)) return 'system';
  if (/数据目录/.test(msg)) return 'data';
  if (/盘根/.test(msg)) return 'root';
  if (/网络路径/.test(msg)) return 'network';
  if (/协作空间本身或它的上级/.test(msg)) return 'self';
  if (/家目录|整个工作空间/.test(msg)) return 'broad';
  if (status === 404 || /路径不存在/.test(msg)) return 'missing';
  if (/请选择文件夹/.test(msg)) return 'notdir';
  if (/^limits/.test(msg)) return 'range';
  if (/特长最多/.test(msg)) return 'long';
  if (/数量已达上限/.test(msg)) return 'full';
  if (status === 401 || status === 403) return 'denied';
  if (status >= 500) return 'server';
  return 'other';
}
