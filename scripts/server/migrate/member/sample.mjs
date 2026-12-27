// 合成一台多人服务器和上面的一个成员，给迁移工具的测试与演练用。全是编出来的内容。
// 凭据都含 SECRET 字样，导出包里出现一处就是泄露。
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeCwd } from '../../../../src/users-migrate.mjs';

const sha = (s, n) => createHash('sha256').update(s).digest('hex').slice(0, n);
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** bulk：额外的小文件数。返回各处位置和会话编号 */
export function makeMember(root, { id = 'lin-a1b2', name = '林深', bulk = 0, bulkBytes = 0 } = {}) {
  const D = path.join(root, 'srv'), U = path.join(root, 'Bridge Users'), M = path.join(U, id), B = path.join(M, '.bridge'), S = path.join(U, '_system');
  const put = (file, body) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); return file; };
  const jsonl = rows => rows.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
  put(path.join(D, 'config.json'), { usersRoot: U, admin: 'SECRET-admin' });
  put(path.join(S, 'users.json'), { [name]: { id, name, salt: 'SECRET-salt', hash: 'SECRET-hash', disabled: true, tier: 'pro', agents: ['claude', 'dimensio', 'codex'], quota: { dayTurns: 7 } }, other: { id: 'other', name: 'other', hash: 'SECRET-other' }, bot: { id: 'bot', name: 'bot', service: true } });
  put(path.join(S, 'profiles.json'), { ['u:' + id]: { name, avatar: 'a.png' }, 'u:other': { name: 'SECRET-neighbour' } });
  put(path.join(S, 'admin-access.json'), { consents: { [id]: { view: true, assist: false, device: false, at: 5 }, other: { view: true, note: 'SECRET-neighbour' } }, log: { [id]: [{ at: 1, action: 'view_session', what: 'SECRET-log' }] } });
  put(path.join(U, 'other/私人.txt'), 'SECRET-neighbour');

  const roomy = process.platform === 'win32';   // 超过 255 字节的名字只有 Windows 上造得出来
  // 工作文件：中文名、超长名、超长路径、git 工作树、空文件、可执行脚本
  const long = '一份名字特别长的会议纪要'.repeat(roomy ? 9 : 6) + '.md', deep = path.join(M, ...Array.from({ length: 9 }, (_, i) => '第' + i + '层目录-项目资料归档与整理'), '报告.docx');
  put(path.join(M, '笔记.md'), '写在 ' + M + ' 里，原文不改\n'); put(path.join(M, long), '长名字'); put(deep, Buffer.from([0, 1, 2, 255, 254])); put(path.join(M, '空文件.txt'), '');
  put(path.join(M, 'repo/.git/HEAD'), 'ref: refs/heads/main\n'); put(path.join(M, 'repo/.git/worktrees/w1/gitdir'), path.join(M, '.bridge/workspaces/w1/.git').replace(/\\/g, '/') + '\n'); put(path.join(B, 'workspaces/w1/.git'), 'gitdir: ' + path.join(M, 'repo/.git/worktrees/w1').replace(/\\/g, '/') + '\n');
  put(path.join(M, 'repo/.claude/settings.json'), { hooks: {} });
  for (let i = 0; i < bulk; i++) put(path.join(M, '素材', String(i % 200).padStart(3, '0'), '小文件-' + i + '.txt'), Buffer.alloc(Math.max(1, Math.round(bulkBytes / bulk)), i + '·' + sha(String(i), 40)));
  try { symlinkSync(path.join(U, 'other'), path.join(M, '指到别人那里'), 'junction'); } catch {}

  // Claude：默认工作区、临时对话两处各有会话；图片附件、带签名的思考、写成小写的路径
  const quick = path.join(B, 'quickchat/70cb9fc5-d7fe-4d78-8c3b-775c998e10a7'), a = randomUUID(), b = randomUUID(), pic = path.join(B, 'uploads/1798000000000-照片 1.png'), base = { version: '2.1.319', userType: 'external', isSidechain: false };
  put(pic, PNG); put(path.join(B, 'uploads/.part-x'), 'x'); put(path.join(quick, '草稿.md'), '草稿'); put(path.join(B, 'quickchat/.owner'), D);
  const said = (cwd, sessionId, uuid, parentUuid, role, content) => ({ ...base, type: role, cwd, sessionId, uuid, parentUuid, timestamp: '2026-12-20T08:00:00.000Z', message: { role, content, ...(role === 'assistant' ? { id: 'msg_' + uuid.slice(0, 8), type: 'message', model: 'claude-opus-5-6', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } : {}) } });
  const u = Array.from({ length: 5 }, () => randomUUID()), thought = { type: 'thinking', thinking: '先看 ' + pic, signature: 'sig==' };
  const main = path.join(B, 'claude/projects', encodeCwd(M), a + '.jsonl');
  put(main, jsonl([said(M, a, u[0], null, 'user', '看看这张图 ' + pic), said(M, a, u[1], u[0], 'assistant', [thought, { type: 'text', text: '用技能 ' + path.join(D, 'extensions/members', sha(id, 16), 'skills/weekly/SKILL.md') + ' 写好，已写到 ' + path.join(M, '笔记.md').toLowerCase() + ' 和 ' + long }]), '{"type":"summary", "summary":"无路径的行 不动" }', '坏掉的一行 ' + M]));
  put(path.join(B, 'claude/projects', encodeCwd(M), a, 'tool-results/r1.txt'), '工具输出');
  put(path.join(B, 'claude/projects', encodeCwd(quick), b + '.jsonl'), jsonl([said(quick, b, u[2], null, 'user', '临时问一句')]));
  // 两个容易对不上的工作文件夹：记录里写成了小写；名字超过 255 字节
  const mixed = path.join(M, 'MyRepo'), recorded = process.platform === 'win32' ? mixed.toLowerCase() : mixed, wide = path.join(M, '超长项目名'.repeat(roomy ? 20 : 15)), c = randomUUID(), d = randomUUID();
  put(path.join(mixed, 'a.txt'), 'a'); put(path.join(wide, 'b.txt'), 'b');
  put(path.join(B, 'claude/projects', encodeCwd(recorded), c + '.jsonl'), Buffer.concat([Buffer.from(jsonl([said(recorded, c, randomUUID(), null, 'user', '小写路径')])), Buffer.from('c4e3ff0a', 'hex')])); put(path.join(B, 'claude/projects', encodeCwd(wide), d + '.jsonl'), jsonl([said(wide, d, randomUUID(), null, 'user', '长文件夹')]));
  put(path.join(B, 'claude/.credentials.json'), { token: 'SECRET-oauth' }); put(path.join(B, 'claude/.claude.json'), { oauthAccount: 'SECRET-account' }); put(path.join(B, 'claude/backups/.claude.json.backup.1'), 'SECRET-backup'); put(path.join(B, 'claude/将来的新东西/oauth-cache.json'), 'SECRET-later'); put(path.join(B, 'claude/shell-snapshots/s.sh'), 'x');
  put(path.join(B, 'claude-projects.json'), { projects: [{ id: 'p-home', name: '工作空间', path: M }, { id: 'p-repo', name: 'repo', path: path.join(M, 'repo') }, { id: 'p-mixed', name: 'MyRepo', path: recorded }, { id: 'p-wide', name: '长', path: wide }, { id: 'p-out', name: '外面', path: path.join(root, 'elsewhere') }] });
  put(path.join(B, 'claude-quick.json'), { id: '70cb9fc5-d7fe-4d78-8c3b-775c998e10a7', path: quick }); mkdirSync(path.join(M, '空项目/里层'), { recursive: true });
  put(path.join(B, 'claude-session-activity.json'), { sizes: { [a]: Buffer.byteLength(jsonl([])) } }); put(path.join(B, 'claude-session-prs.json'), { sessions: { [a]: { url: 'x', replay: { cookie: 'SECRET-cookie' } } } });
  put(path.join(B, 'routines.json'), [{ id: 'r1', name: '每日早报', enabled: true, nextRun: Date.now() + 1000, cwd: path.join(M, 'repo'), prompt: '整理', schedule: { kind: 'daily', hour: 8, minute: 0 } }, { id: 'r2', name: '停着的', enabled: false, nextRun: null, prompt: '', schedule: { kind: 'manual' } }]);
  put(path.join(B, 'media/m1.json'), { id: 'm1', prompt: '山' }); put(path.join(B, 'media/m1.png'), PNG); put(path.join(B, '没见过的东西.bin'), 'x'); put(path.join(B, 'browser-profile/Cookies'), 'SECRET-browser');

  // dimensio
  const T = path.join(B, 'dimensio'), key = M.toLowerCase().split(path.sep).pop().replace(/[^a-z0-9]+/g, '-').slice(0, 32) + '-' + createHash('sha1').update(process.platform === 'win32' ? M.toLowerCase() : M).digest('hex').slice(0, 10);
  put(path.join(T, 'sessions/d1.json'), { id: 'd1', title: '整理资料', config: { workspace: M, sessionAllow: ['Bash'] }, system: '- Platform: win32\n- Shell for the Bash tool: C:\\Program Files\\Git\\bin\\bash.exe\n- Working directory: ' + M, messages: [{ role: 'user', content: '读 ' + path.join(M, '笔记.md') }, { role: 'assistant', content: [{ t: 'thinking', text: '先看 ' + pic, signature: 'sig==', details: [{ type: 'reasoning.text', text: pic, signature: 's2' }] }, { t: 'text', text: '在 ' + M + '，已读' }] }] });
  put(path.join(T, 'worktrees/ab12/src/auth/login.ts'), '没提交的代码'); put(path.join(T, 'worktrees/ab12/.git'), 'gitdir: ' + path.join(M, 'repo/.git/worktrees/ab12').replace(/\\/g, '/') + '\n'); put(path.join(T, 'worktrees/ab12.json'), { v: 1, id: 'ab12', path: path.join(T, 'worktrees/ab12') });
  put(path.join(T, 'GUIDE.md'), Buffer.from('c4e3bac3', 'hex'));   // GBK 的「你好」
  put(path.join(T, 'sessions/_mgmt/queue.json'), { items: ['x'] }); put(path.join(T, 'memory/workspaces', key, '偏好.md'), '喜欢简短'); put(path.join(T, 'runtime-config.json'), { workspace: M });
  put(path.join(T, 'custom-providers/providers.json'), { providers: [{ id: 'cp1', name: '自带', baseUrl: 'https://example.test', headers: { 'x-key': 'SECRET-header' } }] }); put(path.join(T, 'custom-providers/connector-secrets.json'), { cp1: 'SECRET-key' });

  // Codex：会话正文在共用的账号目录里，旁边有别人的
  const t = randomUUID(), home = path.join(D, 'codex/homes/acc1'), day = path.join(home, 'sessions/2026/12/20');
  put(path.join(home, 'auth.json'), { token: 'SECRET-codex' }); const theirs = randomUUID(); put(path.join(day, 'rollout-2026-12-20T08-00-00-' + theirs + '.jsonl'), jsonl([{ type: 'session_meta', payload: { id: theirs, cwd: M } }, 'SECRET-neighbour'])); put(path.join(B, 'codex-history', theirs + '.json'), {});
  put(path.join(day, 'rollout-2026-12-20T08-00-00-' + t + '.jsonl'), jsonl([{ type: 'session_meta', payload: { id: t, cwd: M, model_provider: 'custom-x' } }, { type: 'response_item', payload: { type: 'reasoning', encrypted_content: 'SECRET-reasoning' } }, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] } }]));
  put(path.join(D, 'codex/threads.json'), { v: 1, threads: { [t]: { owner: 'u:' + id, accountId: 'acc1', at: 1 }, [theirs]: { owner: 'u:other', accountId: 'acc1', at: 1 } } });
  put(path.join(B, 'codex-history', t + '.json'), { id: t, title: 'Codex 对话', cwd: M, accountId: 'acc1' }); const lost = randomUUID(); put(path.join(B, 'codex-history', lost + '.json'), { id: lost, title: '正文没了', accountId: 'acc1' });

  // 自建技能、自带的模型服务
  const E = path.join(D, 'extensions/members', sha(id, 16));
  put(path.join(E, 'registry.json'), { items: [{ id: 's1', type: 'skill', name: 'weekly', dir: 'skills/weekly', enabled: true, agents: { claude: true, codex: true } }, { id: 'c1', type: 'connector', secret: 'SECRET-connector' }] }); put(path.join(E, 'skills/weekly/SKILL.md'), '---\nname: weekly\ndescription: 写周报\n---\n写周报');
  const API = path.join(D, 'claude-providers/users', id); put(path.join(API, 'providers.json'), { providers: [{ id: 'p-abc123', name: '自带 Claude', headers: { authorization: 'SECRET-bearer' } }] }); put(path.join(API, 'connector-secrets.json'), { k: 'SECRET-dpapi' });
  return { D, U, M, B, S, id, name, sessions: { a, b, c, d, t, lost, theirs }, codexDay: day, wide, pic, long, main, deep: path.relative(M, deep).split(path.sep).join('/') };
}

/** 只有一个人用的数据目录，第一次启动之后会有的东西 */
export function freshInstance(root) {
  const put = (rel, body) => { const f = path.join(root, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body)); };
  put('config.json', { passwordHash: 'own' }); put('claude-projects.json', { projects: [{ id: 'fresh', name: '工作空间', path: '/data/workspace' }] }); put('claude-quick.json', { id: 'i-9', path: '/data/home/.bridge-quickchat/i-9' });
  put('home/.bridge-quickchat/.owner', '/data'); put('users/_system/profiles.json', {}); put('workspace/壁纸/说明.txt', '自带');
}
