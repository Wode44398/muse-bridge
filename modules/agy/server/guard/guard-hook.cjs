// agy 的 PreToolUse 钩子（注册用户的 agy 进程专用，由 install.mjs 拷进它的配置目录）。
// agy 每次调用工具前把调用内容经标准输入交来；这里原样转给 bridge 判，把结论写到标准输出。
//
// 出错即拒绝：任何一步出错（读不到配置、bridge 没应答 / 超时、回的不是预期内容）都明确写出一条 deny 结论再正常退出。
// 不能只靠非零退出：agy 1.5.18 把「钩子失败」当成这次调用不执行，但 1.5.2x 改成了照常执行（实测 1.5.25：
// 钩子非零退出、超时，搜索 / 读文件 / 跑命令全都照样执行）——只有写出来的 deny 新旧版都认。
// 同理不能让 agy 等到超时：总时限（guard.json 的 deadlineMs）比 hooks.json 给 agy 的超时短，到点自己先拒。
// 只依赖 node 自带模块：这个文件被拷到别处单独运行。
//
// 写给 agy 的内容（标准输出的结论、标准错误的报错）一律只用 ASCII：Windows 上 agy 按系统代码页读钩子的输出，
// 直接写 UTF-8 的中文会被读坏，这次工具调用连同之后整轮都报「invalid UTF-8」（实测）。
// 结论里的中文写成 JSON 的 \uXXXX 转义，agy 解析 JSON 后拿到的还是原文。
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const asciiJson = (v) => JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

let settled = false;
// 写出一条结论后退出；写不出去（管道断了）就非零退出——老版 agy 照样当拒绝，这已是能做的全部
function decide(out) {
  if (settled) return;
  settled = true;
  if (!out) { process.exit(0); return; }
  // 等它确实写出去了再退：管道上的写是异步的，写完之前退出会把「拒绝」丢掉，agy 就当成没表态
  const stuck = setTimeout(() => process.exit(2), 3000);
  process.stdout.write(asciiJson(out), (err) => { clearTimeout(stuck); process.exit(err ? 2 : 0); });
}
function fail(msg) {
  if (settled) return;
  process.stderr.write('bridge guard: ' + msg + '\n');
  decide({ decision: 'deny', reason: '工具调用守卫出错，为安全起见已拒绝这次调用（bridge guard: ' + msg + '）。请稍后重试；一直这样请联系管理员。' });
}

let conf = null;
try { conf = JSON.parse(fs.readFileSync(path.join(__dirname, 'guard.json'), 'utf8')); } catch (e) { conf = null; }
const deadlineMs = Math.max(1000, Number(conf && conf.deadlineMs) || 20000);
setTimeout(() => fail('no decision in time'), deadlineMs).unref();

function ask(payload) {
  let url;
  try { url = new URL(String(conf.api || '') + '/api/agy/internal/guard'); } catch (e) { fail('bad api url in guard.json'); return; }
  const body = Buffer.from(JSON.stringify({ payload }));
  const req = http.request({
    hostname: url.hostname,
    port: url.port || 80,
    path: url.pathname,
    method: 'POST',
    agent: false,
    timeout: Math.max(500, deadlineMs - 2000),
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
      Authorization: 'Bearer ' + String(conf.token || ''),
      'X-Bridge-Agent': 'agy',
    },
  }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('error', () => fail('error reading response'));
    res.on('end', () => {
      if (res.statusCode !== 200) { fail('bridge answered ' + res.statusCode); return; }
      let j;
      try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { fail('response is not valid JSON'); return; }
      if (!j || j.ok !== true) { fail('bridge gave no decision'); return; }
      // out 为空 = 不表态：什么都不输出，agy 照平常的流程走
      decide(j.out && typeof j.out === 'object' ? j.out : null);
    });
  });
  req.on('timeout', () => { req.destroy(new Error('timeout')); });
  req.on('error', (e) => fail(e && e.message === 'timeout' ? 'bridge did not answer in time' : 'cannot reach bridge'));
  req.end(body);
}

if (!conf) {
  fail('cannot read guard.json');
} else {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; if (raw.length > 4 * 1024 * 1024) fail('payload too large'); });
  process.stdin.on('end', () => {
    if (settled) return;
    let payload;
    try { payload = JSON.parse(raw); } catch (e) { fail('payload is not valid JSON'); return; }
    ask(payload);
  });
  process.stdin.on('error', () => fail('error reading payload'));
}
