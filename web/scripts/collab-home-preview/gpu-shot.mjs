// 用有界面的 Edge（真显卡、WebGPU）打开预览页，按步骤执行脚本并截图——块的玻璃是 WebGPU 画的，内置的无头浏览器截不到。
//   node web/scripts/collab-home-preview/gpu-shot.mjs <宽> <高> <dpr> <手机 0|1> <步骤.json> [地址参数，如 "?scene=gallery&bare=1"]
// 步骤：[{ js: "…", wait: 毫秒, out: "文件.png", clip?: { x, y, width, height }, mouse?: [[type, x, y]], touch?: [[type, x, y]] }]
//       cdp?: [[方法, 参数]]（如 ["Emulation.setCPUThrottlingRate", { "rate": 4 }]，量低速机上的帧时间）
// 先跑同目录的 build.mjs（--backdrop-dark / --backdrop-light 给两张底图，玻璃要有图可折射）。服务在本进程里起、截完就关；
// Edge 用临时的用户目录单独起一个窗口，结束时按 PID 收掉。
import { readFileSync, writeFileSync } from 'node:fs';
import { startServer } from './serve.mjs';
import { openEdge, sleep } from './edge.mjs';

const [w, h, dpr, mobile, stepsFile, query = ''] = process.argv.slice(2);
if (!stepsFile) { console.error('用法见文件头'); process.exit(2); }
const steps = JSON.parse(readFileSync(stepsFile, 'utf8'));
const srv = await startServer(process.env.PREVIEW_OUT || undefined);
const b = await openEdge(srv.url + query, { w: +w, h: +h, dpr: +dpr, mobile: mobile === '1' });
try {
  for (let i = 0; i < 100; i++) { if (await b.evalJs('!!window.__pv')) break; await sleep(150); }
  for (const s of steps) {
    for (const [method, params] of s.cdp || []) await b.send(method, params);
    if (s.js) { const r = await b.evalJs(s.js); if (r !== undefined && r !== null) console.log('js->', typeof r === 'string' ? r.slice(0, 600) : JSON.stringify(r).slice(0, 600)); }
    for (const [type, x, y] of s.mouse || []) { await b.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }); await sleep(30); }
    for (const [type, x, y] of s.touch || []) { await b.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] }); await sleep(30); }
    await sleep(s.wait ?? 400);
    if (s.out) { writeFileSync(s.out, await b.shot({ clip: s.clip })); console.log('saved', s.out); }
  }
  if (b.logs.length) console.log('console:', b.logs.slice(0, 30).join('\n'));
} finally { await b.close(); await srv.close(); }
