// Codex 引用线程：侧栏把一条线程拖进输入栏 / 另一条线程时，把那条线程双方的正文整理成 Markdown，
// 落进调用者自己的 uploads，当附件挂进输入栏；发送时路径进提示词，Codex 按需去读。
// 同 Claude 的 /api/session/quote、Antigravity 的 session-quote.mjs（存盘名格式一致：<时间戳>-chatref-<id>--<标题>.md）。

import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sanitizeName } from '@bridge/core/runtime/paths.mjs';
import * as codexHist from './codex-history.mjs';

const trimTitle = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 80);

/** 只要双方正文：空消息跳过，附件只列名字（被引线程里的图/文件路径对新线程没意义，也可能已被清掉）。 */
export function extractCodexTurns(messages = []) {
  const turns = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    let text = String(m.text || '').trim();
    const names = (Array.isArray(m.attachments) ? m.attachments : []).map((a) => a?.name).filter(Boolean);
    if (names.length) text = (text ? text + '\n\n' : '') + `（附件：${names.join('、')}）`;
    if (!text) continue;
    turns.push({ role: m.role, text });
  }
  return turns;
}

export function codexThreadMarkdown(turns = [], { id = '', title = '', at = new Date() } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const lines = [
    '---',
    `title: "${String(title).replace(/"/g, '\\"')}"`,
    `thread_id: ${id}`,
    `exported_at: "${iso}"`,
    'source: "claude-bridge 引用对话（Codex）"',
    '---',
    '',
    `# ${title || ('线程 ' + String(id).slice(0, 8))}`,
    '',
    '> 这是用户从另一条 Codex 线程里拖过来的【引用】，下面是那条线程的完整记录（只含双方正文，命令与改文件的过程已略去）。把它当作这次对话的背景材料，结合用户这条消息作答；用户没问到的部分不必复述。',
    '',
  ];
  for (const t of turns) {
    lines.push(t.role === 'user' ? '## 我' : '## Codex', '', t.text, '');
  }
  return lines.join('\n');
}

/** ctx 须已核过归属（ownsThread）。返回 { ok, path, name, file, count, id }。 */
export async function quoteCodexThread(ctx, { id = '', title = '' } = {}) {
  const sid = String(id || '');
  const conv = codexHist.loadConversation(sid, ctx.codexHist, { home: null });
  if (!conv) throw Object.assign(new Error('找不到这条线程'), { status: 404 });
  const turns = extractCodexTurns(conv.messages);
  if (!turns.length) throw Object.assign(new Error('这条线程还没有内容'), { status: 422 });
  const finalTitle = trimTitle(title) || trimTitle(conv.title) || ('线程 ' + sid.slice(0, 8));
  mkdirSync(ctx.uploads, { recursive: true });
  const safeId = sid.replace(/[^A-Za-z0-9_-]/g, '_').replace(/--+/g, '-');
  const safeTitle = sanitizeName(finalTitle.replace(/[\\/]+/g, ' ')).replace(/[.\s]+$/, '').slice(0, 60) || 'conversation';
  const file = `${Date.now()}-chatref-${safeId}--${safeTitle}.md`;
  const dest = path.join(ctx.uploads, file);
  await writeFile(dest, codexThreadMarkdown(turns, { id: sid, title: finalTitle, at: new Date() }), 'utf8');
  return { ok: true, path: dest, name: safeTitle, file, count: turns.length, id: sid };
}
