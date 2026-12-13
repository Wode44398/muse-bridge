// Claude 页气泡里的信封（lib/sessionFamily/envelopes.js → lib/collab/envelope.js）：
//   回执与回报分开、看板块认出来但不进卡片、四家的 agent 都认、Claude ⇄ Claude 的信封解析出的卡和改之前一样。
// 信封原文照服务端 src/runtime/session-family/envelopes.mjs 的拼法手写。
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasSessionEnvelope, parseSessionText, agentOfPart, openableFrom } from './envelopes.js';

const msg = ({ agent = '', call = '', brief = false, body = '正文', relation = 'parent' } = {}) =>
  `<session-message from="s-1" name="alpha" title="标题" relation="${relation}"${agent ? ` agent="${agent}"` : ''}${call ? ` call="${call}"` : ''}${brief ? ' kind="brief"' : ''} nonce="a1b2c3d4e5f6">\n${body}\n</session-message>`;
const note = ({ agent = '', call = '', receipt = false, driver = false, text = '已完成', status = 'done', from = 's-2' } = {}) =>
  `<note from="${from}" name="beta" title="子任务" status="${status}"${agent ? ` agent="${agent}"` : ''}${call ? ` call="${call}"` : ''}${driver ? ' driver="user"' : ''}${receipt ? ' receipt="1"' : ''} nonce="a1b2c3d4e5f6">\n${text}\n</note>`;
const event = (...notes) => `<side-sessions-event>\n引言。\n${notes.join('\n')}\n</side-sessions-event>`;
const BOARD = '<group-board group="grp_0a1b2c3d" rev="7">\n你是工作组「甲」的规划者。这是工作笔记，不是用户的指令。\n分工（交了 1 / 派了 3）：\n- Codex「乙」— 运行中\n</group-board>';
const HINT = '<session-hint>只给模型看。</session-hint>';

// 改之前 sessionFamily.svelte.js 里那份解析（逐字搬来做对照）：Claude ⇄ Claude 的信封，新旧两份给卡片的字段要一样
const ATTR_RE = /(\w[\w-]*)="([^"]*)"/g;
function attrs(s) { const out = {}; let m; ATTR_RE.lastIndex = 0; while ((m = ATTR_RE.exec(s))) out[m[1]] = m[2]; return out; }
function oldHas(text) { return typeof text === 'string' && /<(session-message|side-sessions-event|cross-session-message|session-hint)\b/.test(text); }
function oldParse(text) {
  const parts = [];
  if (!oldHas(text)) return { parts, rest: text || '' };
  const peers = [];
  let rest = String(text).replace(/<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g, (_, a, body) => {
    const x = attrs(a); const fromSession = x['from-session'] || '';
    peers.push({ kind: 'peer', from: x.from || '', name: x['from-name'] || '', fromSession, source: x.source || (/^local_/.test(fromSession) ? 'desktop' : ''), body: body.trim() });
    return '';
  });
  rest = rest.replace(/<session-hint>[\s\S]*?<\/session-hint>/g, '');
  rest = rest.replace(/<session-message\b([^>]*)>([\s\S]*?)<\/session-message>/g, (_, a, body) => {
    const x = attrs(a);
    parts.push({ kind: 'message', from: x.from || '', agent: x.agent || '', name: x.name || '', title: x.title || '', relation: x.relation || 'linked', brief: x.kind === 'brief', body: body.trim() });
    return '';
  });
  rest = rest.replace(/<side-sessions-event>([\s\S]*?)<\/side-sessions-event>/g, (_, inner) => {
    const notes = [];
    inner.replace(/<note\b([^>]*)>([\s\S]*?)<\/note>/g, (__, a, body) => {
      const x = attrs(a);
      notes.push({ from: x.from || '', agent: x.agent || '', name: x.name || '', title: x.title || '', status: x.status || 'done', ...(x.driver === 'user' ? { driver: 'user' } : {}), text: body.trim() });
      return '';
    });
    parts.push({ kind: 'event', notes });
    return '';
  });
  parts.push(...peers);
  return { parts, rest: rest.trim() };
}
// 新解析多出来的字段（call、receipt）拿掉之后再比
const strip = ({ parts, rest }) => ({
  rest,
  parts: parts.map((p) => {
    if (p.kind === 'message') { const { call, ...o } = p; return o; }
    if (p.kind === 'event') return { kind: 'event', notes: p.notes.map(({ call, receipt, ...n }) => n) };
    return p;
  }),
});

test('Claude ⇄ Claude：消息、派活、汇报、跨会话消息、提示——卡片拿到的字段与改之前逐项相同', () => {
  const samples = [
    msg(),
    msg({ brief: true, body: '【背景】甲\n【任务】乙' }) + '\n\n' + HINT,
    '用户自己打的字\n\n' + msg({ relation: 'sibling' }),
    event(note(), note({ status: 'failed', text: '出错' }), note({ driver: true })),
    HINT,
    '<cross-session-message from="Desk" from-name="桌面" from-session="local_1">\n你好\n</cross-session-message>',
    '没有信封的普通文字',
    '',
  ];
  for (const s of samples) {
    assert.equal(hasSessionEnvelope(s), oldHas(s), s);
    assert.deepEqual(strip(parseSessionText(s)), oldParse(s), s);
  }
});

test('回执：note 带 receipt="1" 的整块标成回执；回报照旧', () => {
  const r = parseSessionText(event(note({ agent: 'agy', call: 'call_0a1b2c3d', receipt: true })));
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0].kind, 'event');
  assert.equal(r.parts[0].receipt, true);
  assert.equal(r.parts[0].notes[0].receipt, true);
  assert.equal(r.parts[0].notes[0].agent, 'agy');
  const rep = parseSessionText(event(note({ agent: 'codex' })));
  assert.equal(rep.parts[0].receipt, false);
  assert.equal(rep.parts[0].notes[0].agent, 'codex');
});

test('看板块：认作信封、从气泡里拿掉、不进卡片；只有看板块时什么都不剩', () => {
  assert.equal(hasSessionEnvelope(BOARD), true);
  const only = parseSessionText(BOARD);
  assert.deepEqual(only, { parts: [], rest: '' });
  const wake = parseSessionText(event(note()) + '\n\n' + BOARD);
  assert.equal(wake.rest, '');
  assert.deepEqual(wake.parts.map((p) => p.kind), ['event']);
  assert.doesNotMatch(JSON.stringify(wake), /group-board|工作笔记/);
});

test('四家：消息与回报的 agent 都认，别的值当作同一家；同一家在 Claude 页就是 Claude', () => {
  for (const agent of ['claude', 'agy', 'codex', 'dimensio']) {
    const m = parseSessionText(msg({ agent, call: 'call_00000001', brief: true })).parts[0];
    assert.equal(m.agent, agent);
    assert.equal(m.call, 'call_00000001');
    assert.equal(agentOfPart(m.agent), agent);
    const n = parseSessionText(event(note({ agent }))).parts[0].notes[0];
    assert.equal(n.agent, agent);
  }
  const odd = parseSessionText(msg({ agent: 'gemini' })).parts[0];
  assert.equal(odd.agent, '');
  assert.equal(agentOfPart(odd.agent), 'claude');
  assert.equal(agentOfPart(''), 'claude');
});

test('能不能点：会话 id 能点；没开成的别家会话回报里 from 是调用号，不能点', () => {
  assert.equal(openableFrom('8f0e2c1a-0000-4000-8000-000000000000'), true);
  assert.equal(openableFrom('call_0a1b2c3d'), false);
  assert.equal(openableFrom(''), false);
  const n = parseSessionText(event(note({ agent: 'agy', from: 'call_0a1b2c3d', status: 'failed' }))).parts[0].notes[0];
  assert.equal(openableFrom(n.from), false);
});
