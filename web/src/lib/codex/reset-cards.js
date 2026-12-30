// 用掉一张重置卡，新旧两套设置外壳共用。卡用掉撤不回来，所以编号按账号留着：没等到回音的那一次可能已经用掉了，
// 短时间内再点（不管点的是哪一张）带同一个编号，服务器和上游都认得出是同一次。
import { api } from '../api.js';
import { t } from '../i18n.js';

const KEEP = 600_000;
/** @type {Map<string, { key: string, at: number }>} */
const tries = new Map();
const newKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const refuse = (code, error) => Object.assign(new Error(error), { status: 409, body: { code, error } });

/** 成功才返回；没用成、不知道用没用成都抛错，原因代号在 e.body.code。cardId 不给就由上游挑 @param {string} id @param {string} [cardId] */
export async function spendResetCard(id, cardId = '') {
  const last = tries.get(id), key = last && Date.now() - last.at < KEEP ? last.key : newKey();
  tries.set(id, { key, at: Date.now() });
  try {
    const r = await api.post('/api/codex/pool/reset-credit', { id, confirm: true, idempotencyKey: key, ...(cardId ? { creditId: cardId } : {}) });
    // 旧服务器不看结果，没用成也回 200，结果写在 result 里
    const outcome = r?.outcome ?? r?.result?.outcome;
    if (outcome === 'nothingToReset') throw refuse(outcome, t('当前额度无需重置，重置卡未使用'));
    if (outcome === 'noCredit') throw refuse(outcome, t('此账号暂无可用的重置卡'));
    if (outcome !== 'reset' && outcome !== 'alreadyRedeemed') throw refuse('unknown', t('未能确认重置卡是否已使用。10 分钟内重试不会重复扣除。'));
    tries.delete(id);
    return r;
  } catch (e) {
    if (e?.body?.code === 'noCredit' || e?.body?.code === 'nothingToReset') tries.delete(id);
    throw e;
  }
}
