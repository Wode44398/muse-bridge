// 会话列表里的后台会话：不占普通会话的名额，单独按 ?background=1 取，等人处理时临时回来；取消后台的接口只认自己的会话。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = mkdtempSync(path.join(os.tmpdir(), 'bg-route-'));
const home = path.join(root, 'home'), claude = path.join(root, 'claude'), data = path.join(root, 'data'), vault = path.join(root, 'vault'), users = path.join(root, 'users');
for (const d of [home, claude, data, vault, users]) mkdirSync(d, { recursive: true });
Object.assign(process.env, {
  BRIDGE_DATA_ROOT: data, BRIDGE_USERS_ROOT: users, VAULT_PATH: vault, CLAUDE_CONFIG_DIR: claude, HOME: home, USERPROFILE: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), BRIDGE_DESKTOP_MIRROR: '0', BRIDGE_NO_ROUTINES: '1',
});

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let clock = Date.now() - 3600_000;
/** 放一条会话文件，越晚放的越新 */
function transcript(cwd, id, text, config = claude) {
  const dir = path.join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.jsonl`), at = new Date(clock += 1000);
  writeFileSync(f, JSON.stringify({ type: 'user', uuid: uuid(9000), parentUuid: null, sessionId: id, cwd, timestamp: at.toISOString(), message: { role: 'user', content: text } }) + '\n');
  utimesSync(f, at, at);
}
// 临时对话：老的一只桶里是普通的，新的一只桶里只有后台的；还有一只空桶
const buckets = path.join(home, '.bridge-quickchat');
const Q_PLAIN = uuid(801), Q_BG = uuid(802);
const bucket = (n) => { const d = path.join(buckets, uuid(n)); mkdirSync(d, { recursive: true }); return d; };
writeFileSync(path.join(bucket(701), '..', '.owner'), process.platform === 'win32' ? data.toLowerCase() : data);
transcript(bucket(701), Q_PLAIN, '普通的临时对话');
transcript(bucket(702), Q_BG, '后台的临时对话');
writeFileSync(path.join(bucket(702), 'out.txt'), '结果');
writeFileSync(path.join(data, 'claude-quick.json'), JSON.stringify({ id: uuid(799), path: bucket(799), created: Date.now() }));

const { contextFor, INTERNAL_IDENTITY } = await import('../runtime/identity.mjs');
const { clearBackgroundSession, initSessionStores, isBackgroundSession, markBackgroundSession } = await import('../runtime/gen.mjs');
const { sessionQuestions } = await import('../runtime/questions.mjs');
const { invalidateSessionFiles } = await import('../runtime/session-list.mjs');
const { registerSessionRoutes } = await import('./sessions.mjs');
const { setClaudeSettings } = await import('../runtime/claude-settings.mjs');
const { quickOrphans, schedulePruneQuick } = await import('../claude-quick.mjs');
initSessionStores(data);
test.after(() => { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });

const ADMIN = { kind: 'admin' }, MEMBER = { kind: 'user', user: 'u-list', name: 'li', tier: 'pro', agents: ['claude'] };
const admin = contextFor(ADMIN), member = contextFor(MEMBER);
let who = ADMIN;
const routes = {};
registerSessionRoutes({ on: (m, p, fn) => { routes[`${m} ${p}`] = fn; } }, { authOk: () => true, identify: () => who });

function call(method, target, body, as = ADMIN, viaAgent = false) {
  return new Promise((resolve, reject) => {
    who = as;
    const url = new URL(target, 'http://x');
    let code = 0;
    const res = {
      writeHead(c) { code = c; return this; }, setHeader() {},
      end(s) { let json = null; try { json = JSON.parse(s); } catch {} resolve({ code, json }); },
    };
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { headers: {}, method, url: target }, viaAgent ? { [INTERNAL_IDENTITY]: as } : {});
    Promise.resolve(routes[`${method} ${url.pathname}`](req, res, url)).catch(reject);
  });
}
const list = async (q = 'quick=2', as) => { invalidateSessionFiles(); return (await call('GET', `/api/sessions?${q}`, null, as)).json; };
const ids = (d) => d.sessions.map((s) => s.id);

const PLAIN = [1, 2, 3].map(uuid), BG = Array.from({ length: 65 }, (_, i) => uuid(100 + i));
for (const id of PLAIN) transcript(admin.cwd, id, '普通会话');
for (const id of [...BG]) { transcript(admin.cwd, id, '后台会话'); markBackgroundSession(id); }
markBackgroundSession(Q_BG);

test('后台会话再多也不挤掉普通会话，只回数量', async () => {
  const d = await list();
  assert.deepEqual(ids(d).sort(), [...PLAIN, Q_PLAIN].sort());
  assert.equal(d.backgroundCount, BG.length + 1, '临时对话里的也算');
  assert.equal(d.more, false);
  assert.deepEqual(Object.values(d.projectCounts), [3]);
});

test('?background=1 只列后台会话，可翻页', async () => {
  const a = await list('quick=2&background=1&limit=40');
  assert.equal(a.sessions.length, 40);
  assert.equal(a.sessions[0].id, BG.at(-1), '新的在前');
  assert.ok(a.sessions.every((s) => s.background === true));
  assert.deepEqual([a.total, a.backgroundCount, a.more], [66, 66, true]);
  const b = await list('quick=2&background=1&limit=40&offset=40');
  assert.deepEqual([b.sessions.length, b.more], [26, false]);
  assert.ok(ids(b).includes(Q_BG));
});

test('?background=1 可以只看一个项目或只看临时对话', async () => {
  const all = (await call('GET', '/api/sessions?quick=2&background=1')).json.sessions;
  const quick = (await call('GET', '/api/sessions?quick=2&background=1&project=@quick')).json;
  assert.deepEqual([quick.sessions.map((s) => s.id), quick.total], [[Q_BG], 1]);
  const project = all.find((s) => s.id !== Q_BG).projectId;
  const mine = (await call('GET', '/api/sessions?background=1&project=' + encodeURIComponent(project))).json.sessions;
  assert.deepEqual(mine.map((s) => s.id), all.filter((s) => s.projectId === project).map((s) => s.id));
  assert.ok(mine.length && !mine.some((s) => s.id === Q_BG));
});

test('停在审批或提问上的后台会话临时回到主列表', async () => {
  const sid = BG[0];
  sessionQuestions.set(sid, { qid: 'q1', kind: 'permission', ownerKey: admin.key, questions: [{ question: '允许？' }], ts: 1 });
  try {
    const d = await list();
    const row = d.sessions.find((s) => s.id === sid);
    assert.deepEqual([row?.pending, row?.background], [true, true]);
    assert.equal(d.backgroundCount, BG.length);
    assert.ok(!ids(await list('quick=2&background=1&limit=200')).includes(sid));
  } finally { sessionQuestions.delete(sid); }
  assert.ok(!ids(await list()).includes(sid));
});

test('临时对话：首页、翻页、老前端的那一只都不带后台的', async () => {
  const d = await list();
  assert.equal(d.quickCount, 1);
  assert.deepEqual(ids(await list('quick=2&project=@quick')), [Q_PLAIN]);
  assert.ok(!ids(await list('')).includes(Q_BG), '老前端');
  const slot = (await call('GET', '/api/claude/projects')).json.projects.find((p) => p.quick);
  assert.notEqual(slot?.id, uuid(702), '项目接口与列表挑的是同一只');
});

test('只剩后台对话的桶不当成没有对话的桶：回收名单是早先扫的，列表交出去之前按现状再核', async () => {
  for (const n of [703, 704]) writeFileSync(path.join(bucket(n), 'out.txt'), '结果');
  schedulePruneQuick(admin, {}, { force: true });
  for (let i = 0; i < 300 && quickOrphans(admin).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(quickOrphans(admin).map((o) => o.id).sort(), [uuid(703), uuid(704)]);
  transcript(bucket(703), uuid(803), '后来的后台对话');
  markBackgroundSession(uuid(803));
  assert.deepEqual((await list()).quickOrphans.map((o) => o.id), [uuid(704)]);
  clearBackgroundSession(uuid(803));
  rmSync(path.join(claude, 'projects', path.join(buckets, uuid(703)).replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true, force: true });
});

test('翻页拿回来的行转成后台后，按 keep 对账会摘掉', async () => {
  assert.deepEqual((await list(`quick=2&keep=${PLAIN[0]},${BG[1]}`)).gone, [BG[1]]);
});

test('取消后台：回到主列表；参数不对、没登录、别人的会话都不行', async () => {
  const post = (body, as) => call('POST', '/api/session/background', body, as);
  assert.equal((await post({ background: false })).code, 400);
  assert.equal((await post({ id: BG[2] })).code, 400);
  assert.equal((await post({ id: BG[2], background: 'no' })).code, 400);
  assert.equal((await post({ id: BG[2], background: false }, { kind: 'none' })).code, 401);
  assert.equal((await post({ id: BG[2], background: false }, { kind: 'share' })).code, 403);
  assert.equal((await post({ id: BG[2], background: false }, MEMBER)).code, 404, '成员动不了管理员的');
  assert.equal(isBackgroundSession(BG[2]), true);
  const r = await post({ id: BG[2], background: false });
  assert.deepEqual([r.code, r.json], [200, { ok: true, background: false }]);
  const d = await list();
  assert.ok(ids(d).includes(BG[2]));
  assert.ok(!d.sessions.find((s) => s.id === BG[2]).background);
  assert.equal(d.backgroundCount, BG.length);
});

test('用户关闭了后台会话：全部回到主列表，行上不带标记、不给数量；重新打开恢复。只管自己的账号', async () => {
  setClaudeSettings(admin, { backgroundSessions: false });
  try {
    const d = await list('quick=2&limit=200');
    assert.ok([...PLAIN, BG[1], BG.at(-1), Q_PLAIN, Q_BG].every((id) => ids(d).includes(id)));
    assert.deepEqual([d.sessions.some((s) => 'background' in s), 'backgroundCount' in d, d.quickCount], [false, false, 2]);
    const only = await list('quick=2&background=1');
    assert.deepEqual([only.sessions, only.total, 'backgroundCount' in only], [[], 0, false]);
    assert.ok(ids(await list('quick=2&project=@quick')).includes(Q_BG));
    assert.deepEqual((await list(`quick=2&keep=${BG[1]}`)).gone, []);
    assert.equal((await list('quick=2', MEMBER)).backgroundCount, 0, '别的账号不受影响');
    assert.deepEqual((await call('POST', '/api/session/background', { id: PLAIN[0], background: true })).json, { ok: true, background: false });
    assert.equal(isBackgroundSession(PLAIN[0]), false);
  } finally { setClaudeSettings(admin, { backgroundSessions: true }); }
  const back = await list();
  assert.ok(!ids(back).includes(BG[1]));
  assert.equal(back.backgroundCount, BG.length);
});

test('关闭期间本人收藏过的转为普通会话，重新打开后仍在列表里；助手收藏的、取消收藏的不算', async () => {
  const star = (id, on, viaAgent) => call('POST', '/api/claude/library', { op: 'star', id, on }, ADMIN, viaAgent);
  setClaudeSettings(admin, { backgroundSessions: false });
  try {
    for (const [id, on, viaAgent] of [[BG[4], true, false], [BG[5], true, true], [BG[6], false, false]]) assert.equal((await star(id, on, viaAgent)).code, 200);
  } finally { setClaudeSettings(admin, { backgroundSessions: true }); }
  assert.deepEqual([BG[4], BG[5], BG[6]].map(isBackgroundSession), [false, true, true]);
  const d = await list();
  assert.ok(ids(d).includes(BG[4]) && d.library.stars.includes(BG[4]));
  markBackgroundSession(BG[4]);
});

test('成员的列表里看不到管理员的后台会话，数量也不算', async () => {
  const mine = uuid(501);
  transcript(member.cwd, mine, '成员的后台会话', member.configDir);
  markBackgroundSession(mine);
  const d = await list('quick=2&background=1', MEMBER);
  assert.deepEqual([ids(d), d.backgroundCount], [[mine], 1]);
});

test('删掉会话，标记一起清', async () => {
  assert.equal((await call('POST', '/api/session/delete', { id: BG[3] })).code, 200);
  assert.equal(isBackgroundSession(BG[3]), false);
});
