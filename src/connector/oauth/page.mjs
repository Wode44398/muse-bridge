// 连接器授权页的 HTML（服务端直出，不依赖前端包）：确认授权、在 bridge 里确认（等待）、出错三种。
// 页面只有一段带 nonce 的脚本（等待时轮询状态）；CSP 禁止被嵌进别的页面（防点击劫持）、禁止外部资源。
// 文案按 Accept-Language 出中文或英文；客户端的名字是对方自己报的，只作附注，「是谁」以经过验证的域名为准。

import { randomBytes } from 'node:crypto';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ZH = {
  title: '连接 bridge',
  wants: '请求连接你的 bridge',
  unverifiedWants: '一个未验证的客户端请求连接你的 bridge',
  claims: '自称「{name}」',
  later: '在 bridge 里确认时再选给不给。',
  verified: '已验证的域名',
  unverified: '未验证的客户端',
  unverifiedNote: '这个客户端是自行注册的，名字由它自己填写，无法核实。只有确认是你自己刚刚添加的连接器才继续。',
  manualWants: '「{name}」请求连接你的 bridge',
  manualChip: '在 bridge 里登记的客户端',
  bindNote: '首次授权：允许后，这个客户端的跳回地址固定为 {host}，以后只认这一个。',
  returnTo: '授权后返回',
  loopbackNote: '回到这台设备上的本地程序。这类地址任何本地程序都能占用：只有确认是你自己刚刚在本机发起的才继续。',
  grants: '授予的权限',
  scopeBridge: 'Bridge 操作',
  scopeBridgeSub: '查项目手册与会话、发消息、派活给 bridge 里的 Claude、定时任务、记忆、生成媒体',
  scopeFull: '完全访问',
  scopeFullSub: '服务器上的文件与命令、你的电脑（屏幕、桌面、已登录的浏览器）、手机、共享终端。默认先在 bridge 里批准再执行。',
  scopeFullOff: '服务器设置不允许授予完全访问',
  scopeFullMember: '完全访问只对服务器主机开放',
  as: '授权身份',
  host: '服务器主机',
  allow: '允许',
  deny: '拒绝',
  confirmHead: '在 bridge 里确认',
  confirmSub: '这个浏览器没有登录 bridge。在已登录的 bridge（手机 App、电脑或网页）里确认这次连接。',
  account: '账号',
  accountPh: '留空 = 服务器主机',
  send: '发送确认请求',
  codeHead: '在 bridge 里输入这 6 位数字',
  codeSub: '打开 bridge，处理「连接请求」卡片，输入下面的数字并允许。',
  waiting: '等待确认',
  approved: '已确认，正在返回…',
  deniedHead: '已拒绝',
  deniedSub: '这次连接没有被允许。可以关闭这个页面。',
  expiredHead: '请求已过期',
  expiredSub: '回到客户端重新发起连接。',
  cancel: '取消',
  errorHead: '无法继续',
  footer: 'bridge 连接器 · 授权可在 设置 › Agent 接入 里随时吊销',
};
const EN = {
  title: 'Connect bridge',
  wants: 'wants to connect to your bridge',
  unverifiedWants: 'An unverified client wants to connect to your bridge',
  claims: 'calls itself “{name}”',
  later: 'You choose whether to grant it when you confirm in bridge.',
  verified: 'Verified domain',
  unverified: 'Unverified client',
  unverifiedNote: 'This client registered itself and chose its own name, which cannot be verified. Continue only if you just added this connector yourself.',
  manualWants: '“{name}” wants to connect to your bridge',
  manualChip: 'Client registered in bridge',
  bindNote: 'First authorization: once allowed, this client’s return address is fixed to {host} and no other address is accepted.',
  returnTo: 'Returns to',
  loopbackNote: 'A local program on this device. Any local program can claim such an address — continue only if you started this on this machine just now.',
  grants: 'Permissions',
  scopeBridge: 'bridge operations',
  scopeBridgeSub: 'Read the manual and sessions, send messages, delegate to Claude in bridge, routines, memory, media generation',
  scopeFull: 'Full access',
  scopeFullSub: 'Files and commands on the server, your computer (screen, desktop, signed-in browser), phone, shared terminal. Actions are approved in bridge first by default.',
  scopeFullOff: 'The server does not allow granting full access',
  scopeFullMember: 'Full access is only available to the server host',
  as: 'Signed in as',
  host: 'Server host',
  allow: 'Allow',
  deny: 'Deny',
  confirmHead: 'Confirm in bridge',
  confirmSub: 'This browser is not signed in to bridge. Confirm this connection in a signed-in bridge (phone app, desktop or web).',
  account: 'Account',
  accountPh: 'Leave empty for the server host',
  send: 'Send request',
  codeHead: 'Enter these 6 digits in bridge',
  codeSub: 'Open bridge, handle the “Connection request” card, enter the digits below and allow.',
  waiting: 'Waiting',
  approved: 'Confirmed, returning…',
  deniedHead: 'Denied',
  deniedSub: 'This connection was not allowed. You can close this page.',
  expiredHead: 'Request expired',
  expiredSub: 'Start the connection again from the client.',
  cancel: 'Cancel',
  errorHead: 'Cannot continue',
  footer: 'bridge connector · revoke any time in Settings › Agent access',
};

export function langOf(req) {
  const al = String(req?.headers?.['accept-language'] || '').toLowerCase();
  const zhAt = al.search(/\bzh\b|zh-/), enAt = al.search(/\ben\b|en-/);
  if (enAt >= 0 && (zhAt < 0 || enAt < zhAt)) return 'en';
  return 'zh';
}
const dict = (lang) => (lang === 'en' ? EN : ZH);

const CSS = `
:root{--bg:#f4f4f1;--card:#fff;--ink:#16161a;--ink2:#5d5d66;--ink3:#8d8d96;--line:rgba(20,20,30,.1);--soft:#f2f2ef;--warn:#8a5a00;--warnbg:#fbf3e2;--ok:#1d6b3a;--crit:#9b1c1c}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--card:#1b1b1f;--ink:#ececef;--ink2:#a7a7b0;--ink3:#7a7a84;--line:rgba(255,255,255,.1);--soft:#232328;--warn:#e7b34d;--warnbg:#2a2316;--ok:#6fcf8f;--crit:#f08a8a}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink)}
body{font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:28px 16px}
.card{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:26px 24px 20px}
.mark{font:600 12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);margin:0 0 18px}
h1{font-size:19px;line-height:1.35;font-weight:650;margin:0 0 4px}
.sub{color:var(--ink2);font-size:13.5px;margin:0}
.who{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:14px 0 0}
.chip{display:inline-flex;align-items:center;gap:5px;font-size:12px;padding:3px 9px;border-radius:999px;background:var(--soft);color:var(--ink2)}
.chip svg{width:12px;height:12px}
.chip.ok{color:var(--ok)}.chip.warn{color:var(--warn)}
.note{margin:12px 0 0;padding:10px 12px;border-radius:10px;background:var(--warnbg);color:var(--warn);font-size:12.5px;line-height:1.5}
.sec{margin:20px 0 0;border-top:1px solid var(--line);padding-top:14px}
.lbl{font-size:11.5px;letter-spacing:.04em;color:var(--ink3);margin:0 0 8px}
.row{display:flex;gap:11px;align-items:flex-start;padding:9px 0}
.row+.row{border-top:1px dashed var(--line)}
.dot{flex:none;width:18px;height:18px;margin-top:1px;border-radius:5px;border:1.5px solid var(--ink3);display:grid;place-items:center}
.dot.on{background:var(--ink);border-color:var(--ink)}
.dot.on svg{display:block}.dot svg{display:none;width:12px;height:12px;color:var(--card)}
.dot.later{border-style:dashed}.dot.later::after{content:"";width:8px;height:1.5px;border-radius:1px;background:var(--ink3)}
.row b{display:block;font-weight:600;font-size:14px}.row span{display:block;color:var(--ink2);font-size:12.5px}
.row.off{opacity:.55}
label.row{cursor:pointer}
input[type=checkbox]{position:absolute;opacity:0;pointer-events:none}
input[type=checkbox]:focus-visible+.dot{outline:2px solid var(--ink2);outline-offset:2px}
.kv{display:flex;justify-content:space-between;gap:12px;font-size:13px;color:var(--ink2);padding:3px 0}.kv b{color:var(--ink);font-weight:550;text-align:right;word-break:break-all}
.btns{display:flex;gap:10px;margin:22px 0 0}
button,.btn{flex:1;font:inherit;font-weight:600;font-size:14.5px;padding:11px 14px;border-radius:11px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
button.primary{background:var(--ink);color:var(--card);border-color:var(--ink)}
button:disabled{opacity:.5;cursor:default}
.field{display:block;margin:12px 0 0}.field span{display:block;font-size:12px;color:var(--ink3);margin:0 0 5px}
.field input{width:100%;font:inherit;font-size:14.5px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--soft);color:var(--ink)}
.code{display:flex;justify-content:center;gap:8px;margin:18px 0 6px}
.code i{font:600 28px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-style:normal;width:42px;padding:12px 0;text-align:center;border-radius:10px;background:var(--soft);border:1px solid var(--line)}
.code i:nth-child(3){margin-right:10px}
.wait{display:flex;align-items:center;gap:10px;margin:16px 0 0;font-size:13px;color:var(--ink2)}
.ring{width:22px;height:22px;flex:none}
.ring circle{fill:none;stroke-width:2.5}
.ring .bg{stroke:var(--line)}.ring .fg{stroke:var(--ink);stroke-linecap:round;transform:rotate(-90deg);transform-origin:50% 50%;transition:stroke-dashoffset 1s linear}
.foot{margin:18px 0 0;font-size:11.5px;color:var(--ink3);text-align:center}
.err{color:var(--crit)}.gap{margin-top:10px}
a{color:inherit}
`;
const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SHIELD = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l5 2v3.7c0 3.1-2.1 5.7-5 6.7-2.9-1-5-3.6-5-6.7V3.8z" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.6 8l1.7 1.7 3.1-3.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const ALERT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2l6 10.6H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.4v3M8 11.2v.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

export function pageHeaders(nonce) {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
  };
}
export const newNonce = () => randomBytes(12).toString('base64');

function shell(lang, nonce, body, script = '') {
  const d = dict(lang);
  return `<!doctype html><html lang="${lang === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">`
    + `<title>${esc(d.title)}</title><style nonce="${nonce}">${CSS}</style></head><body><main class="card"><p class="mark">bridge</p>${body}<p class="foot">${esc(d.footer)}</p></main>`
    + (script ? `<script nonce="${nonce}">${script}</script>` : '') + '</body></html>';
}

function whoBlock(lang, client) {
  const d = dict(lang);
  // 手动登记的：名字是登记人自己起的，可以当主语；跳回地址第一次授权时固定，要写明
  if (client.manual) {
    return `<h1>${esc(d.manualWants.replace('{name}', client.name || 'bridge'))}</h1>`
      + `<div class="who"><span class="chip">${SHIELD}${esc(d.manualChip)}</span></div>`
      + `<div class="sec"><div class="kv"><span>${esc(d.returnTo)}</span><b>${esc(client.redirectHost || '—')}</b></div></div>`
      + (client.bind ? `<p class="note">${esc(d.bindNote.replace('{host}', client.redirectHost || '—'))}</p>` : '')
      + (client.loopbackOnly ? `<p class="note">${esc(d.loopbackNote)}</p>` : '');
  }
  const chips = [];
  if (client.verified) chips.push(`<span class="chip ok">${SHIELD}${esc(d.verified)} · ${esc(client.host)}</span>`);
  else chips.push(`<span class="chip warn">${ALERT}${esc(d.unverified)}${client.name ? ' · ' + esc(d.claims.replace('{name}', client.name)) : ''}</span>`);
  if (client.verified && client.name && client.name.toLowerCase() !== client.host) chips.push(`<span class="chip">${esc(client.name)}</span>`);
  // 未验证的客户端名字是它自己填的（钓鱼客户端也能自称 Claude）：标题不拿它当主语
  const head = client.verified ? `${esc(client.host)} ${esc(d.wants)}` : esc(d.unverifiedWants);
  return `<h1>${head}</h1>`
    + `<div class="who">${chips.join('')}</div>`
    + (client.verified ? '' : `<p class="note">${esc(d.unverifiedNote)}</p>`)
    + `<div class="sec"><div class="kv"><span>${esc(d.returnTo)}</span><b>${esc(client.redirectHost || '—')}</b></div></div>`
    + (client.loopbackOnly ? `<p class="note">${esc(d.loopbackNote)}</p>` : '');
}

function scopeRows(lang, { fullAsked, fullAllowed, fullWhy, checked, input = true }) {
  const d = dict(lang);
  const bridgeRow = `<div class="row"><span class="dot on">${CHECK}</span><div><b>${esc(d.scopeBridge)}</b><span>${esc(d.scopeBridgeSub)}</span></div></div>`;
  if (!fullAsked) return bridgeRow;
  if (!input) return bridgeRow + `<div class="row"><span class="dot later"></span><div><b>${esc(d.scopeFull)}</b><span>${esc(d.scopeFullSub)}${lang === 'en' ? ' ' : ''}${esc(d.later)}</span></div></div>`;
  if (!fullAllowed) return bridgeRow + `<div class="row off"><span class="dot"></span><div><b>${esc(d.scopeFull)}</b><span>${esc(fullWhy)}</span></div></div>`;
  const box = input ? `<input type="checkbox" name="full" value="1" id="full"${checked ? ' checked' : ''}>` : '';
  return bridgeRow + `<label class="row" for="full">${box}<span class="dot${checked ? ' on' : ''}" id="fulldot">${CHECK}</span><div><b>${esc(d.scopeFull)}</b><span>${esc(d.scopeFullSub)}</span></div></label>`;
}

// 勾选框换样式（原生框藏起来，点行切换）
const TOGGLE_JS = `(function(){var c=document.getElementById('full'),d=document.getElementById('fulldot');if(!c||!d)return;c.addEventListener('change',function(){d.classList.toggle('on',c.checked)});})();`;

/** 已登录：确认授权。 */
export function consentPage({ lang, nonce, req, csrf, client, who, fullAsked, fullAllowed, fullWhy }) {
  const d = dict(lang);
  const body = whoBlock(lang, client)
    + `<form method="post" action="/oauth/authorize" autocomplete="off">`
    + `<input type="hidden" name="req" value="${esc(req)}"><input type="hidden" name="csrf" value="${esc(csrf)}">`
    + `<div class="sec"><p class="lbl">${esc(d.grants)}</p>${scopeRows(lang, { fullAsked, fullAllowed, fullWhy, checked: fullAllowed })}</div>`
    + `<div class="sec"><div class="kv"><span>${esc(d.as)}</span><b>${esc(who || d.host)}</b></div></div>`
    + `<div class="btns"><button type="submit" name="action" value="deny">${esc(d.deny)}</button><button type="submit" name="action" value="allow" class="primary">${esc(d.allow)}</button></div>`
    + `</form>`;
  return shell(lang, nonce, body, TOGGLE_JS);
}

/** 没登录：请用户到 bridge 里确认（先选账号再发请求）。 */
export function askPage({ lang, nonce, req, csrf, client, multiUser, fullAsked, error = '' }) {
  const d = dict(lang);
  const body = whoBlock(lang, client)
    + `<div class="sec"><p class="lbl">${esc(d.grants)}</p>${scopeRows(lang, { fullAsked, fullAllowed: true, fullWhy: '', checked: false, input: false })}</div>`
    + `<form method="post" action="/oauth/authorize" autocomplete="off">`
    + `<input type="hidden" name="req" value="${esc(req)}"><input type="hidden" name="csrf" value="${esc(csrf)}">`
    + `<div class="sec"><p class="lbl">${esc(d.confirmHead)}</p><p class="sub">${esc(d.confirmSub)}</p>`
    + (multiUser ? `<label class="field"><span>${esc(d.account)}</span><input name="account" maxlength="64" placeholder="${esc(d.accountPh)}" autocapitalize="off" spellcheck="false"></label>` : '')
    + (error ? `<p class="sub err gap">${esc(error)}</p>` : '')
    + `</div><div class="btns"><button type="submit" name="action" value="deny">${esc(d.cancel)}</button><button type="submit" name="action" value="ask" class="primary">${esc(d.send)}</button></div></form>`;
  return shell(lang, nonce, body);
}

/** 等待 bridge 里确认：显示 6 位数字，轮询状态。 */
export function waitPage({ lang, nonce, req, csrf, client, code, expiresAt }) {
  const d = dict(lang);
  const digits = String(code).split('').map((c) => `<i>${esc(c)}</i>`).join('');
  const body = `<h1>${esc(d.codeHead)}</h1><p class="sub">${esc(d.codeSub)}</p>`
    + `<div class="code" aria-label="${esc(code)}">${digits}</div>`
    + `<div class="wait" id="wait"><svg class="ring" viewBox="0 0 22 22"><circle class="bg" cx="11" cy="11" r="9"/><circle class="fg" id="fg" cx="11" cy="11" r="9" stroke-dasharray="56.55" stroke-dashoffset="0"/></svg><span id="st">${esc(d.waiting)}</span></div>`
    + `<div class="sec"><div class="kv"><span>${esc(client.verified ? d.verified : client.manual ? d.manualChip : d.unverified)}</span><b>${esc(client.host || client.name || '—')}</b></div><div class="kv"><span>${esc(d.returnTo)}</span><b>${esc(client.redirectHost || '—')}</b></div></div>`
    + `<form method="post" action="/oauth/authorize"><input type="hidden" name="req" value="${esc(req)}"><input type="hidden" name="csrf" value="${esc(csrf)}"><div class="btns"><button type="submit" name="action" value="deny">${esc(d.cancel)}</button></div></form>`;
  const T = { waiting: d.waiting, approved: d.approved, denied: d.deniedHead, expired: d.expiredHead };
  const script = `(function(){var req=${JSON.stringify(req)},csrf=${JSON.stringify(csrf)},exp=${Number(expiresAt) || 0},T=${JSON.stringify(T)};
var st=document.getElementById('st'),fg=document.getElementById('fg'),total=exp-Date.now(),stop=false;
function tick(){var left=Math.max(0,exp-Date.now()),s=Math.ceil(left/1000);if(fg&&total>0)fg.setAttribute('stroke-dashoffset',String(56.55*(1-left/total)));if(!stop)st.textContent=T.waiting+' · '+Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
function done(t,cls){stop=true;st.textContent=t;if(cls)st.className=cls;}
function poll(){if(stop)return;fetch('/oauth/authorize/status?req='+encodeURIComponent(req)+'&csrf='+encodeURIComponent(csrf),{cache:'no-store'}).then(function(r){return r.json()}).then(function(j){
if(j.state==='approved'&&j.redirect){done(T.approved);location.replace(j.redirect);return}
if(j.state==='denied'){done(T.denied,'err');if(j.redirect)setTimeout(function(){location.replace(j.redirect)},1200);return}
if(j.state==='expired'||j.state==='gone'){done(T.expired,'err');return}
setTimeout(poll,1500)}).catch(function(){setTimeout(poll,3000)})}
tick();setInterval(tick,1000);poll();})();`;
  return shell(lang, nonce, body, script);
}

export function messagePage({ lang, nonce, head, text, kind = 'error' }) {
  const d = dict(lang);
  return shell(lang, nonce, `<h1${kind === 'error' ? ' class="err"' : ''}>${esc(head || d.errorHead)}</h1><p class="sub">${esc(text || '')}</p>`);
}

export const pageText = (lang) => dict(lang);
