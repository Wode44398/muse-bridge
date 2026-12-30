// Codex 设置（方案第十一节）：管理员读写；成员只读自己的有效值（能选哪些审批 / 沙箱档、同时能跑几轮）。

import { registerMemoryRoutes } from './memory.mjs';
import path from 'node:path';
import os from 'node:os';
import * as accounts from '../pool/accounts.mjs';
import { hostStatus } from '../pool/hosts.mjs';
import { locateCodex, BUNDLED_CODEX_DIR } from '../runtime/binary.mjs';
import { policyDefaults, APPROVAL_POLICIES, SANDBOXES } from '../approvals/index.mjs';
import { effectiveSettings, cleanApproval, cleanBehavior, behaviorSettings, BEHAVIOR_CHOICES, INSTRUCTIONS_MAX } from '../settings.mjs';
import { codexCtxOf, adminCtxOf, readJsonBody, replyJson } from './common.mjs';

const under = (file, dir) => {
  if (!file || !dir) return false;
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// 这台服务器现在用的是哪一份 Codex（设置页「Codex 程序」那一行）：路径、来源、版本（版本取自在跑的进程，停着时没有）
function cliInfo() {
  let hit = null;
  try { hit = locateCodex(); } catch {}
  const file = hit?.file || '';
  const localapp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  let source = 'path';
  if (file && process.env.CODEX_BIN && path.resolve(process.env.CODEX_BIN) === path.resolve(file)) source = 'env';
  else if (under(file, BUNDLED_CODEX_DIR)) source = 'bundled';
  else if (hit?.appServerArgs) source = 'download';
  else if (under(file, path.join(localapp, 'OpenAI', 'Codex')) || /[\\/]WindowsApps[\\/]OpenAI\.Codex_/i.test(file)) source = 'desktop';   // 后者是商店版
  else if (under(file, path.join(os.homedir(), '.codex'))) source = 'plugin';
  else if (hit?.npm || under(file, path.join(appdata, 'npm'))) source = 'npm';
  let version = null;
  for (const a of [accounts.LOCAL_ID, ...accounts.listAccounts().map((x) => x.id)]) {
    try { version = hostStatus(a)?.version || null; } catch {}
    if (version) break;
  }
  return { file: path.isAbsolute(file) ? file : '', command: path.isAbsolute(file) ? '' : file, source, version };
}

function adminView(ctx) {
  return {
    effective: effectiveSettings(ctx),
    settings: { ...accounts.poolSettings(), behavior: behaviorSettings() },
    choices: {
      approvals: APPROVAL_POLICIES, sandboxes: SANDBOXES, member: policyDefaults({ kind: 'user' }),
      behavior: BEHAVIOR_CHOICES, instructionsMax: INSTRUCTIONS_MAX,
    },
    platform: process.platform,
    cli: cliInfo(),
  };
}

import { registerDesktopRoutes } from './desktop.mjs';

export function registerCodexSettingsRoutes(router, { identify }) {
  registerDesktopRoutes(router, identify);
  registerMemoryRoutes(router, identify);
  const codexCtx = codexCtxOf(identify);
  const adminCtx = adminCtxOf(identify);

  router.on('GET', '/api/codex/settings', (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    if (ctx.kind !== 'admin') { replyJson(res, 200, { effective: effectiveSettings(ctx) }); return; }
    replyJson(res, 200, adminView(ctx));
  });

  router.on('POST', '/api/codex/settings', async (req, res) => {
    const ctx = adminCtx(req, res); if (!ctx) return;
    const body = await readJsonBody(req, res); if (!body) return;
    const patch = { ...body };
    if (body.approval) patch.approval = cleanApproval(body.approval);
    if (Object.hasOwn(body, 'behavior')) patch.behavior = cleanBehavior(body.behavior);
    delete patch.features;   // 特性开关由审批桥按线程下发（「允许 Codex 提问」走 behavior.askUser），不在这里直接改
    accounts.setPoolSettings(patch);
    replyJson(res, 200, { ok: true, ...adminView(ctx) });
  });
}
