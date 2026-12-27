// 搬到哪：规则（rules.mjs）用一套统一的写法描述目标位置（相对一个数据根，家目录是 home/，工作文件夹是 workspace/），
// 布局把它翻译成具体去处。多用户服务器上成员目录的形状和原来一样，变的只是几个根目录。
// 一个布局有：kind 目标种类；codexAccount Codex 旧会话记在哪个账号名下；win 目标是不是 Windows；shared 是不是还有别的成员；workspace；target 写进包头的说明；
// place(rel) 统一写法 → 包里的路径；inside(p) 是不是这个成员的位置；pairs(P) 旧位置 → 新位置，从具体到笼统。
import { names } from './locate.mjs';
import { under } from './paths.mjs';

/** target：新服务器上跑 import.mjs target 得到的几个根目录。包里的路径以 member/ data/ codex/ 开头，导入时各归各位 */
export function server(target, id) {
  for (const k of ['users', 'data', 'system']) if (typeof target?.[k] !== 'string' || !/^([\\/]|[A-Za-z]:[\\/])/.test(target[k])) throw new Error('目标说明里缺少 ' + k + '，请在新服务器上重新生成');
  const n = names(id), sep = target.sep === '\\' ? '\\' : '/', at = (...a) => a.join(sep), M = at(target.users, id), B = at(M, '.bridge');
  const data = { skills: ['extensions', 'members', n.skills], claudeApi: ['claude-providers', 'users', n.safe], studio: ['studio-providers', 'users', n.safe], agy: ['agy', 'tenants', n.agy, 'antigravity-cli'] };
  // 成员在这边还没登录过 Codex，旧会话先放进「没有所属账号」的那一处，等他登录自己的账号后由服务端迁过去（modules/codex/server/pool/migrate.mjs 从 orphans 取）
  const codexAccount = 'moved-' + id, orphan = ['codex', 'orphans', codexAccount];
  // 从具体到笼统；都对不上的是 .bridge 里的
  const table = [
    ['workspace/', 'member/'], ['home/.claude/', 'member/.bridge/claude/'], ['home/.dimensio/', 'member/.bridge/dimensio/'], ['home/.bridge-quickchat/', 'member/.bridge/quickchat/'],
    ['home/Bridge Workspaces/', 'member/.bridge/workspaces/'], ['home/.bridge-agy-chats/', 'member/.bridge/agy-chats/'], ['home/.gemini/antigravity-cli/', 'data/' + data.agy.join('/') + '/'],
    ['home/.codex/', 'data/' + orphan.join('/') + '/'], ['codex/memory-preferences/', 'data/codex/memory-preferences/'], ['extensions/', 'data/' + data.skills.join('/') + '/'],
    ['claude-providers/', 'data/' + data.claudeApi.join('/') + '/'], ['studio-providers/', 'data/' + data.studio.join('/') + '/'],
  ];
  return {
    kind: 'server', shared: true, win: sep === '\\', workspace: M, target: { kind: 'server', users: target.users, data: target.data, system: target.system, sep }, codexAccount, inside: p => under(p, M, sep === '\\'),
    place(rel) {
      if (rel.startsWith('plugin-data/')) return 'data/' + rel.replace(/host\.json$/, n.kv);
      for (const [a, b] of table) if (rel.startsWith(a)) return b + rel.slice(a.length);
      return 'member/.bridge/' + rel;
    },
    pairs: P => [
      [P.B, B], [P.M, M], [P.skills, at(target.data, ...data.skills)], [P.agy, at(target.data, ...data.agy)],
      ...P.codexSpelled.map(h => [h, at(target.data, ...orphan)]),
    ],
  };
}
