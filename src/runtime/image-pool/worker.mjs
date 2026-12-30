// 图片子进程：一次只收一张（由 ../image-pool.mjs 保证），做完回一条消息。
// 主进程走了（重启、崩溃、被结束）通道就断开，立刻结束自己；正在解的那张不等。
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));

const STEPS = new Set(['timeout', 'rotate', 'extract', 'resize', 'flatten', 'webp', 'jpeg', 'png']);
let sharp, missing;
try { sharp = (await import('sharp')).default; } catch (e) { missing = String(e?.message || e); }

async function work({ input, options, ops, out, file }) {
  let pipe = sharp(input, options);
  if (out === 'metadata') {
    const { width, height, orientation, hasAlpha } = await pipe.metadata();
    return { width, height, orientation, hasAlpha };
  }
  for (const [name, ...args] of ops) {
    if (!STEPS.has(name)) throw new Error('不支持的图片步骤：' + name);
    pipe = pipe[name](...args);
  }
  if (out === 'file') { await pipe.toFile(file); return null; }
  return pipe.toBuffer();
}

process.on('message', async (task) => {
  let reply;
  if (!sharp) reply = { id: task.id, ok: false, code: 'IMAGE_UNAVAILABLE', message: missing };
  else {
    try { reply = { id: task.id, ok: true, result: await work(task) }; }
    catch (e) { reply = { id: task.id, ok: false, code: 'IMAGE_DECODE', message: String(e?.message || e) }; }
  }
  process.send(reply);
});
// 报到：原生库载入成功。在这之前就退出的，父端按「起不来」算，不算到图头上
process.send({ ready: true });
