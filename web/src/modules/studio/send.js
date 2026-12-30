// 提交生成任务。生成会计费，所以这里只守一件事：同一次点击不会变成两单。
//   · 每次点击一个新的幂等键；只有上一次「不知道有没有受理」时，内容相同的再次提交才沿用旧键，
//     服务端凭键只回原任务。沿用旧键又被拒的，键照样留着：被拒的是这一次，说明不了上一次有没有受理。
//   · 结果不明时先按键查一次（只读），查不到也不自动重发，交给用户决定。
import { t, tr } from '../../lib/i18n.js';

/** 幂等键。局域网 http 直连不是安全上下文，没有 randomUUID，退回 getRandomValues */
export function newKey(c = globalThis.crypto) {
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  return Date.now().toString(36) + '-' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** 服务端明确没有受理：自己说了 accepted:false，或在校验、鉴权这一步就拒绝。408 是等待超时，不算 */
export function refused(e) {
  if (e?.body?.accepted === false) return true;
  return e?.status >= 400 && e.status < 500 && e.status !== 408;
}

const KIND_FULL = {
  image: (n) => t('同时进行的图像任务已达上限（{n} 项）', { n }),
  video: (n) => t('同时进行的视频任务已达上限（{n} 项）', { n }),
  speech: (n) => t('同时进行的配音任务已达上限（{n} 项）', { n }),
  music: (n) => t('同时进行的音乐任务已达上限（{n} 项）', { n }),
};
/** 满了被拒：原因之后写明没受理、没扣次数、多久后再试 */
const declined = (why, s) => (s ? t('{why}。本次未受理、未扣次数，约 {s} 秒后可重试', { why, s }) : t('{why}。本次未受理、未扣次数，请稍后重试', { why }));

const bodyOf = (e) => (e?.body && typeof e.body === 'object' ? e.body : {});
// 服务端先按键认任务，再看名额与次数：答复是这几种，就说明这个键一次都没受理过
const KEY_CHECKED = ['busy', 'queue_full', 'quota'];
const UNSURE = () => t('未收到服务器确认，任务可能已受理，请先查看作品，再决定是否重试');

/** 提交失败给人看的那一句：满了、次数用完、没受理、不确定，各说各的 */
export function errorText(e, kind = '') {
  if (e?.status === 401) return t('需要登录');
  const b = bodyOf(e);
  const cap = b.capacity;
  if (b.code === 'queue_full') {
    const n = cap?.queue?.limit;
    return declined(n ? t('等待队列已满（上限 {n} 项）', { n }) : t('等待队列已满'), b.retryAfter);
  }
  if (b.code === 'busy' && cap) {
    const own = cap.kinds?.[kind];
    if (cap.total?.available > 0 && own?.available === 0 && KIND_FULL[kind]) return declined(KIND_FULL[kind](own.limit), b.retryAfter);
    if (cap.total?.limit) return declined(t('同时进行的任务已达上限（{n} 项）', { n: cap.total.limit }), b.retryAfter);
  }
  if (b.code === 'unavailable' && b.accepted === false && b.retryAfter) return t('服务器无法读写任务记录，本次未受理，请稍后重试');
  // 服务端给了原因就用原因（次数用完时写明已用、上限和恢复时间）；只有状态码、没有正文的不拿来当文案
  if (refused(e)) return b.error ? tr(b.error) : t('提交失败，本次未受理，请重试');
  return UNSURE();
}

const LOOKUP_MS = 8000;
const within = (p, ms) => {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), ms); })]).finally(() => clearTimeout(timer));
};

/**
 * create(body) 建任务；lookup(key) 按幂等键查 → { job | null }；known(id) 页面上是否已有这个任务。
 * 回 { ok: true, job } 或 { ok: false, error, unclear? }；unclear = 不知道有没有受理，调用方应当对一次账。
 */
export function createSender({ create, lookup, known = () => false, key = newKey, wait = LOOKUP_MS }) {
  const open = new Map();      // 正文 → 还不知道结果的那个键
  return async function send(body) {
    const sig = JSON.stringify(body);
    const before = open.get(sig), k = before || key();
    try {
      const r = await create({ ...body, idempotencyKey: k });
      if (!r?.job?.id) throw new Error('no job');
      open.delete(sig);
      // 上一次其实已经受理，而且用户已经看得到那个任务：说清楚，不当成新任务再摆一遍
      if (r.replayed && known(r.job.id)) return { ok: false, error: t('此前的提交已受理，本次未重复提交') };
      return { ok: true, job: r.job };
    } catch (e) {
      const no = refused(e);
      if (no && (!before || KEY_CHECKED.includes(bodyOf(e).code))) return { ok: false, error: errorText(e, body.kind) };
      open.set(sig, k);
      const r = await within(Promise.resolve().then(() => lookup(k)), wait).catch(() => null);
      if (r?.job?.id) { open.delete(sig); return { ok: true, job: r.job }; }
      // 这一次是被拒的。服务端答得出「没有这个任务」，说明上一次也没受理成，照实说这次的原因；答不出来才说不确定
      const absent = !!r && r.job === null;
      return { ok: false, error: no && !absent && e.status !== 401 ? UNSURE() : errorText(e, body.kind), unclear: true };
    }
  };
}
