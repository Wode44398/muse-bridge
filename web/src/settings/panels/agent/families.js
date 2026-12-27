// 五家各自的几样：账号池由哪个适配层给（没有账号池的不写）、版本号从哪来。面板、头图都按页 id 的中段（agents/<家>）来这里查。
/** @type {Record<string, { mark: string, pool?: string, version?: import('../../manifest/types').Ref }>} */
export const FAMILY = {
  claude: { mark: 'claude', pool: 'claudePool', version: 'claudeCli.version' },
  codex: { mark: 'codex', pool: 'codexPool', version: 'codex.version' },
  agy: { mark: 'agy', pool: 'agyPool', version: 'agy.version' },
  dimensio: { mark: 'dimensio' },
  studio: { mark: 'studio' },
};
/** 'agents/claude/accounts' → 'claude' @param {string} page */
export const familyOf = (page) => page.split('/')[1];
