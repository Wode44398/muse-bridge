// 用 sharp 解码、缩放图片的唯一入口：活都在子进程里做，服务进程自己不加载 sharp。
//
// 为什么不直接 import sharp：图片解码是原生代码，出事时整个进程当场退出，JS 一行都拦不住，所有人的对话跟着断。
// 已知的一条：libvips 8.18.8 之前，两张图同时解码失败会抢读同一块没加锁的错误缓冲区（VError 的构造函数），
// 进程以 0xC0000409 退出，日志一行不留；坏 JPEG、坏 WebP、内容根本不是图片的 .jpg 都能触发。
// 所以两层一起做：每个子进程一次只解一张（上面那条竞态不会发生），几个子进程并行（批量缩略图不变慢）；
// 真有哪张图把解码器弄崩了，只丢这一张。
//
// 零第三方依赖。核心用相对路径引，扩展用 @bridge/core/runtime/image-pool.mjs，dimensio 经 core-link.ts。
import { spawn } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const WORKER = fileURLToPath(new URL('./image-pool/worker.mjs', import.meta.url));

/**
 * 出错时 Error 带 code：
 *   IMAGE_DECODE       图本身解不了（sharp 报的错，message 是原文）
 *   IMAGE_CRASHED      解这张图时子进程崩了
 *   IMAGE_TIMEOUT      超时，子进程已结束
 *   IMAGE_UNAVAILABLE  子进程起不来，或没装 sharp
 * 后两种未必是图的问题（机器一时太忙、没装好），调用方别把它长久记成坏图，见 maybeTransient。
 */
const failure = (code, message) => Object.assign(new Error(message), { code });
export const maybeTransient = (e) => e?.code === 'IMAGE_TIMEOUT' || e?.code === 'IMAGE_UNAVAILABLE';

export function createImagePool({
  size = Math.max(1, Math.min(4, os.availableParallelism() - 1)),
  timeoutMs = 60_000,
  idleMs = 120_000,
  retryMs = 2_000,
  worker = WORKER,
  execPath = process.execPath,
} = {}) {
  const workers = new Set();
  const queue = [];
  let missing = '', missingUntil = 0;   // 有子进程说载入不了 sharp：原因，与到什么时候再起新的去试

  function start() {
    // execArgv 不带过去（--import 的解析钩子、--inspect 都与它无关）；输出不接，免得管道没人读时卡住
    const child = spawn(execPath, [worker], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true });
    const w = { child, task: null, timer: null, timedOut: false, dying: false, ready: false, done: 0, usedAt: 0 };
    workers.add(w);
    let gone = false;
    const leave = (error) => {
      if (gone) return;
      gone = true;
      workers.delete(w);
      settle(w, error);
      pump();
    };
    child.on('message', (reply) => {
      if (reply?.ready) { w.ready = true; return; }
      if (!w.task || reply?.id !== w.task.id) return;
      w.done++;
      settle(w, reply.ok ? null : failure(reply.code || 'IMAGE_DECODE', reply.message), reply.result);
      // 它载入不了 sharp：没装，或者起来时正赶上更新依赖。留着它只会每张都这样回，结束它，过一会儿再起新的
      if (reply.code === 'IMAGE_UNAVAILABLE') {
        missing = reply.message;
        missingUntil = performance.now() + retryMs;
        stop(w);
      }
      pump();
    });
    child.on('error', (e) => {
      // 起来之后的 error 是发消息或结束进程失败，以 exit 为准；起不来时没有 exit
      if (child.pid === undefined) leave(failure('IMAGE_UNAVAILABLE', '图片子进程无法启动：' + e.message));
    });
    // 等到 exit 才算完：Windows 上进程没走干净时，它写到一半的文件还删不掉
    child.on('exit', (code, signal) => {
      if (w.timedOut) { leave(failure('IMAGE_TIMEOUT', `图片处理超时（${Math.round(timeoutMs / 1000)} 秒）`)); return; }
      const how = signal || '0x' + (code >>> 0).toString(16);
      if (w.task) console.error('[image-pool] 解码子进程异常退出', how);
      if (!w.ready) { leave(failure('IMAGE_UNAVAILABLE', '图片子进程启动失败：' + how)); return; }
      // 做过别的图的子进程死了，可能是上一张留下的，也可能闲着时就被系统结束了：换个新的再试一次，还崩才算这张图的
      if (w.task && w.done && !w.task.retried) {
        w.task.retried = true;
        queue.unshift(w.task);
        w.task = null;
        // 闲着的可能是一起被结束的，只是 exit 还没到：全部换掉，重试才一定落在新的上
        for (const x of workers) if (x !== w && !x.task && !x.dying) stop(x);
      }
      leave(failure('IMAGE_CRASHED', '解码这张图时子进程异常退出'));
    });
    return w;
  }

  function settle(w, error, result) {
    const task = w.task;
    clearTimeout(w.timer);
    w.task = null;
    if (!task) return;
    // 闲着的子进程不拖住主进程退出；主进程一走，它那头的通道断开，自己就结束
    w.child.unref();
    w.child.channel?.unref();
    w.usedAt = performance.now();
    w.timer = setTimeout(() => stop(w), idleMs);
    w.timer.unref();
    if (error) task.reject(error); else task.resolve(result);
  }

  function stop(w) {
    w.dying = true;
    w.child.ref();   // 名额满时后来的任务要等它退出才轮到，这段时间主进程不能先走
    w.child.kill('SIGKILL');
  }

  function dispatch(w, task) {
    clearTimeout(w.timer);
    w.task = task;
    w.child.ref();
    w.child.channel?.ref();
    w.timer = setTimeout(() => { w.timedOut = true; stop(w); }, timeoutMs);
    // 发不出去说明那头已经断了，结束它，由 exit 收尾
    try { w.child.send({ id: task.id, ...task.job }, (e) => { if (e && w.task === task) stop(w); }); }
    catch { stop(w); }
  }

  let lastId = 0;
  function pump() {
    while (queue.length) {
      // 优先用刚用过的：零星几张图只占一个子进程，其余的闲够时间就退
      let w = [...workers].filter((x) => !x.task && !x.dying).sort((a, b) => b.usedAt - a.usedAt)[0];
      if (!w) {
        // 刚知道载入不了：不一张张起进程去试（每起一个要占主线程二三十毫秒）。有别的在忙就等它，说不定它是好的
        if (performance.now() < missingUntil) {
          if ([...workers].some((x) => !x.dying)) return;
          queue.shift().reject(failure('IMAGE_UNAVAILABLE', missing));
          continue;
        }
        if (workers.size >= size) return;
        try { w = start(); } catch (e) { queue.shift().reject(failure('IMAGE_UNAVAILABLE', '图片子进程无法启动：' + e.message)); continue; }
      }
      dispatch(w, queue.shift());
    }
  }

  const run = (job) => new Promise((resolve, reject) => { queue.push({ id: ++lastId, job, resolve, reject }); pump(); });
  return {
    /** 只读文件头：{ width, height, orientation, hasAlpha }。input 是路径或 Buffer */
    metadata: (input, options) => run({ input, options, ops: [], out: 'metadata' }),
    /**
     * 按 ops 依次处理（['resize', 320, 320, { … }] 这样一步一个数组，可用的步骤见 worker.mjs）。
     * 给了 file 就写到那里，不给回 Buffer。
     */
    render: (input, ops, { options, file } = {}) => run({ input, options, ops, out: file ? 'file' : 'buffer', file }),
    /** 当前各子进程的 PID（测试与排查用） */
    pids: () => [...workers].map((w) => w.child.pid),
    close: () => Promise.all([...workers].map((w) => new Promise((resolve) => { w.child.once('exit', resolve); w.child.ref(); stop(w); }))),
  };
}

const shared = createImagePool();
export const imageMetadata = shared.metadata;
export const renderImage = shared.render;
