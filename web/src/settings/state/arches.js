// @ts-check
// 首页分页扇上每一家画成什么：长期、短期各还剩几成（算法在 quota.js），没有额度可算的念哪一句。
// 纯函数，数由 arches.svelte.js 取来。读不到的一律给 null：「不知道」和「用完了」不能互相顶替。
import { t } from '../../lib/i18n.js';
import { agyAccounts, claudeAccount, codexAccounts, pooled } from './quota.js';

/** long、short：还剩几成，没有上限的是 1；note：不念数、改念这一句 @typedef {{ long: number | null, short: number | null, note?: string, st?: string, tone?: string, loading?: boolean }} Bay */

/** 没有额度上限的：两片都是满的 @param {string} [note] @returns {Bay} */
export const free = (note = t('可用')) => ({ long: 1, short: 1, note });
/** 在用，但一个数都没读到 @returns {Bay} */
export const unread = () => ({ long: null, short: null });

/** @param {{ id: string }[]} list @param {Record<string, any>} usage @param {number} now @returns {Bay} */
export const claudeBay = (list, usage, now) => pooled(list.map((a) => claudeAccount(usage?.[a.id])), now);
/** @param {any[]} list @param {number} now @returns {Bay} */
export const codexBay = (list, now) => pooled(codexAccounts(list), now);
/** @param {any[]} list @param {Record<string, any>} usage @param {number} now @param {Record<string, any>} [blocks] 分派那边记下的，哪个账号此刻被挡着 @returns {Bay} */
export const agyBay = (list, usage, now, blocks) => pooled(agyAccounts(list, usage, blocks), now);
const models = (/** @type {number} */ n) => (n ? free(t('{n} 个模型', { n })) : free());
/** dimensio：配好密钥的几家一共多少个型号。只看本机快照里的 info @param {any} info */
export const dimensioBay = (info) => models((info?.catalog || []).filter((v) => info.providers?.[v.id] || v.custom).reduce((n, v) => n + (v.models?.length || 0), 0));
/** Media Studio：目录里各类的型号，同一个型号出现在几类里只数一次 @param {any} kinds */
export const studioBay = (kinds) => models(new Set(Object.values(kinds || {}).flatMap((k) => (k?.groups || []).flatMap((g) => (g.models || []).map((m) => m.key || `${g.provider?.id}/${m.id}`)))).size);
/** 成员自己的额度：长期是近 7 天，短期是今天；周额度用完了，今天剩多少都用不了 @param {any} mine @returns {Bay} */
export function memberBay(mine) {
  const left = (/** @type {any} */ used, /** @type {any} */ cap) => (cap ? Math.max(0, 1 - (used?.turns || 0) / cap) : 1), l = mine?.limits || {};
  if (!mine) return unread();
  if (mine.unlimited || !(l.weekTurns || l.dayTurns)) return free();
  const long = left(mine.week, l.weekTurns); return { long, short: long > 0 ? left(mine.today, l.dayTurns) : 0 };
}
/**
 * 没在用的几种：合拢成一柄，note 写明差什么（念给读屏）。回 null：在用，数字另算
 * @param {{ runnable?: boolean, switch?: boolean, authed?: boolean } | null} a @param {string} id @param {{ installed?: boolean, builtin?: boolean, pending?: any } | null} [mod]
 * @returns {Bay | null}
 */
export function idleBay(a, id, mod = null) {
  const off = (/** @type {string} */ note, more = {}) => ({ long: null, short: null, st: 'stopped', note, ...more });
  if (mod && !mod.installed && !mod.builtin) return mod.pending ? off(t('重启后可用'), { st: 'invited', tone: 'warn' }) : off(t('未安装'), { st: 'invited' });
  if (!a) return null;
  if (!a.runnable) return off(t('不可用'));
  if (!a.switch) return off(t('已关闭'));
  if (!a.authed) return off(id === 'dimensio' ? t('未配置模型服务') : id === 'studio' ? t('未配置媒体服务') : t('未登录'), { tone: 'warn' });
  return null;
}
