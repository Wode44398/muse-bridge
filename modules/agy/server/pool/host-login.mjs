// 本机 agy 登录换人检测：桌面版 Antigravity 换号后，号池「默认账号」跟着换、常驻进程空闲时换上新号。
//
// 桌面版与 agy CLI 共用一份登录：Windows 是系统凭据管理器里的 gemini:antigravity（普通凭据，内容是
// {token:{…}, auth_method, id_token_email, writer_id}），文件凭据模式（Linux、借号）是数据目录里的
// antigravity-oauth-token，格式相同。常驻 `agy acp` 只在启动时读一次，之后一直拿内存里那份令牌——
// 12-05 实遇：桌面 09:26 换到另一个号，bridge 08:19 起的进程照旧用旧号对话、设置页照旧显示旧邮箱与旧档位。
//
// 做法：读凭据里的 id_token_email（只读邮箱与写入时间，令牌不出 PowerShell），和默认账号记着的邮箱比；
// 换人了 → 默认账号的旧邮箱 / 订阅档 / project / 额度作废、宿主令牌作废，进程早于这次登录写入就通知重启
//（acp/index.mjs 接，等空闲，不打断在跑的轮）。借号模式（凭据是 bridge 自己放的槽位号）不管。

import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { refreshAgentStatus } from '@bridge/core/runtime/agent-status.mjs';
import { agyCredentialsPresent, agyDataDir, agyOnboarded } from '../acp/binary.mjs';
import { getAccountInternal, localAccountId, noteAccountMeta, resetAccountIdentity } from './accounts.mjs';
import { clearHostAuth, invalidateAccessToken, setHostAuthStaleCheck } from './oauth.mjs';
import { deleteAccountQuota } from './quota.mjs';
import { TOKEN_FILE } from './borrow-login.mjs';

const CRED_TARGET = 'gemini:antigravity';
const CHECK_GAP_MS = 45_000;
const FILETIME_EPOCH_DIFF = 116444736000000000n;

// C# 里读凭据、只吐邮箱与写入时间；令牌留在 PowerShell 进程里。1168 = 没有这条凭据（没登录 / 走文件凭据）。
const PEEK_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text; using System.Text.RegularExpressions;
public static class BridgeAgyCredPeek {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct CREDENTIAL { public int Flags; public int Type; public string TargetName; public string Comment; public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
  public static string Peek(string t) {
    IntPtr p;
    if (!CredRead(t, 1, 0, out p)) return "{\\"err\\":" + Marshal.GetLastWin32Error() + "}";
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      var b = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, b, 0, b.Length);
      var m = Regex.Match(Encoding.UTF8.GetString(b), "\\"id_token_email\\"\\\\s*:\\\\s*\\"([^\\"]*)\\"");
      var email = m.Success ? m.Groups[1].Value : "";
      return "{\\"lw\\":\\"" + c.LastWritten + "\\",\\"email\\":\\"" + email.Replace("\\\\", "").Replace("\\"", "") + "\\"}";
    } finally { CredFree(p); }
  }
}
'@
[Console]::Out.Write([BridgeAgyCredPeek]::Peek('${CRED_TARGET}'))
`;

function peekWindowsCredential() {
  return new Promise((resolve) => {
    const encoded = Buffer.from(PEEK_PS, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      encoding: 'utf8', timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024,
    }, (err, stdout) => {
      if (err) { resolve(null); return; }
      try {
        const j = JSON.parse(String(stdout || '').trim());
        if (j.err) { resolve(j.err === 1168 ? { missing: true } : null); return; }
        const lw = BigInt(String(j.lw || '0'));
        const writtenAt = lw > FILETIME_EPOCH_DIFF ? Number((lw - FILETIME_EPOCH_DIFF) / 10000n) : 0;
        resolve({ email: String(j.email || '').trim(), writtenAt, store: 'keyring' });
      } catch { resolve(null); }
    });
  });
}

function peekTokenFile(dataDir) {
  const file = path.join(dataDir, TOKEN_FILE);
  try {
    const st = statSync(file);
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return { email: String(j?.id_token_email || '').trim(), writtenAt: st.mtimeMs, store: 'file' };
  } catch {
    return null;
  }
}

let peekOverride = null;
// 指定了隔离的 agy 目录（测试实例、隔离部署）：那不是这台电脑桌面版的登录，只认目录里的文件凭据
const isolated = () => !!(String(process.env.AGY_HOME_DIR || '').trim() || String(process.env.AGY_APP_DATA_DIR || '').trim());

/** 此刻本机 agy 登录的是谁：{ email, writtenAt, store } | { missing:true } | null（读不到） */
export async function peekHostLogin(dataDir = agyDataDir()) {
  if (peekOverride) return peekOverride(dataDir);
  if (process.platform === 'win32' && !isolated()) {
    const k = await peekWindowsCredential();
    if (k && !k.missing) return k;
    return peekTokenFile(dataDir) || k;
  }
  return peekTokenFile(dataDir) || { missing: true };
}

// ── 换人判定 ─────────────────────────────────────────────────────────────────
const listeners = new Set();
let clientInfo = () => null;   // acp/index.mjs 注入：主进程的 { startedAt, borrowed }
let lastCheckAt = 0;
let lastEmail = '';
let seen = null;               // 最近一次看到的：true 登录着、false 没登录、null 还没看过或看不出来
let inflight = null, inflightLook = false;
let handledStamp = '';
let switchedAt = 0;            // 最近一次换人对应的登录写入时间：主进程早于它起的，手里还是上一任

export function onHostLoginChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setHostLoginClientInfo(fn) {
  clientInfo = typeof fn === 'function' ? fn : () => null;
}

/** 本机刚换了号、主进程还没重启（还拿着上一任的令牌）：这时从进程里读的额度、档位都是上一任的，别记到默认账号上 */
export function hostLoginStale() {
  if (!switchedAt) return false;
  const info = clientInfo() || {};
  if (info.borrowed) return false;
  if (info.startedAt && info.startedAt >= switchedAt) { switchedAt = 0; return false; }
  return true;
}

setHostAuthStaleCheck(() => hostLoginStale());

/** 最近一次读到的本机登录邮箱（设置页显示用，比从进程日志里翻的新） */
export function hostLoginEmail() {
  return lastEmail;
}

/**
 * 本机 agy 登录着没有（进程还没报上来时用）。凭据文件在就是；不在的看系统钥匙串最近一次的结果。
 * 刚启动、钥匙串还没看过的那一小会儿，按走没走完过引导估一下：直接答「没登录」，登录着的人每次重启都会先看到一次「未登录」。
 */
export function hostSignedIn() {
  if (agyCredentialsPresent()) return true;
  return seen ?? (isolated() ? false : agyOnboarded());
}

/**
 * 查一次本机登录换没换人。45 秒内重复调用直接返回上次结果；同时只跑一个。
 * 回 { email, changed, restart } | null。
 * look：只看登没登录，不判换没换人。启动时主进程还没起来，借没借号、几点起的都问不出来：
 * 这时判，会把借来的号的邮箱记到本机账号上，或让刚起来的进程白重启一次。
 */
export function checkHostLogin({ force = false, look = false } = {}) {
  if (inflight) return inflightLook && !look ? inflight.then(() => checkHostLogin({ force })) : inflight;
  if (!force && Date.now() - lastCheckAt < CHECK_GAP_MS) return Promise.resolve(lastEmail ? { email: lastEmail, changed: false, restart: false } : null);
  if (!look) lastCheckAt = Date.now();
  inflightLook = look;
  inflight = (async () => {
    const info = clientInfo() || {};
    if (info.borrowed || info.fake) return null;          // 进程用的是借来的槽位号（或测试的假 agent），本机登录与它无关
    const peek = await peekHostLogin();
    // 只有 Windows 的凭据管理器读得到：macOS、带钥匙串的 Linux 上「文件里没有」不等于没登录
    const was = seen;
    if (peek) seen = !peek.missing || (process.platform === 'win32' || isolated() ? false : null);
    if (seen !== was) refreshAgentStatus();               // 在终端里登录、退出的，各端的分页名单跟着换
    if (look || !peek || peek.missing || !peek.email) return null;
    lastEmail = peek.email;
    const lid = localAccountId();
    const acct = lid ? getAccountInternal(lid) : null;
    if (!acct) return { email: peek.email, changed: false, restart: false };
    const known = String(acct.email || '').trim();
    if (!known) {
      noteAccountMeta(lid, { email: peek.email });
      return { email: peek.email, changed: false, restart: false };
    }
    if (known.toLowerCase() === peek.email.toLowerCase()) return { email: peek.email, changed: false, restart: false };

    // 换人了。同一次写入只处理一次：进程忙、重启顺延期间旧进程可能又把旧邮箱报回来，别来回清
    const stamp = `${peek.email.toLowerCase()}@${peek.writtenAt || 0}`;
    if (handledStamp === stamp) return { email: peek.email, changed: false, restart: false };
    handledStamp = stamp;
    resetAccountIdentity(lid, { email: peek.email });
    deleteAccountQuota(lid);
    invalidateAccessToken(lid);
    clearHostAuth();
    // 进程是这次登录写入之后起的，手里已经是新号，只是身份还没报上来——不用重启
    const restart = !info.startedAt || !peek.writtenAt || info.startedAt < peek.writtenAt;
    switchedAt = restart ? (peek.writtenAt || Date.now()) : 0;
    const ev = { email: peek.email, previous: known, restart };
    console.log(`[agy] 本机登录已换号（${peek.store}）：${known} → ${peek.email}${restart ? '，常驻进程空闲时重启' : ''}`);
    for (const fn of listeners) {
      try { fn(ev); } catch {}
    }
    return { email: peek.email, changed: true, restart };
  })().catch(() => null).finally(() => { inflight = null; });
  return inflight;
}

export function _setHostLoginPeekForTest(fn) {
  peekOverride = fn || null;
}

export function _resetHostLoginForTest() {
  peekOverride = null;
  listeners.clear();
  clientInfo = () => null;
  lastCheckAt = 0;
  lastEmail = '';
  seen = null;
  inflight = null;
  handledStamp = '';
  switchedAt = 0;
}
