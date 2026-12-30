// Harness reverse-proxy + 实例池：把 dimensio 底座（独立的 Node 进程，只听 127.0.0.1）挂进 bridge 的
// /api/harness/* 前缀。bridge 只做反代（流式直通，SSE /api/run 原样可用），harness 作为受监管的子进程运行。
//
// ── 多用户（三端拆分 P2，2026-09-28）──
// harness 本身是【单租户】的：一个进程 = 一套会话 / 配置 / 记忆 / 项目表，反代也不告诉它「是谁在请求」。
// 所以多用户的做法是「每个用户一个进程」：
//   · 管理员：沿用原来那个实例（HARNESS_PORT，默认 8799）和它的全部数据，零迁移、行为不变。
//   · 注册用户：按需拉起自己的实例（端口从 DIMENSIO_TENANT_PORT_BASE 往上找空的），所有数据位置经环境变量
//     改道进该用户自己的 .bridge/dimensio/，工作区就是他的私有文件夹；并以「租户模式」启动——访问范围锁死
//     「仅工作空间」、越界一律拒绝不弹审批、关掉 Antigravity / 本机模型 provider 与连 Edge、看不到扩展中心。
//   · 同时在跑的用户实例有上限（DIMENSIO_MAX_TENANTS，默认 4）；闲置 DIMENSIO_TENANT_IDLE_MS（默认 20 分钟）
//     且没有在跑的轮就排空退出；满了就挤掉最久没用、此刻空闲的那个，都不空闲才回 503。
// 反代按请求者身份（ctx.key）选实例；前端不用改，请求还是走 /api/harness/*。
//
// 准入：requireCtx + ctx.allowDimensio（全局开关 ∩ 按人授权 ∩ dimensio 支持多用户，见 identity.mjs）。

import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { requireCtx } from '@bridge/core/runtime/identity.mjs';
import { tagSessions } from '@bridge/core/collab/list-tags.mjs';
import { PV_PUBLIC_DOMAIN, PORT as BRIDGE_PORT, ROOT, NATIVE_ROOT, SYSTEM_DIR, VAULT, config, userRoot } from '@bridge/core/config/index.mjs';
import { PROGRAM_ROOT } from '@bridge/core/runtime/paths.mjs';
import { DESKTOP_HOST_FILE } from '@bridge/core/runtime/desktop-host.mjs';
import { EXT_REGISTRY_FILE } from '@bridge/core/extensions.mjs';
import { memberDimensioRegistries } from '@bridge/core/member-skills.mjs';
import { outboundProxyStatus } from '@bridge/core/runtime/net-proxy.mjs';
import { devicesEnabled } from '@bridge/core/runtime/devices.mjs';
import { ensureHostSecret } from '@bridge/core/runtime/host-secret.mjs';
import { mintAgentDeviceToken } from '@bridge/core/runtime/agent-device-token.mjs';
import { ensureHarnessUp, killTreeAndWait, stopHarnessGracefully } from '../runtime/harness-watchdog.mjs';
import { harnessDataEnv, readEnvFile, harnessEnvFile, harnessItemPath, planHarnessData, prepareHarnessData, trashedHarnessDirs } from '../runtime/harness-data.mjs';
import { harnessDir } from '../harness-dir.mjs';
import { CORE_REGISTER_URL } from '@bridge/core/modules/core-resolve.mjs';
import { agentEnabled } from '@bridge/core/runtime/agent-status.mjs';
import { HARNESS_VERSION_PATH_RE } from '@bridge/core/runtime/harness-version/common.mjs';
import { accountEvents } from '@bridge/core/runtime/account-lifecycle.mjs';
import { onOwnKeysChange, ownKeysOpen } from '@bridge/core/runtime/own-keys.mjs';
import { ownerKey, ranByAdmin } from '@bridge/core/runtime/principal.mjs';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { assistantCaller, agentKeyLogin } from '@bridge/core/runtime/user-only.mjs';
import { boxedVars, openBoxed, spawnBoxed } from '../runtime/boxed.mjs';
import { dropDimensioRuns } from '../runtime/collab-live.mjs';   // 协作在跑表的缓存：子进程退出就清掉这个账号的

// harness 位置见 harness-dir.mjs（仓库满配 = 程序目录的 harness/，离线包 = 扩展目录自带）。
const HARNESS_DIR = harnessDir();

// S2：管理员实例的可写状态落在哪（见 runtime/harness-data.mjs）。harness 是扩展自带的（离线包装在数据根里，安装包本机
// 服务端）时是 <数据根>/dimensio——扩展一更新 / 卸载，harness 目录整个换掉，设置页存的 key、自定义服务、运行配置、项目表
// 不能跟着丢；程序目录内置的 harness（维护者正式服、install-windows、install.sh、Docker、测试服）默认位置照旧，一个都不改。
const MODULES_DIR = path.resolve(process.env.BRIDGE_MODULES_DIR || path.join(ROOT, 'modules'));
const ADMIN_DATA = planHarnessData({ dataRoot: ROOT, programRoot: PROGRAM_ROOT, harnessDir: HARNESS_DIR, modulesDir: MODULES_DIR });
// 管理员实例加载的 .env（用户实例共用这一份厂商 key）。
const ADMIN_ENV_FILE = harnessEnvFile({ dataDir: ADMIN_DATA.dataDir, harnessDir: HARNESS_DIR });
// 旧数据一次性搬进数据目录：导入时就开搬（大目录也不挡 bridge 起服），管理员实例第一次拉起前等它搬完；搬的期间
// /api/harness 直接回 503 说明原因（见 registerHarnessRoutes），不让请求无声挂着、被当成卡死去重启。
// 旧位置：扩展自带的 harness 目录 > <数据根>/harness（搬家工具落地的源码形态数据）> 扩展刚换下来的旧版（registry.mjs 的 .trash）；
// 只认数据根 / 扩展目录里面的，程序目录内置的 harness/ 不搬（测试 / 开发实例把数据根指到临时目录时那是正式服的真数据）。
let adminPrepared = null;            // prepareHarnessData 的结果：本次没复制成先指回原件的项、替使用者定的默认工作区
let adminDataSettled = !ADMIN_DATA.migrate;
const ADMIN_DATA_READY = prepareHarnessData({
  ...ADMIN_DATA,
  dataRoot: ROOT,
  programRoot: PROGRAM_ROOT,
  harnessDir: HARNESS_DIR,
  modulesDir: MODULES_DIR,
  legacyDirs: [path.join(ROOT, 'harness')],
  trashDirs: trashedHarnessDirs(path.join(MODULES_DIR, '.trash')),
  // 没人指定 dimensio 工作区时用 bridge 工作空间（向导一直往 .env 里写的就是它；S1 停写 .env 后靠这里兜住）。
  defaults: { WORKSPACE_DIR: VAULT },
})
  .then((r) => { adminPrepared = r; })
  .catch((e) => { console.error('[harness] 数据目录准备出错（照常拉起）：', e?.message || e); })
  .finally(() => { adminDataSettled = true; });
// 管理员实例实际在用的 .env：本次 .env 没复制成时先用原件。
const currentAdminEnvFile = () => adminPrepared?.fallbacks?.HARNESS_ENV_FILE || ADMIN_ENV_FILE;
// 管理员实例的数据位置环境（进程环境 + 数据目录 / 迁移定下的项），同下方 admin 的 env。
const adminDataEnv = () => ({ ...process.env, ...harnessDataEnv({ dataDir: ADMIN_DATA.dataDir, prepared: adminPrepared, envFile: ADMIN_ENV_FILE }) });
// 默认工作区兜底（11-13）：数据根就是程序目录（维护者正式服、源码直接跑）时不迁移，没人给 WORKSPACE_DIR，harness 以前落在
// <harness>/workspace——源码仓库里，新对话的产物（apk、视频、报告）全堆进仓库。没指定就同迁移那条路：用 bridge 工作空间。
// 进程环境 / .env 里写了的照旧说了算（spawn 时给的值会压过 .env，所以 .env 写了就不给）。
const adminWorkspaceDefault = (env) => {
  if (String(env.WORKSPACE_DIR ?? '').trim()) return {};
  if (String(readEnvFile(currentAdminEnvFile()).WORKSPACE_DIR ?? '').trim()) return {};
  return VAULT ? { WORKSPACE_DIR: VAULT } : {};
};
// 管理员那份自定义服务目录：成员实例只读它，用管理员标了「共享给成员」的服务（harness/server/custom-providers.ts）。
export const adminCustomProvidersDir = () => harnessItemPath('custom-providers', { env: adminDataEnv(), envFile: currentAdminEnvFile(), harnessDir: HARNESS_DIR });
// 会话记录目录（设置 › 用量读各会话的用量账本，见 ../usage.mjs）：管理员实例按它的 .env / 数据目录推，成员 = 他自己的 .bridge/dimensio/sessions
export const adminSessionsDir = () => harnessItemPath('sessions', { env: adminDataEnv(), envFile: currentAdminEnvFile(), harnessDir: HARNESS_DIR });
export const tenantSessionsDir = (user) => tenantDirs(user).SESSIONS_DIR;
export const tenantProvidersDir = (user) => tenantDirs(user).DIMENSIO_CUSTOM_PROVIDERS_DIR;
// 可经环境变量覆盖：并行 worktree 各跑一份 bridge，就得各带一个 harness，不能共抢 8799。
const HARNESS_PORT = Number(process.env.HARNESS_PORT || 8799);
const HARNESS_HOST = '127.0.0.1';
const PREFIX = '/api/harness';
const INTERNAL_TOKEN_HEADER = 'x-dimensio-internal-token';

const TENANT_MAX = Math.max(1, Number(process.env.DIMENSIO_MAX_TENANTS || config.dimensioMaxTenants || 4));
const TENANT_IDLE_MS = Math.max(60_000, Number(process.env.DIMENSIO_TENANT_IDLE_MS || 20 * 60_000));
const TENANT_PORT_BASE = Number(process.env.DIMENSIO_TENANT_PORT_BASE || HARNESS_PORT + 100);

// bridge 侧 outboundProxy 配置（config.json）映射成 harness 的旋钮：人工强直连/写死
// 要跟着走；auto 探测的结果不下传（那是快照，harness 自己会探测得更及时）。
function outboundKnob() {
  const s = outboundProxyStatus();
  if (s.mode === 'off') return 'off';
  if (s.mode === 'pinned' || s.mode === 'manual') return s.proxy || 'auto';
  return 'auto';
}

// 用户登记的电脑（设备）：harness 的 Device* 工具经 bridge 的内部接口（本机直连）操作设备。
// 设备通道关着就不给，工具随之不出现（显式写 undefined：继承来的同名变量也一并清掉）。
//   · 管理员实例：主机密钥，操作管理员名下的设备；
//   · 用户实例：按人设备令牌（runtime/agent-device-token.mjs），bridge 只认成那个用户自己——只能操作他名下的电脑，
//     同 Claude 给注册用户的 mcp__device__*。主机密钥绝不进租户实例（tenantEnv 先剔掉全部继承的 BRIDGE_*）。
function deviceEnv(userId = null) {
  const on = devicesEnabled();
  const secret = userId ? mintAgentDeviceToken(userId, 'dimensio') : ensureHostSecret();
  return {
    BRIDGE_DEVICE_API: on ? `http://127.0.0.1:${BRIDGE_PORT}` : undefined,
    BRIDGE_DEVICE_SECRET: on ? secret : undefined,
    // bridge 插件给 dimensio 的工具（src/plugins/agent-mcp.mjs）：与设备开关无关，一直给；凭据同一把（同机实例凭据，本机直连才认）
    BRIDGE_PLUGIN_API: `http://127.0.0.1:${BRIDGE_PORT}`,
    BRIDGE_PLUGIN_SECRET: secret,
  };
}

// 实例起来了（这个 bridge 进程里第一次确认、或换了子进程）：协作那边（../collab.mjs）据此把协作配置推过去。key = 实例属主（ctx.key）
let onInstanceUp = null;
export function setInstanceUpHook(fn) { onInstanceUp = typeof fn === 'function' ? fn : null; }

// ── 一个 harness 实例（管理员那个，或某个用户的）──────────────────────────────────
class HarnessInstance {
  constructor({ key, port, token, env, ready = null, box = null }) {
    this.key = key;
    this.port = port;                // 进沙箱的由 openBoxed 给，每次拉起前现占
    this.box = box;                  // { id, registries }：成员的进程在他的沙箱里起（../runtime/boxed.mjs）
    this.token = token;
    this.envFn = env;              // () => 子进程环境（每次拉起时现算：出站代理旋钮等可能变过）
    this.ready = ready;            // 拉起前要等完的准备（管理员实例：旧数据搬进数据目录，见 harness-data.mjs）
    this.child = null;             // the supervised harness process (null = not running)
    this.spawnedAt = 0;            // when `child` was started (boot grace for the watchdog)
    this.starting = null;          // in-flight ensure() promise (dedupe concurrent boots)
    this.lastUsed = Date.now();
    this.active = 0;               // 正在代理中的请求数（开着的 SSE 也算）——大于 0 就不回收
    this.upSeen = -1;              // 上一次通报「起来了」时的 spawnedAt（换了子进程就再通报一次）
  }
  headers() { return { [INTERNAL_TOKEN_HEADER]: this.token }; }
  alive() { return this.child !== null; }

  // Is the harness reachable right now? Cheap GET /api/info with a short timeout.
  // 只认带安全标记、且认这把令牌的进程——占着端口的旧版无鉴权进程不能当成健康实例。
  probe() {
    return new Promise((resolve) => {
      const r = http.request(
        { host: HARNESS_HOST, port: this.port, path: '/api/info', method: 'GET', timeout: 1500, headers: this.headers() },
        (res) => { res.resume(); resolve(res.statusCode === 200 && res.headers['x-dimensio-api-guard'] === '1'); },
      );
      r.on('error', () => resolve(false));
      r.on('timeout', () => { r.destroy(); resolve(false); });
      r.end();
    });
  }

  spawn() {
    if (!existsSync(path.join(HARNESS_DIR, 'server', 'index.ts'))) {
      console.error('[harness] server/index.ts not found at', HARNESS_DIR);
      return null;
    }
    // node runs the .ts entry natively (Node 24). Force PORT so an inherited bridge PORT can't hijack it.
    // --import 核心解析钩子：离线包装在数据目录时 harness 不在程序目录底下，它用到的 undici 等
    // 宿主依赖（不在 harness 自己的 package.json 里，仓库里靠往上找到根 node_modules）要回落到程序目录。
    const c = this.box ? spawnBoxed(this.box.id, { harnessDir: HARNESS_DIR, env: this.envFn(), registries: this.box.registries }) : spawn(process.execPath, ['--import', CORE_REGISTER_URL, 'server/index.ts'], {
      cwd: HARNESS_DIR,
      env: this.envFn(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const tag = this.key === 'admin' ? '[harness] ' : `[harness ${this.key}] `;
    c.stdout.on('data', (d) => process.stdout.write(tag + d));
    c.stderr.on('data', (d) => process.stderr.write(tag + d));
    c.on('exit', (code, sig) => {
      console.log(tag + 'child exited', code, sig || '');
      if (this.child === c) this.child = null;
      try { dropDimensioRuns(this.key); } catch {}
    });
    this.child = c;
    this.spawnedAt = Date.now();
    return c;
  }

  // Ensure the harness is up and answering. Concurrent callers share one boot.
  // S9（#24）：子进程活着却长时间不应答（主线程冻住）时整树杀掉重拉，见 harness-watchdog.mjs。
  ensure() {
    if (this.starting) return this.starting;
    this.starting = Promise.resolve(this.ready).then(async () => { if (this.box && !this.child) this.port = await openBoxed(this.box.id); }).then(() => ensureHarnessUp({
      probe: () => this.probe(),
      hasChild: () => this.child !== null,
      childAgeMs: () => Date.now() - this.spawnedAt,
      spawn: () => { this.spawn(); },
      killChild: () => killTreeAndWait(this.child),
    })).then((up) => {
      // 这个进程第一次确认它起来了、或者换了一个子进程：告诉协作那边推一次配置（../collab.mjs；钩子只排个定时器，不拖慢这里）
      try { if (up && this.upSeen !== this.spawnedAt) { this.upSeen = this.spawnedAt; onInstanceUp?.(this.key); } } catch {}
      return up;
    }).catch((e) => { console.error(`[harness ${this.key}] 起不来：`, e?.message || e); return false; }).finally(() => { this.starting = null; });
    return this.starting;
  }

  // Pipe one request through to the harness, streaming both ways (SSE-safe).
  proxy(req, res, url) {
    const { path: upstreamPath, headers } = upstreamRequest(req.headers, url, this.token, { assistant: assistantCaller(req), keyLogin: agentKeyLogin(req) });
    this.active++;
    this.lastUsed = Date.now();
    let settled = false;
    const done = () => { if (settled) return; settled = true; this.active = Math.max(0, this.active - 1); this.lastUsed = Date.now(); };
    const upstream = http.request(
      { host: HARNESS_HOST, port: this.port, path: upstreamPath, method: req.method, headers },
      (ures) => {
        const h = { ...ures.headers };
        // SSE must not be transformed/buffered by any intermediary.
        if ((h['content-type'] || '').includes('text/event-stream')) h['x-accel-buffering'] = 'no';
        res.writeHead(ures.statusCode || 502, h);
        ures.pipe(res);
      },
    );
    upstream.on('error', (e) => {
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'harness unreachable: ' + e.message })); }
      else try { res.end(); } catch {}
      done();
    });
    // Client hang-up → tear down the upstream (aborts an in-flight run).
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); done(); });
    req.pipe(upstream);
  }

  // 同 proxy，但整段收下 JSON 回复、交 transform 改过再回（只给小的列表接口用：会话列表挂工作组标记，见 registerHarnessRoutes）。
  // 不是 200、不是 JSON、带压缩、超过上限、解析失败、transform 抛错：原样回，和直通一样。
  proxyJson(req, res, url, transform, max = 8 * 1024 * 1024) {
    const { path: upstreamPath, headers } = upstreamRequest(req.headers, url, this.token, { assistant: assistantCaller(req), keyLogin: agentKeyLogin(req) });
    this.active++;
    this.lastUsed = Date.now();
    let settled = false;
    const done = () => { if (settled) return; settled = true; this.active = Math.max(0, this.active - 1); this.lastUsed = Date.now(); };
    const upstream = http.request(
      { host: HARNESS_HOST, port: this.port, path: upstreamPath, method: req.method, headers },
      (ures) => {
        const h = { ...ures.headers };
        const plain = (ures.statusCode || 0) === 200 && String(h['content-type'] || '').includes('application/json') && !h['content-encoding'];
        if (!plain) { res.writeHead(ures.statusCode || 502, h); ures.pipe(res); return; }
        const chunks = [];
        let size = 0, over = false;
        ures.on('data', (c) => { if (over) return; size += c.length; if (size > max) { over = true; return; } chunks.push(c); });
        ures.on('end', () => {
          let body = Buffer.concat(chunks);
          if (!over) {
            try { body = Buffer.from(JSON.stringify(transform(JSON.parse(body.toString('utf8')))), 'utf8'); } catch (e) { console.warn('[dimensio] 会话列表挂工作组标记出错：', e?.message || e); }
          }
          if (over) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'harness reply too large' })); return; }
          delete h['content-length']; delete h['transfer-encoding'];
          h['content-length'] = String(body.length);
          res.writeHead(200, h);
          res.end(body);
        });
        ures.on('error', () => { try { if (!res.headersSent) res.writeHead(502); res.end(); } catch {} });
      },
    );
    upstream.on('error', (e) => {
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'harness unreachable: ' + e.message })); }
      else try { res.end(); } catch {}
      done();
    });
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); done(); });
    req.pipe(upstream);
  }

  // M8：给 harness 发一个带令牌的请求，2xx 算成功。opts：headers 多带的请求头（拉取请求事件 deliverPrEvent、会话协作 familyCall 用；
  // 令牌头排在后面，调用方盖不掉）、timeout / timeoutMs 时限（默认 3 秒）。
  request(method, pathname, body, { headers: more = {}, timeout, timeoutMs } = {}) {
    return new Promise((resolve) => {
      const payload = body === undefined ? null : JSON.stringify(body ?? {});
      const r = http.request(
        {
          host: HARNESS_HOST, port: this.port, path: pathname, method, timeout: timeout || timeoutMs || 3000,
          headers: { ...more, ...this.headers(), ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) },
        },
        (res) => {
          let buf = '';
          res.on('data', (c) => { buf += c; });
          res.on('end', () => { let json = null; try { json = JSON.parse(buf); } catch {} resolve({ ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300, status: res.statusCode || 0, json }); });
        },
      );
      r.on('error', () => resolve({ ok: false, json: null }));
      r.on('timeout', () => { r.destroy(); resolve({ ok: false, json: null }); });
      r.end(payload || undefined);
    });
  }

  // 有没有在跑的轮（harness /api/busy）。问不到就当忙——宁可晚回收也别腰斩一轮。
  async busy() {
    if (!this.child) return false;
    const r = await this.request('GET', '/api/busy');
    return !r.ok || !!r.json?.running;
  }

  // M8：先让 harness 排空（在跑的轮写明「服务重启」并落盘、收掉 job / 预览），graceMs 内没退才整树强杀。
  stop({ graceMs = 15_000 } = {}) {
    const c = this.child;
    if (!c) return Promise.resolve('gone');
    return stopHarnessGracefully(c, { requestDrain: async () => (await this.request('POST', '/api/admin/retire/commit', { force: true })).ok, graceMs });
  }
}

// ── 管理员实例：与拆分前一样（扩展自带 harness 时多一个数据目录，见上方 ADMIN_DATA）────────────
// Process-local capability shared only with the supervised child. A browser can
// never supply or learn it; bridge user auth remains the public gate.
const ADMIN_TOKEN = process.env.DIMENSIO_INTERNAL_TOKEN || randomBytes(32).toString('base64url');
const admin = new HarnessInstance({
  key: 'admin',
  port: HARNESS_PORT,
  token: ADMIN_TOKEN,
  ready: ADMIN_DATA_READY,
  env: () => ({
    // 数据目录（S2）：只在 harness 是扩展自带的时候给；harness 各项自己的变量（含 .env 里写的）仍然优先。
    // 另加迁移定下的默认工作区（.env 里写了就不加）与本次没复制成、先指回原件的项，见 harness-data.mjs harnessDataEnv。
    ...adminDataEnv(),
    ...adminWorkspaceDefault(adminDataEnv()),
    // 自定义服务编辑器里出「共享给成员」开关：成员实例经 DIMENSIO_SHARED_PROVIDERS_DIR 读到标了共享的那几条（见 tenantEnv）。
    DIMENSIO_PROVIDER_SHARING: '1',
    PORT: String(HARNESS_PORT),
    // bridge 自己的端口：harness 的 Preview 工具「回收端口」时一律拒绝碰它（services.ts
    // hostPorts）——以前 Preview(start, port=8787) 会 taskkill /T 把 bridge 整棵进程树带走。
    BRIDGE_PORT: String(BRIDGE_PORT),
    DIMENSIO_HOST: HARNESS_HOST,
    DIMENSIO_INTERNAL_TOKEN: ADMIN_TOKEN,
    // PV_PUBLIC_DOMAIN lets the harness's Preview tool hand out 公网预览 URL（pv-<token>.<域名>，由 bridge 的 preview-host 路由反代）。
    ...(PV_PUBLIC_DOMAIN ? { PV_PUBLIC_DOMAIN } : {}),
    // 桌面壳原生浏览器宿主的落盘描述文件：附着形态壳的注册发生在 bridge 进程里，
    // env 到不了已在跑的 harness——harness 的 cdp.ts 每次 launch 现读这个文件。
    BRIDGE_DESKTOP_HOST_FILE: DESKTOP_HOST_FILE,
    // 扩展中心注册表（技能对 dimensio 的渐进披露注入）：同为「env 只传路径、内容现读」，
    // 装/删扩展不需要重启 harness，新会话现读生效。见 harness/server/extensions.ts。
    BRIDGE_EXTENSIONS_FILE: EXT_REGISTRY_FILE,
    // 设备通道（BRIDGE_DEVICE_API / BRIDGE_DEVICE_SECRET），见上方 deviceEnv。
    ...deviceEnv(),
    // 出站代理只传「人意」不传快照：off/写死原样转达，auto 让 harness 自己探测
    // 并每分钟自愈（见 harness/server/net-proxy.ts）。继承的 HTTP(S)_PROXY 是
    // bridge 当下的探测快照，harness 只把它当候选，不当配置。
    DIMENSIO_OUTBOUND_PROXY: outboundKnob(),
  }),
});

// ── 用户实例 ──────────────────────────────────────────────────────────────────
const tenants = new Map();          // ctx.key ('u:<name>') -> HarnessInstance

// 用户实例的数据全落在他自己的 .bridge/dimensio/ 下；工作区 = 他的私有文件夹。
function tenantDirs(user) {
  const home = userRoot(user);
  const d = path.join(home, '.bridge', 'dimensio');
  return {
    home, d,
    SESSIONS_DIR: path.join(d, 'sessions'),
    MEMORY_DIR: path.join(d, 'memory'),
    KNOWLEDGE_DIR: path.join(d, 'knowledge'),
    DIMENSIO_CONFIG_FILE: path.join(d, 'runtime-config.json'),
    DIMENSIO_QUICK_FILE: path.join(d, 'quick.json'),
    DIMENSIO_QUICK_ROOT: path.join(d, 'quick'),
    PROJECTS_FILE: path.join(d, 'projects.json'),
    PROJECTS_ROOT: home,
    WORKSPACE_DIR: home,
    DIMENSIO_GLOBAL_GUIDE: path.join(d, 'GUIDE.md'),
    // 加密 key 存储（设置页填的厂商 key 落这里）：各用各的，别读写管理员那份
    DIMENSIO_CUSTOM_PROVIDERS_DIR: path.join(d, 'custom-providers'),
  };
}

// 用户实例不该从 bridge 进程继承的东西：管理员的扩展注册表、桌面壳的浏览器宿主、设备通道（管理员的电脑——他自己的那份另发）、
// bridge 的数据根指针，以及 bridge 自己的开关。provider 的 key 照常继承（大家共用服务器上配的那份，
// 同共用 Claude 订阅一个道理）——harness 的 Bash / 预览子进程本来就只拿白名单环境。
const TENANT_ENV_DROP = [
  /^BRIDGE_/, /^DIMENSIO_/, /^HARNESS_/, /^SESSIONS_DIR$/, /^MEMORY_DIR$/, /^KNOWLEDGE_DIR$/, /^PROJECTS_(FILE|ROOT)$/, /^WORKSPACE_DIR$/,
  /^SANDBOX_ACCESS$/, /^PV_PUBLIC_DOMAIN$/, /^CLAUDE_CODE_OAUTH_TOKEN$/, /^TUNNEL_TOKEN$/,
];

function skillRegistries(user) {
  try { return memberDimensioRegistries(user).join(path.delimiter); }
  catch (e) { console.error('[dimensio] 成员技能清单路径取不到：', e?.message || e); return ''; }
}

function tenantEnv(user, port, token, { shell }) {
  const base = {};
  for (const [k, v] of Object.entries(process.env)) if (!TENANT_ENV_DROP.some((re) => re.test(k))) base[k] = v;
  // 共用管理员那份厂商 key 文件（HARNESS_ENV_FILE > 数据目录 > harness 目录里的 .env，见 harnessEnvFile）。
  const envFile = currentAdminEnvFile();
  // 管理员共享给成员的自定义服务（只读）：成员实例在服务端现取共享的那几条，Key 不出服务端、地址不下发。
  const sharedProviders = adminCustomProvidersDir();
  // 不许碰的位置（命令里出现就拒）：bridge 的数据根 / 程序目录 / 用户根（自己的目录除外）/ 账号数据目录 / 管理员工作区 /
  // 管理员的自定义服务目录（账号数据目录与自定义服务目录通常已在前面几个里面；部署者另指了位置时靠单列的这两项）。
  const deny = [ROOT, PROGRAM_ROOT, NATIVE_ROOT, SYSTEM_DIR, VAULT, sharedProviders].filter(Boolean).join(path.delimiter);
  return {
    ...base,
    ...tenantVars(user, port, token, { shell }),
    DIMENSIO_OUTBOUND_PROXY: outboundKnob(),
    HARNESS_ENV_FILE: envFile,
    DIMENSIO_SHARED_PROVIDERS_DIR: sharedProviders,
    DIMENSIO_DENY_PATHS: deny,
    // 设备通道：他自己的电脑（按人令牌，见 deviceEnv）。
    ...deviceEnv(user),
    // 不传 BRIDGE_DATA_ROOT / BRIDGE_ROOT / 扩展注册表（技能另走两份清单）/ 桌面壳宿主：租户模式下 harness 也一概不认 bridge 的集成件
    // （paths.ts bridgeRootCandidates 返回空）。
  };
}

// 成员实例都有的：他自己的数据位置与租户模式。在服务器上直接跑（tenantEnv）和进沙箱（boxedVars）都从它拼起
function tenantVars(user, port, token, { shell }) {
  const dirs = tenantDirs(user);
  return {
    PORT: String(port),
    BRIDGE_PORT: String(BRIDGE_PORT),
    DIMENSIO_HOST: HARNESS_HOST,
    DIMENSIO_INTERNAL_TOKEN: token,
    // 数据目录也指到他自己那份：下面逐项都给了，这里兜住 harness 以后新加的默认位置（不落进管理员的数据目录）
    DIMENSIO_DATA_DIR: dirs.d,
    SESSIONS_DIR: dirs.SESSIONS_DIR,
    MEMORY_DIR: dirs.MEMORY_DIR,
    KNOWLEDGE_DIR: dirs.KNOWLEDGE_DIR,
    DIMENSIO_CONFIG_FILE: dirs.DIMENSIO_CONFIG_FILE,
    DIMENSIO_QUICK_FILE: dirs.DIMENSIO_QUICK_FILE,
    DIMENSIO_QUICK_ROOT: dirs.DIMENSIO_QUICK_ROOT,
    PROJECTS_FILE: dirs.PROJECTS_FILE,
    PROJECTS_ROOT: dirs.PROJECTS_ROOT,
    WORKSPACE_DIR: dirs.WORKSPACE_DIR,
    DIMENSIO_GLOBAL_GUIDE: dirs.DIMENSIO_GLOBAL_GUIDE,
    DIMENSIO_CUSTOM_PROVIDERS_DIR: dirs.DIMENSIO_CUSTOM_PROVIDERS_DIR,
    // 租户模式（harness 侧的锁定见 harness/server/tenant.ts）：
    DIMENSIO_TENANT: '1',
    SANDBOX_ACCESS: 'workspace',
    DIMENSIO_READONLY_PATHS: '',
    DIMENSIO_TENANT_SHELL: shell ? '1' : '0',
    // 服主停用了成员自己的 API Key：他填过的留着不用（harness/server/tenant.ts）；在跑的实例由下面的 onOwnKeysChange 当场告诉它
    DIMENSIO_OWN_KEYS: ownKeysOpen(ownerKey('user', user)) ? '1' : '0',
    // 子进程的隔离 HOME 与 $WORKSPACE_TMP 各用各的（默认是整机共用的临时目录，彼此看得见）。
    DIMENSIO_CHILD_HOME: path.join(dirs.d, 'child-home'),
    DIMENSIO_SCRATCH_DIR: path.join(dirs.d, 'tmp'),
    // 技能：他自己添加的 + 管理员加装给全服的（两份只含技能的清单，不含连接器与凭据；见 member-skills.mjs）。
    // harness 现读，装 / 删技能不用重启实例（新会话生效）。
    DIMENSIO_SKILL_REGISTRIES: skillRegistries(user),
  };
}

// 找一个空端口（从 base 往上，跳过别的实例正占着的）。
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, HARNESS_HOST);
  });
}
async function allocPort() {
  const used = new Set([HARNESS_PORT, ...[...tenants.values()].map((t) => t.port)]);
  for (let p = TENANT_PORT_BASE; p < TENANT_PORT_BASE + 400; p++) {
    if (used.has(p) || p === BRIDGE_PORT) continue;
    if (await portFree(p)) return p;
  }
  return null;
}

// 满了：挤掉最久没用、此刻没有请求在走、也没有在跑的轮的那个。挤不动返回 false。
async function makeRoom() {
  const idle = [...tenants.values()].filter((t) => t.active === 0).sort((a, b) => a.lastUsed - b.lastUsed);
  for (const t of idle) {
    if (await t.busy()) continue;
    tenants.delete(t.key);
    await t.stop();
    console.log(`[harness] 用户实例 ${t.key} 让位（上限 ${TENANT_MAX}）`);
    return true;
  }
  return false;
}

let tenantLock = Promise.resolve();   // 建实例串行化：两个请求同时进来别给同一个人拉两份
function tenantFor(ctx) {
  const run = tenantLock.then(async () => {
    let t = tenants.get(ctx.key);
    if (t) return t;
    if (tenants.size >= TENANT_MAX && !(await makeRoom())) return null;
    const box = boxed(ctx);
    const port = box ? 0 : await allocPort();
    if (!port && !box) return null;
    const dirs = tenantDirs(ctx.user);
    for (const k of ['SESSIONS_DIR', 'MEMORY_DIR', 'KNOWLEDGE_DIR', 'DIMENSIO_QUICK_ROOT']) { try { mkdirSync(dirs[k], { recursive: true }); } catch {} }
    const token = randomBytes(32).toString('base64url');
    const shell = !!ctx.shell;
    t = new HarnessInstance({ key: ctx.key, port, token, ...(box ? { box: { id: box, registries: skillRegistries(ctx.user).split(path.delimiter).filter(Boolean) } } : {}),
      env: () => (box ? { ...tenantVars(ctx.user, t.port, token, { shell }), ...boxedVars(box) } : tenantEnv(ctx.user, port, token, { shell })) });
    t.shell = shell;
    tenants.set(ctx.key, t);
    return t;
  });
  tenantLock = run.catch(() => {});
  return run;
}

// 闲置回收：没有请求在走、闲了够久、也没有在跑的轮 → 排空退出。
const reaper = setInterval(async () => {
  for (const t of [...tenants.values()]) {
    if (t.active > 0 || Date.now() - t.lastUsed < TENANT_IDLE_MS) continue;
    if (await t.busy()) continue;
    if (tenants.get(t.key) !== t) continue;
    tenants.delete(t.key);
    await t.stop();
    console.log(`[harness] 用户实例 ${t.key} 闲置回收`);
  }
}, 60_000);
reaper.unref?.();

// 账号结束（删号 / 停用）或降为普通（收回命令行）：他的租户进程当场结束，不等闲置回收
// （runtime/account-lifecycle.mjs 的 accountEvents；降档时旧实例还带着命令行，下次请求再换就晚了）。
function endTenant(key, why) {
  const run = tenantLock.then(async () => {
    const t = tenants.get(key);
    if (!t) return false;
    tenants.delete(key);
    try { await t.stop(); } catch {}
    console.log(`[harness] 用户实例 ${key} 已结束（${why}）`);
    return true;
  });
  tenantLock = run.catch(() => {});
  return run;
}
// 删号：他存在 dimensio 里的 Key 先删掉再动目录——归档的那份不带凭据
function dropTenantSecrets(id) {
  if (!id) return;
  const dir = tenantDirs(id).DIMENSIO_CUSTOM_PROVIDERS_DIR;
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.startsWith('connector-secrets')); } catch { return; }
  for (const n of names) { try { rmSync(path.join(dir, n), { force: true }); } catch (e) { console.error('[dimensio] 删除成员保存的 Key 失败：', e?.code || e?.message || e); } }
}
accountEvents.on('ended', (e) => { if (e?.reason === 'deleted') dropTenantSecrets(e.id); });
accountEvents.on('ended', (e) => { if (e && e.key) endTenant(e.key, e.reason === 'disabled' ? '账号已停用' : '账号已删除').catch(() => {}); });
accountEvents.on('downgraded', (e) => { if (e && e.key) endTenant(e.key, '降为普通档').catch(() => {}); });
accountEvents.on('narrowed', (e) => { if (e?.agents?.includes('dimensio')) endTenant(e.key, '管理员已停用此分页').catch(() => {}); });

// 服主开关了「成员使用自己的 API Key」：告诉在跑的成员实例，当场生效，不打断别的轮。告诉不到的（没应答）换掉，新起的按新的来
onOwnKeysChange((open) => {
  for (const t of [...tenants.values()]) {
    if (!t.alive()) continue;
    t.request('POST', '/api/family/own-keys', { open }, { headers: { [FAMILY_CALL_HEADER]: '1' }, timeoutMs: 5_000 })
      .then((r) => (r.ok ? null : endTenant(t.key, '没能更新 API Key 的开关'))).catch(() => {});
  }
});

// 管理员代发的那一轮里，agent 也会调到成员的 dimensio（开子会话、调接口）。给不给用由核心算好（identity.mjs agentsFor），这里只把原因说清楚
const noAccess = (ctx, text) => (ranByAdmin(ctx) ? '该成员的 dimensio 未启用、未授权，或成员已填写自己的 API Key、登录自己的账号：此时仅限成员本人使用，管理员代为发送的消息不能使用' : text);

// 每个账号最近一次用 dimensio 时的身份（协作配置的推送要按身份算「能派给哪几家、哪些协作空间」，推送由总线 / 实例起来触发、手上没有 ctx）
const lastCtx = new Map();   // ctx.key → ctx
/** 这个账号最近一次用 dimensio 时的 ctx（没见过 null）。 */
export function lastCtxFor(key) { return lastCtx.get(key) || null; }

// 档位变了（完全信任 ↔ 普通 = 有没有命令行）：旧实例按旧档位起的，下次请求前换一份。
async function instanceFor(ctx) {
  try { if (ctx && ctx.key && (ctx.kind === 'admin' || ctx.kind === 'user') && !ctx.snap) lastCtx.set(ctx.key, ctx); } catch {}
  if (ctx.kind !== 'user') return admin;
  const t = await tenantFor(ctx);
  if (t && t.shell !== !!ctx.shell && t.active === 0) {
    tenants.delete(ctx.key);
    await t.stop();
    return tenantFor(ctx);
  }
  return t;
}

// ── 拉取请求自动修复的事件（2026-11-02）─────────────────────────────────────────
// src/runtime/pr-monitor.mjs 的后台扫描发现 CI 失败 / 合并冲突 / 新评审意见，经 src/routes/agent-pr.mjs 登记的 deliver 调到这里：
// 把 <ci-monitor-event> 推给这个人的 harness 实例（没在跑就拉起来），由它在那个会话里以 harness 片段开一轮（harness/server/pr.ts）。
// 请求另带发给这个实例的同机凭据（BRIDGE_PLUGIN_SECRET，见 deviceEnv）：浏览器经 /api/harness 反代也打得到同一个路径，
// 但拿不到这把凭据——伪造不出「bridge 发来的事件」。回 { ok } / { ok:false, busy } / { ok:false, gone } / { ok:false, reason }。
export async function deliverPrEvent(ctx, sessionId, text) {
  if (!agentEnabled('dimensio')) return { ok: false, reason: 'dimensio 未启用' };
  if (ctx.kind === 'user' && !ctx.allowDimensio) return { ok: false, reason: '这个账号没有 dimensio 的使用权限' };
  const inst = await instanceFor(ctx);
  if (!inst || (inst === admin && !adminDataSettled)) return { ok: false, busy: true, reason: 'dimensio 实例暂时起不来' };   // 满了 / 在搬数据：当忙，下次扫描再来
  if (!(await inst.ensure())) return { ok: false, reason: 'dimensio 服务启动失败' };
  inst.lastUsed = Date.now();
  const secret = deviceEnv(ctx.kind === 'user' ? ctx.user : null).BRIDGE_PLUGIN_SECRET;
  const r = await inst.request('POST', '/api/pr/event', { sessionId, text }, { headers: { 'x-bridge-event-secret': secret }, timeout: 15_000 });
  if (r.ok) return { ok: true };
  const code = r.json && r.json.code;
  if (r.status === 409 || r.status === 503) return { ok: false, busy: true, reason: (r.json && r.json.error) || '会话正在忙' };
  if (r.status === 404 && code === 'session_not_found') return { ok: false, gone: true, reason: '会话已不存在' };
  return { ok: false, reason: (r.json && r.json.error) || (r.status ? `harness 回 ${r.status}` : '连不上 harness') };
}

// bridge 进程内其他直连 harness 的调用方用：harness 的 API 一律只认令牌（S1），不再放行「回环 + 无 Origin」。
export function harnessInternalHeaders() { return admin.headers(); }
// 所有在跑的实例（预览子域路由要挨个问它们的服务注册表）。
export function harnessEndpoints() {
  return [admin, ...tenants.values()].filter((t) => t.alive()).map((t) => ({ host: HARNESS_HOST, port: t.port, headers: t.headers() }));
}
// 管理员实例实际加载的 .env（S2 起扩展自带 harness 时默认在 <数据根>/dimensio/.env）：核心判「dimensio 配没配 key」要看同一份。
export function adminEnvFile() { return currentAdminEnvFile(); }
// 管理员实例的数据目录（null = 沿用 harness 自己的目录：程序目录内置的 harness，含维护者正式服）。
export function adminDataDir() { return ADMIN_DATA.dataDir; }

// M15（kimi K32）：远端的凭证不往 harness 带——bridge 的 Authorization / Cookie 与地址栏里的 ?token=（GET 资源用）只在 bridge
// 这一层鉴权时用，harness 只认进程内能力令牌、根本不读它们。以前原样转过去：harness 或它起的工具哪天把请求头 / URL 记进
// 日志、诊断包，管理员令牌就跟着落了盘。
// 凭证剥掉以后 harness 分不出来的是用户本人还是助手（进程内请求、agent 密钥），「只能用户本人答」的卡就会被助手代答，
// 所以由这一层认完告诉它。来的请求自己带的同名头一律不算数。
const ASSISTANT_HEADER = 'x-bridge-assistant';
const ASSISTANT_LOGIN_HEADER = 'x-bridge-assistant-login';   // 是拿 agent 密钥登录的界面：照样拦，只是拒绝文案不同
const STRIP_HEADERS = ['authorization', 'cookie', 'proxy-authorization', 'x-dimensio-family-call', ASSISTANT_HEADER, ASSISTANT_LOGIN_HEADER];
export function upstreamRequest(reqHeaders, url, token = ADMIN_TOKEN, { assistant = false, keyLogin = false } = {}) {
  let search = url.search || '';
  if (url.searchParams?.has('token')) {
    const params = new URLSearchParams(url.search);
    params.delete('token');
    const qs = params.toString();
    search = qs ? `?${qs}` : '';
  }
  const headers = { ...reqHeaders };
  delete headers.host;
  delete headers.connection;
  for (const h of STRIP_HEADERS) delete headers[h];
  delete headers[INTERNAL_TOKEN_HEADER];
  headers[INTERNAL_TOKEN_HEADER] = token;
  if (assistant) headers[ASSISTANT_HEADER] = '1';
  if (assistant && keyLogin) headers[ASSISTANT_LOGIN_HEADER] = '1';
  return { path: url.pathname.slice(PREFIX.length) + search, headers };
}

// 会话协作（bridge 里的 Claude ⇄ dimensio，核心 runtime/session-family.mjs 经 getModule('dimensio').familyCall 调）：
// 带令牌直连这个身份的 harness 实例的 /api/family/<op>（harness/server/family-routes.ts）。成员身份只会落到他自己的实例
//（instanceFor 按 ctx.key 选），实例没起就拉起来——消息要送到。x-dimensio-family-call 只有这里发得出：反代转发浏览器请求时
// 剥掉它（STRIP_HEADERS），所以浏览器里的页面冒充不了「Claude 会话发来的消息」。
const FAMILY_CALL_HEADER = 'x-dimensio-family-call';
// routine / routine-status：定时任务用 dimensio 跑（核心 runtime/routines-runner.mjs；harness 那边是 routine-runs.ts）——同一把令牌、同一个头
// stop / config：协作第 3 期 S5c（停 bridge 那边父会话开的 dimensio 子会话；推协作配置，见 ../collab.mjs）
// configure：老 harness 上改模型 / 推理强度（../collab-manage.mjs 的退路）；manage：管会话——看设置、改设置、改名 / 归档 / 删除 /
// 压缩 / 回退 / 替它答卡、读最近几条消息（../collab-manage.mjs）；gone：bridge 这边的一个会话删了（../collab.mjs peerGone）
const FAMILY_OPS = new Set(['spawn', 'deliver', 'state', 'info', 'routine', 'routine-status', 'stop', 'config', 'configure', 'manage', 'gone']);
export async function familyCall(ctx, op, body, timeoutMs = 30_000) {
  if (!FAMILY_OPS.has(op)) throw new Error('unknown family op: ' + op);
  if (!agentEnabled('dimensio') || !ctx || !ctx.allowDimensio) throw new Error(noAccess(ctx, 'dimensio 没开，或这个账号没有 dimensio'));
  const inst = await instanceFor(ctx);
  if (!inst) throw new Error(`dimensio 当前使用人数已达上限（${TENANT_MAX}），请稍后重试`);
  if (inst === admin && !adminDataSettled) throw new Error('dimensio 正在将旧数据复制到新的数据目录，请稍后重试');
  if (!(await inst.ensure())) throw new Error('dimensio 没起来');
  inst.lastUsed = Date.now();
  const r = await inst.request('POST', '/api/family/' + op, body ?? {}, { timeoutMs, headers: { [FAMILY_CALL_HEADER]: '1' } });
  // 抛出去的错带结构化的 status（HTTP 状态码；连不上 / 超时为 0），调用方按它判（如 collab.mjs 认 404 = 老版本没有这个接口）
  if (!r.json || typeof r.json !== 'object') throw Object.assign(new Error(`dimensio 没答（${r.status ? 'HTTP ' + r.status : '连不上'}）`), { status: r.status || 0 });
  // { ok, ... }：拒收 / 关系不对是 4xx + { ok:false, error }。HTTP 状态码挂在不可枚举的 httpStatus 上（展开、序列化都不带，回复形状不变）
  try { Object.defineProperty(r.json, 'httpStatus', { value: r.status || 0, enumerable: false }); } catch {}
  return r.json;
}

// —— 子 agent 调用策略（设置 › dimensio › 子 agent 调用策略，核心 routes/dispatch.mjs 经 getModule('dimensio') 调）——
// 策略存在核心（runtime/dispatch-policy.mjs 的 dimensio 作用域），但候选与成本只有实例知道（哪些厂商有 Key、本机引擎起没起）：
// 设置页要的四档落点由这个身份的实例按传过来的策略现算（harness/server/dispatch-routes.ts）。实例没起就拉起来（同进 dimensio 设置分区）。
async function readyInstance(ctx) {
  if (!agentEnabled('dimensio')) throw new Error('dimensio 没开');
  // 只给管理员与有 dimensio 的成员：插件沙箱等别的身份在 instanceFor 里会落到管理员实例上，不能借它看到管理员能用的型号
  if (!ctx || ctx.snap || (ctx.kind !== 'admin' && ctx.kind !== 'user')) throw new Error('这个身份用不了 dimensio');
  if (ctx.kind === 'user' && !ctx.allowDimensio) throw new Error('这个账号没有 dimensio 的使用权限');
  const inst = await instanceFor(ctx);
  if (!inst) throw new Error(`dimensio 当前使用人数已达上限（${TENANT_MAX}），请稍后重试`);
  if (inst === admin && !adminDataSettled) throw new Error('dimensio 正在将旧数据复制到新的数据目录，请稍后重试');
  if (!(await inst.ensure())) throw new Error('dimensio 没起来');
  inst.lastUsed = Date.now();
  return inst;
}
/** 按给的策略（可携写法，runtime/dispatch-dimensio.mjs）算四档落点 → { tiers, candidates, unrated }。失败抛（人话）。 */
export async function dispatchPreview(ctx, body) {
  const inst = await readyInstance(ctx);
  const r = await inst.request('POST', '/api/dispatch/preview', body ?? {}, { timeoutMs: 10_000 });
  if (!r.ok || !r.json || !r.json.preview) throw new Error((r.json && r.json.error) || (r.status === 404 ? 'dimensio 版本太旧，算不了落点' : `dimensio 没答（${r.status ? 'HTTP ' + r.status : '连不上'}）`));
  return r.json.preview;
}
/** 实例里旧的调度偏好 → { ladder, note }（迁进核心的 dimensio 那份用）。 */
export async function dispatchLegacy(ctx) {
  const inst = await readyInstance(ctx);
  const r = await inst.request('GET', '/api/dispatch/legacy', undefined, { timeoutMs: 5_000 });
  if (!r.ok || !r.json) throw new Error('dimensio 没答');
  return r.json;
}
/** 策略变了：叫这个身份在跑的实例丢掉缓存，下一个会话按新的（没在跑的不拉起，它起来时自己会取）。 */
export function dispatchChanged(ctx) {
  const inst = !ctx ? null : ctx.kind === 'user' ? tenants.get(ctx.key) : ctx.kind === 'admin' ? admin : null;
  if (!inst || !inst.alive()) return;
  inst.request('POST', '/api/dispatch/refresh', {}, { timeoutMs: 3_000 }).catch(() => {});
}

// 2026-10-22：两个嵌入页（deepseek / zhipu）已删除，连同它们的免鉴权放行（STATIC_UI_RE）——
// /api/harness/* 不再有任何免登录的路径。

export function registerHarnessRoutes(router, { identify }) {
  router.use(async (req, res, url) => {
    if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + '/')) return; // not ours
    if (HARNESS_VERSION_PATH_RE.test(url.pathname)) return;        // 「运行组件」一节的接口，核心自己接（见 harness-version/common.mjs）
    // dimensio 这个 agent 关着（设置「Agent」页）：一律 403，不拉起 harness 进程。
    if (!agentEnabled('dimensio')) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'dimensio 未启用' }));
      return false;
    }
    // 登录 + allowDimensio（全局开关 ∩ 按人授权 ∩ dimensio 支持多用户）。requireCtx 失败已写 401。
    const ctx = requireCtx(identify, req, res);
    if (!ctx) return false;
    if (!ctx.allowDimensio) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: noAccess(ctx, 'dimensio 未启用，或你的账号无使用权限') }));
      return false;
    }
    const inst = await instanceFor(ctx);
    if (!inst) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `dimensio 当前使用人数已达上限（${TENANT_MAX}），请稍后重试` }));
      return false;
    }
    // S2：旧数据还在往数据目录里复制（只有换到新数据目录后的第一次，会话多时要一阵子）。直接说明，别让请求无声挂着。
    if (inst === admin && !adminDataSettled) {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '5' });
      res.end(JSON.stringify({ error: 'dimensio 正在将旧数据复制到新的数据目录，请稍后重试' }));
      return false;
    }
    const up = await inst.ensure();
    if (!up) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'dimensio 服务启动失败' })); return false; }
    // 会话列表（12-15）：协作空间里在工作组里的会话挂上 collab（核心 collab/list-tags.mjs），bridge 里的 dimensio 页拿到列表
    // 就能排出工作组块，不先显示成父子会话树。只认活跃列表（不带 archived）的 GET；别的请求照旧直通
    if (req.method === 'GET' && url.pathname === PREFIX + '/api/sessions' && !url.searchParams.get('archived')) {
      inst.proxyJson(req, res, url, (list) => (Array.isArray(list) ? tagSessions(ctx, 'dimensio', list) : list));
      return false;
    }
    inst.proxy(req, res, url);
    return false; // handled — stop dispatch
  });
}

// Don't leave orphaned harnesses behind when the bridge goes down. Installing a
// SIGINT/SIGTERM listener disables Node's default signal exit, so the handler must
// explicitly finish the shutdown.
// M8：先让每个实例排空（在跑的轮写明「服务重启」并落盘、收掉 job / 预览），15 秒内没退才整树强杀。
let shuttingDown = false;
function shutdownForSignal() {
  if (shuttingDown) return;
  shuttingDown = true;
  const all = [admin, ...tenants.values()].filter((t) => t.alive());
  if (!all.length) { setImmediate(() => process.exit(0)); return; }
  const hard = setTimeout(() => process.exit(0), 20_000);
  hard.unref();
  void Promise.allSettled(all.map((t) => t.stop())).finally(() => process.exit(0));
}
// 所有 dimensio 实例眼下在跑几轮（「空闲时重启」/ 桌面客户端等空闲装更新要数上它们——以前只数 bridge 进程里的轮，
// dimensio 的轮跑在 harness 子进程里，没算进去，空闲重启照样把它腰斩）。问不到的实例按 1 轮算：宁可多等也别打断。
export async function busyRuns() {
  const all = [admin, ...tenants.values()].filter((t) => t.alive());
  const counts = await Promise.all(all.map(async (t) => {
    const r = await t.request('GET', '/api/busy');
    if (!r.ok) return 1;
    const runs = Array.isArray(r.json?.runs) ? r.json.runs.length : 0;
    return runs || (r.json?.running ? 1 : 0);
  }));
  return counts.reduce((a, b) => a + b, 0);
}

// 轮说完之后还挂着的：后台子 agent、后台命令、终端算在干活；约好的定时唤醒算有计划。问不到按说不清处理。
// 主实例是有人打开才拉起的。盘上还有约好的唤醒、它却没在跑（容器重启过、没人进过 dimensio）时先拉起来：到点触发的定时器在它那边。
const sleepingWakeups = () => {
  try { return agentEnabled('dimensio') && !admin.alive() && !!process.env.SESSIONS_DIR && readdirSync(path.join(process.env.SESSIONS_DIR, 'wakeups')).some((f) => f.endsWith('.json')); }
  catch { return false; }
};
export async function pendingWork() {
  if (sleepingWakeups() && !(await admin.ensure())) return null;
  const all = [admin, ...tenants.values()].filter((t) => t.alive());
  const got = await Promise.all(all.map((t) => t.request('GET', '/api/standing-work')));
  if (got.some((r) => !r.ok || !r.json)) return null;
  return {
    busy: got.some(({ json }) => json.agents || json.jobs > 0 || json.terminals > 0),
    planned: got.some(({ json }) => json.wakeups > 0),
  };
}

// 协作在跑表（runtime/collab-live.mjs）对账用：各实例的属主键（= ctx.key）、是否在跑、此刻在跑哪些会话（问不到回 null）。
export function collabInstances() {
  return [admin, ...tenants.values()].map((t) => ({
    key: t.key,
    alive: t.alive(),
    busyRuns: async () => {
      const r = await t.request('GET', '/api/busy');
      return r.ok && Array.isArray(r.json?.runs) ? r.json.runs.map((x) => String(x?.sessionId || '')).filter(Boolean) : null;
    },
  }));
}

// 协作驱动问项目表用：这个身份的实例（不拉起；没在跑回 null）。
export function collabInstanceFor(ctx) {
  const inst = !ctx ? null : ctx.kind === 'user' ? tenants.get(ctx.key) : ctx.kind === 'admin' ? admin : null;
  return inst && inst.alive() ? inst : null;
}

// 控制台「重启服务」（runtime/service-control.mjs）用：同一套排空，但不替调用方退出进程。
export function drainHarnesses() {
  shuttingDown = true;
  const all = [admin, ...tenants.values()].filter((t) => t.alive());
  return Promise.allSettled(all.map((t) => t.stop()));
}
process.once('SIGINT', shutdownForSignal);
process.once('SIGTERM', shutdownForSignal);
process.once('exit', () => { for (const t of [admin, ...tenants.values()]) if (t.child) try { t.child.kill(); } catch {} });
