// turn/start 认哪些推理强度：内置的这几档，加上各号模型目录里出现过的（新模型会带新档，如 GPT-6.3 Astra 的 persistent）。
// 目录由 models/catalog.mjs 拉到时登记进来；单独成一个文件，是为了 turn.mjs 不反过来依赖 catalog（那边依赖实例表）。
// none / minimal 不发：号池模型都不认，模型中心的「关」档在网关那头另有说法（hub/catalog.mjs）。

const known = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const NEVER = new Set(['none', 'minimal']);

/** 登记目录里出现的档位名。 */
export function learnEfforts(list) {
  for (const e of list || []) {
    const id = typeof e === 'string' ? e : e?.effort;
    if (typeof id === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(id) && !NEVER.has(id)) known.add(id);
  }
}

/** turn/start 的 effort：认得的原样给，认不出的 undefined（交给线程 / 配置的默认）。 */
export function effortValue(value) {
  return typeof value === 'string' && known.has(value) ? value : undefined;
}
