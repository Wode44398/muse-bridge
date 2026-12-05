// 这个身份眼下在跑的 Codex 轮与在等人的卡：GET /api/active 与总线 hello 的 ext（手机后台服务、桌面壳据此知道「还有别的分页在干活」）。

import { getLiveGens } from '@bridge/core/runtime/gen.mjs';
import { sessionQuestions } from '@bridge/core/runtime/questions.mjs';
import { codexGenKey } from './agents/codex/gen.mjs';

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

export function codexLive(ctx) {
  if (!ctx?.allowCodex) return null;
  const runs = [];
  const asks = [];
  for (const g of getLiveGens(codexGenKey(ctx.key || 'admin'))) {
    runs.push({ sessionId: g.sessionId || null, userText: clip(g.userText, 200), startedAt: g.startedAt || 0 });
    if (!g.sessionId) continue;
    for (const e of sessionQuestions.list(g.sessionId)) {
      if (e.ownerKey && e.ownerKey !== ctx.key) continue;
      const q = Array.isArray(e.questions) ? e.questions[0] : null;
      asks.push({ sessionId: g.sessionId, id: String(e.qid || ''), kind: e.kind || 'question', header: clip(q?.header, 60), question: clip(q?.question, 200) });
    }
  }
  return { agent: 'codex', label: 'Codex', runs, asks };
}
