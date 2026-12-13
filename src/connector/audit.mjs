// 连接器的调用记录：每次工具调用一行 JSON（数据根 connector/audit/<年-月>.jsonl），设置页「调用记录」与 agent 操作 connector.audit 读。
// 参数只留摘要（写文件的正文、命令输出不进记录），免得记录本身成了泄露面。

import path from 'node:path';
import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { connectorDir } from './settings.mjs';

const RING = 400;
const ring = [];             // 最近的几百条（重启后从文件补）
let warmed = false;
const dir = () => path.join(connectorDir(), 'audit');
const monthFile = (t) => path.join(dir(), new Date(t).toISOString().slice(0, 7) + '.jsonl');

/**
 * entry：{ owner, grant, client, tool, summary, result: 'ok'|'error'|'denied'|'expired'|'cancelled', ms, note? }
 */
export function recordCall(entry) {
  const e = { at: Date.now(), ...entry, summary: String(entry.summary || '').slice(0, 300), note: entry.note ? String(entry.note).slice(0, 300) : undefined };
  ring.push(e);
  while (ring.length > RING) ring.shift();
  const line = JSON.stringify(e) + '\n';
  mkdir(dir(), { recursive: true }).then(() => appendFile(monthFile(e.at), line)).catch((err) => console.warn('[connector] 调用记录没写上：', err?.message || err));
  return e;
}

async function warm() {
  if (warmed) return;
  warmed = true;
  try {
    const files = (await readdir(dir())).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort().slice(-2);
    const old = [];
    for (const f of files) {
      const text = await readFile(path.join(dir(), f), 'utf8').catch(() => '');
      for (const ln of text.split('\n')) { if (!ln.trim()) continue; try { old.push(JSON.parse(ln)); } catch {} }
    }
    const seen = new Set(ring.map((x) => x.at + '|' + x.tool));
    const merged = [...old.filter((x) => !seen.has(x.at + '|' + x.tool)), ...ring].sort((a, b) => a.at - b.at).slice(-RING);
    ring.length = 0;
    ring.push(...merged);
  } catch {}
}

/** 最近的调用（新的在前）。owner 给了只看这个身份的；grant 给了只看那条授权的。 */
export async function recentCalls({ owner = '', grant = '', limit = 100 } = {}) {
  await warm();
  return ring.filter((e) => (!owner || e.owner === owner) && (!grant || e.grant === grant)).slice(-Math.min(Math.max(1, limit), RING)).reverse();
}

export function _resetAuditForTest() { ring.length = 0; warmed = false; }
