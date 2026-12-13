// stage export：真实会话 → 可编辑的剧本（+ 素材、替换清单、时长清单）。只读源数据。
// 输出目录：剧本.json、assets/（长的工具结果、工作流结果）、替换清单.md（脱敏规则逐条的次数与上下文）、时长清单.md（被截短的真实时长）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRecords, mainChain } from './chain.mjs';
import { exportSession } from './session.mjs';
import { makeScrubber } from './scrub.mjs';
import { compileScript } from '../scene/compile.mjs';

function findSessionFile(configDir, sid) {
  const root = path.join(configDir, 'projects');
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const f = path.join(root, d.name, sid + '.jsonl');
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`在 ${root} 下找不到会话 ${sid}`);
}

const fmtMs = (v) => (v >= 60_000 ? `${Math.floor(v / 60_000)} 分 ${Math.round((v % 60_000) / 1000)} 秒` : `${(v / 1000).toFixed(1)} 秒`);

/**
 * sids：要导出的会话（顺序即剧本里 s1、s2…）。configDir：那个身份的 Claude 配置目录。
 * sideDir：那个身份的 bridge 旁路数据目录（家族关系等；成员是 <成员根>/.bridge，主机管理员是数据根）。
 * names：要换掉的名字（成员名、系统用户名……）。
 */
// 自定义服务模型的显示名：在给的几份 claude-providers 登记里找同 id 的服务、同 id 的模型
function modelLabels(ids, providerFiles) {
  const regs = [];
  for (const f of providerFiles) { try { regs.push(...(JSON.parse(fs.readFileSync(f, 'utf8')).providers || [])); } catch { /* 没有 */ } }
  const out = {};
  for (const id of ids) {
    const m = /^custom:(p-[0-9a-f]{6,12}):(.+)$/.exec(id);
    const p = m && regs.find((x) => x.id === m[1]);
    const mm = p && (p.models || []).find((x) => x.id === m[2]);
    out[id] = mm && mm.label && mm.label !== m[2] ? mm.label : '';
  }
  return out;
}

export function exportScenes({ sids, configDir, sideDir, names = [], out, tz = 'Asia/Shanghai', providerFiles = [] }) {
  if (!sids.length) throw new Error('要给至少一个会话 id');
  const assets = new Map();
  const timing = [];
  const sessions = [];
  const cwds = new Map();     // 真实 cwd -> 项目 id
  const models = new Map();
  let first = Infinity;

  // 家族表（bridge 的父子会话登记）：开子会话的那次工具调用 id → 子会话；会话名 / id → 会话
  let family = {};
  try { family = JSON.parse(fs.readFileSync(path.join(sideDir, 'claude-session-family.json'), 'utf8')).links || {}; } catch { /* 没有 */ }
  const idOf = new Map(sids.map((sid, i) => [sid, `s${i + 1}`]));
  const links = {
    spawnOf: (toolUseId) => { for (const [child, l] of Object.entries(family)) if (l.toolUseId === toolUseId && idOf.has(child)) return idOf.get(child); return null; },
    sessionOf: (to, from) => {
      if (to === 'parent' && family[from] && idOf.has(family[from].parent)) return idOf.get(family[from].parent);
      if (idOf.has(to)) return idOf.get(to); for (const [child, l] of Object.entries(family)) if (l.name === to && idOf.has(child)) return idOf.get(child); return null; },
  };

  sids.forEach((sid, i) => {
    const file = findSessionFile(configDir, sid);
    const records = mainChain(readRecords(file));
    const cwd = (records.find((r) => r.cwd) || {}).cwd || '';
    for (const r of records) if (r.type === 'assistant' && r.message && r.message.model && r.message.model !== '<synthetic>') models.set(r.message.model, (models.get(r.message.model) || 0) + 1);
    const id = `s${i + 1}`;
    const res = exportSession({ records, sid, id, sessionDir: path.join(path.dirname(file), sid), at0: Date.now(), assets, links });
    if (cwd && !cwds.has(cwd)) cwds.set(cwd, `p${cwds.size + 1}`);
    // 子会话常常没有 ai-title：用开它时起的名字（家族表里的标题）
    const title = res.session.title || (family[sid] && family[sid].title) || undefined;
    sessions.push({ ...res.session, ...(title ? { title } : {}), ...(cwd ? { project: cwds.get(cwd) } : {}), _sid: sid });
    timing.push(...res.timing.map((t) => ({ ...t, session: id })));
    first = Math.min(first, res.firstAt);
  });

  // 父子会话：两头都在这次导出里才连上
  for (const s of sessions) {
    const link = family[s._sid];
    const parent = link && sessions.find((p) => p._sid === link.parent);
    if (parent) s.parent = { session: parent.id, kind: link.kind === 'fork' ? 'fork' : 'spawn', ...(link.name ? { name: link.name } : {}) };
  }

  // 剧本里出现的自定义服务模型：带进 stage.models，灌状态时登记成同 id 的服务（显示名找不到就留空，请人填）
  const customIds = new Set();
  JSON.stringify(sessions, (k, v) => { if (typeof v === 'string' && /^custom:p-[0-9a-f]{6,12}:/.test(v)) customIds.add(v); return v; });
  for (const id of models.keys()) if (/^custom:p-/.test(id)) customIds.add(id);
  const modelMap = modelLabels([...customIds], providerFiles);

  const model = [...models.entries()].filter(([m]) => /^claude-/.test(m)).sort((a, b) => b[1] - a[1])[0]?.[0] || 'claude-opus-5-5';
  const script = {
    version: 1,
    title: sessions[0].title || '',
    stage: { at: new Date(Number.isFinite(first) ? first : Date.now()).toISOString(), tz, lang: 'zh', theme: 'dark', seed: 1, model, ...(customIds.size ? { models: modelMap } : {}) },
    projects: [...cwds.entries()].map(([cwd, id]) => ({ id, name: path.basename(cwd), dir: path.basename(cwd) })),
    sessions: sessions.map(({ _sid, ...s }) => s),
  };

  // 脱敏：各身份的绝对路径换成演示路径；名字换成 demo
  const home = os.userInfo().homedir;
  const scrub = makeScrubber({
    paths: [
      ...[...cwds.keys()].map((c) => ({ from: c, to: 'C:\\Users\\demo\\' + path.basename(c), why: '工作目录' })),
      { from: configDir, to: 'C:\\Users\\demo\\.claude', why: 'Claude 配置目录' },
      { from: path.dirname(sideDir), to: 'C:\\Users\\demo', why: '成员目录' },
      { from: home, to: 'C:\\Users\\demo', why: '家目录' },
      { from: os.tmpdir(), to: 'C:\\Users\\demo\\AppData\\Local\\Temp', why: '临时目录' },
    ].sort((a, b) => b.from.length - a.from.length),
    words: [...new Set([...names, os.userInfo().username].filter(Boolean))].map((w) => ({ from: w, to: 'demo', why: '用户名 / 成员名' })),
  });
  const clean = scrub.deep(script);
  const cleanAssets = new Map([...assets].map(([k, v]) => [k, scrub.str(v)]));

  fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(out, '剧本.json'), JSON.stringify(clean, null, 2) + '\n');
  for (const [rel, text] of cleanAssets) fs.writeFileSync(path.join(out, rel), text);
  // 编译一遍：导出的剧本必须能直接装（素材已写好，编译会去读）
  compileScript(clean, { baseDir: out });

  // 乱码：Windows 控制台按 GBK 输出、CLI 当 UTF-8 解码，非法字节已经变成 U+FFFD——源转录里就丢了，还原不回来，只能标出来让人改写
  const garbled = [];
  const look = (where, text) => {
    const n = typeof text === 'string' ? (text.match(/�/g) || []).length : 0;
    if (n >= 3) { const i = text.indexOf('�'); garbled.push({ where, n, sample: text.slice(Math.max(0, i - 30), i + 50).replace(/\s+/g, ' ') }); }
  };
  for (const ss of clean.sessions) for (const t of ss.live) for (const b of t.blocks) {
    const name = b.tool || (b.workflow && '工作流') || (b.agent && '子 agent') || Object.keys(b)[0];
    if (typeof b.result === 'string') look(`${ss.id} · ${name}（${(b.input && b.input.description) || ''}）`, b.result);
    if (typeof b.text === 'string') look(`${ss.id} · 正文`, b.text);
  }
  for (const [rel, text] of cleanAssets) look(rel, text);

  const st = scrub.stats();
  const lines = ['# 替换清单', '', `导出：${sids.join('、')}。下面每条规则替换了几处、举了最多三个上下文例子（【原文 → 替换】）。`,
    '剧本与 assets/ 里的文字都已替换；还有不想出镜的词，直接在剧本里改。', ''];
  if (!st.length) lines.push('（没有命中任何规则）');
  for (const s of st) {
    lines.push(`## ${s.why}：${s.count} 处 → \`${s.to}\``, '');
    for (const e of s.examples) lines.push('- …' + e.replace(/`/g, 'ˋ') + '…');
    lines.push('');
  }
  const unnamed = Object.entries(modelMap).filter(([, v]) => !v).map(([k]) => k);
  if (unnamed.length) {
    lines.push('## 自定义服务模型（请填显示名）', '', '剧本 `stage.models` 里这些模型找不到原来的显示名（原服务已删除或不在这个身份下），留空会显示裸 id，请填上想出镜的名字：', '');
    for (const k of unnamed) lines.push('- `' + k + '`');
    lines.push('');
  }
  if (garbled.length) {
    lines.push('## 源转录里就是乱码的（还原不了，请改写）', '', 'Windows 控制台的 GBK 输出被 CLI 当 UTF-8 解码，非法字节在原转录里已经变成 �，原文丢了。片子里出镜的话，把这些结果改成干净的文字。', '');
    for (const g of garbled) lines.push(`- ${g.where}：${g.n} 个 �，例：…${g.sample.replace(/`/g, 'ˋ')}…`);
    lines.push('');
  }
  lines.push('## 没有动的', '', '- 模型名（含自定义服务的 `custom:<服务 id>:<型号>`）、token 数、工具名。', '- 审批结论按转录里的 `permissionDecision` 还原：用户批准 → `approve: "click"`，用户拒绝 → `"deny"`；被钩子拦下的是出错的工具结果，不是审批卡。', '');
  fs.writeFileSync(path.join(out, '替换清单.md'), lines.join('\n'));

  const tl = ['# 时长清单', '', '剧本里的间隔与耗时按真实值导出，但设了上限（块间 3 秒、工具 10 秒、思考 6 秒、子 agent 15 秒、工作流 30 秒）。',
    '下面是被截短的那些，真实值供改写时参考。轮与轮之间的真实间隔不进剧本（现场轮由人发消息开演）。', ''];
  if (!timing.length) tl.push('（没有被截短的）');
  for (const t of timing) tl.push(`- ${t.session} · ${t.where}：真实 ${fmtMs(t.real)}，剧本里 ${fmtMs(t.used)}`);
  fs.writeFileSync(path.join(out, '时长清单.md'), tl.join('\n') + '\n');

  return { out, garbled: garbled.length, sessions: clean.sessions.map((s) => ({ id: s.id, title: s.title, turns: s.live.length, blocks: s.live.reduce((n, t) => n + t.blocks.length, 0) })), assets: cleanAssets.size, scrubbed: st.reduce((n, s) => n + s.count, 0), clipped: timing.length };
}
