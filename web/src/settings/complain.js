const told = new Set();
/** 开发构建里把清单写错的地方报到控制台，一处只报一次；拨测脚本按这个前缀判失败 @param {string} msg */
export function complain(msg) {
  if (!import.meta.env?.DEV || told.has(msg)) return;
  told.add(msg);
  console.error('[设置清单] ' + msg);   // i18n-ignore 给写清单的人看
}
