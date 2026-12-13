// ctx.share.file / ctx.share.revoke / ctx.share.files：插件给外部服务发单文件公网直链（/s/<token>），并能随时作废。
//
// 铸链走进程内的 POST /api/share（以 as 的身份），与界面、agent 操作同一套路径守卫：只能发这个身份工作区里的文件，
// 越界、经链接逃出、数据根与 .bridge 一律拒。插件自己记一本登记簿（<插件数据目录>/share-files.json：token → 用的哪个身份），
// revoke 时以同一个身份调 /api/share/revoke——插件只能撤自己铸的。

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { kernel } from './state.mjs';
import { readJson, writeJson } from '../jsonfile.mjs';
import { internalRequest, setInternalRouter } from '../agent-api/internal.mjs';

const DEFAULT_TTL_S = 3600;

// 身份句柄 → 能存盘、之后能还原成同一个身份的写法
const asSpec = (who, as) => (who.kind === 'sandbox' ? { sandbox: who.name } : as);

export function makeShareFileMethods(ctx, { resolveAs }) {
  const ledgerFile = () => path.join(ctx.dataDir, 'share-files.json');
  const readLedger = () => readJson(ledgerFile(), {}) || {};
  const writeLedger = (m) => { try { mkdirSync(ctx.dataDir, { recursive: true }); writeJson(ledgerFile(), m, 1); } catch {} };
  const router = () => { if (kernel.hasService('router')) setInternalRouter(kernel.service('router')); };
  const need = () => { if (!kernel.isActive('share')) throw new Error('「分享链接」功能关着，开不了公开链接'); };

  return {
    // 把这个身份工作区里的一个文件发成公网直链：url 直接回文件字节（带 Content-Type / Content-Length，支持 Range）。
    // opts：{ ttl（秒，缺省 3600，60 秒 ~ 30 天）, password?, maxDownloads?（1~100，取完即失效）, inline? }
    // 返回 { url, path, token, expiresAt, size, mime, maxDownloads?, locked }
    async file(as, relPath, { ttl = DEFAULT_TTL_S, password, maxDownloads, inline } = {}) {
      const who = resolveAs(ctx, as);
      need();
      const root = path.resolve(who.uctx.cwd);
      let rel = String(relPath && typeof relPath === 'object' ? relPath.path : relPath || '');
      if (rel && path.isAbsolute(rel)) {
        const r = path.relative(root, path.resolve(rel));
        rel = r && !r.startsWith('..') && !path.isAbsolute(r) ? r : '';
      }
      if (!rel) throw new Error('没有能分享的文件（要在这个身份的工作区里）');
      // 传错（'1h'、null、对象）就报错：不能让链接悄悄活得比缺省更久，也不能悄悄变成 60 秒
      const ttlSeconds = typeof ttl === 'number' || typeof ttl === 'string' ? Number(ttl) : NaN;
      if (!Number.isFinite(ttlSeconds) || String(ttl).trim() === '') throw new Error('ttl 要是秒数');
      const body = {
        path: rel, ttlSeconds,
        ...(password ? { password: String(password) } : {}),
        ...(maxDownloads != null ? { maxDownloads } : {}),
        ...(typeof inline === 'boolean' ? { inline } : {}),
      };
      router();
      const r = await internalRequest(who.identity, 'POST', '/api/share', body, { timeoutMs: 30_000 });
      if (r.status !== 200 || !r.json?.ok) throw new Error((r.json && r.json.error) || r.text || ('分享失败 HTTP ' + r.status));
      const j = r.json;
      const m = readLedger();
      const now = Date.now();
      for (const [t, e] of Object.entries(m)) if (!e || e.expiresAt < now) delete m[t];
      m[j.token] = { as: asSpec(who, as), name: j.name, expiresAt: j.expiresAt, createdAt: now };
      writeLedger(m);
      return {
        url: j.url || null, path: j.path, token: j.token, expiresAt: j.expiresAt, size: j.size, mime: j.mime,
        ...(j.maxDownloads ? { maxDownloads: j.maxDownloads } : {}), locked: !!j.locked,
      };
    },

    // 作废这个插件铸过的一条直链：之后立即 404。返回 true = 撤掉了；false = 早已过期 / 不存在。
    async revoke(token) {
      const t = String(token || '');
      const m = readLedger();
      const e = Object.hasOwn(m, t) ? m[t] : null;
      if (!e) throw new Error('不是这个插件铸的链接');
      need();
      const who = resolveAs(ctx, e.as);
      router();
      const r = await internalRequest(who.identity, 'POST', '/api/share/revoke', { token: t }, { timeoutMs: 15_000 });
      delete m[t];
      writeLedger(m);
      if (r.status === 404) return false;
      if (r.status !== 200) throw new Error(r.text || ('撤销失败 HTTP ' + r.status));
      return true;
    },

    // 这个插件铸过、还没到期的直链：[{ token, name, createdAt, expiresAt }]（新的在前）
    files() {
      const now = Date.now();
      return Object.entries(readLedger()).filter(([, e]) => e && e.expiresAt > now)
        .map(([token, e]) => ({ token, name: e.name, createdAt: e.createdAt, expiresAt: e.expiresAt }))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
  };
}
