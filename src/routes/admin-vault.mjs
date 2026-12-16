// 设置「服务器 › 默认文件夹」的接口（config.json 的 vaultPath，服务端里叫 VAULT）。由 routes/admin.mjs 挂上，闸门复用那边的。
//
//   GET  /api/admin/vault   { active, saved, envLocked, pending, exists, membersRoot }
//                           active＝这次启动在用的；saved＝config.json 里写着的（改了还没重启时两者不同）
//   POST /api/admin/vault   { path } 写进 config.json 的 vaultPath，回同一份状态
//
// 不热更新：VAULT 在启动时被好几处读进自己的常量（权限沙箱的敏感目录表、各身份的 cwd、交付文件的根目录），
// 运行中换掉会出现「一半模块看新值、一半看旧值」，所以只写配置，前端提示「重启服务端后生效」并给重启入口。
import path from 'node:path';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { readBody } from '../runtime/body.mjs';
import { CONFIG_PATH, VAULT, NATIVE_ROOT, FEATURES } from '../config/index.mjs';

const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };

function readConfigRaw() {
  const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^﻿/, ''));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('config.json 不是一个 JSON 对象');
  return raw;
}

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
// Windows 上大小写、末尾斜杠不同也算同一个文件夹
const same = (a, b) => {
  const n = (p) => path.resolve(String(p || '')).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

export function vaultState() {
  let saved = '';
  try { saved = String(readConfigRaw().vaultPath || ''); } catch {}
  const envLocked = !!process.env.VAULT_PATH;
  // 配置里没写就是代码默认值，也就是正在用的那个
  const want = envLocked ? VAULT : saved || VAULT;
  return {
    active: VAULT,
    saved: want,
    envLocked,
    pending: !same(want, VAULT),
    exists: isDir(want),
    membersRoot: FEATURES.multiUser ? NATIVE_ROOT : '',
  };
}

// 只改 vaultPath 这一个键，其余原样；读不出来就拒绝（绝不拿空对象覆盖整份配置）。临时档 + 改名，防写一半。
export function writeVaultPath(p) {
  if (process.env.VAULT_PATH) return { error: '默认文件夹由环境变量 VAULT_PATH 指定，此处无法修改' };
  const raw0 = String(p || '').trim().replace(/^["']|["']$/g, '');
  if (!raw0) return { error: '请输入文件夹路径' };
  if (!path.isAbsolute(raw0)) return { error: '请输入完整路径（以盘符或 / 开头）' };
  const abs = path.resolve(raw0);
  if (!existsSync(abs)) return { error: '文件夹不存在：' + abs };
  if (!isDir(abs)) return { error: '该路径不是文件夹：' + abs };
  let raw;
  try { raw = readConfigRaw(); } catch (e) { return { error: '无法读取 config.json，未作任何更改：' + (e?.message || e) }; }
  raw.vaultPath = abs;
  try {
    const tmp = CONFIG_PATH + '.tmp';
    writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
    renameSync(tmp, CONFIG_PATH);
  } catch (e) { return { error: '写入 config.json 失败：' + (e?.message || e) }; }
  return { ok: true, ...vaultState() };
}

export function registerVaultAdminRoutes(router, { gate, audit }) {
  router.on('GET', '/api/admin/vault', (req, res) => {
    if (!gate(req, res)) return;
    J(res, 200, vaultState());
  });
  router.on('POST', '/api/admin/vault', async (req, res) => {
    if (!gate(req, res)) return;
    let b = {};
    try { b = JSON.parse(await readBody(req)) || {}; } catch { J(res, 400, { error: '请求格式无效' }); return; }
    const r = writeVaultPath(b.path);
    if (!r.error) audit?.(req, 'vault', { meta: { path: r.saved } });
    J(res, r.error ? 400 : 200, r);
  });
}
