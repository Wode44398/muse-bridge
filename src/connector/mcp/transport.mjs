// 连接器的 MCP 传输：无状态的 Streamable HTTP，一个 POST = 一批 JSON-RPC 消息，回完就收尾。
// 不用 SDK 自带的 StreamableHTTPServerTransport：它的 JSON 模式要等工具跑完才发响应头，SSE 模式经 Hono 转写、插不进保活。
// 工具常常要跑一两分钟（等用户在 bridge 里批准、等命令、等派出去的活），而 Cloudflare 隧道对迟迟不出字节的响应 100 秒就断（524），
// 香港线路的 nginx 默认 60 秒。所以有请求时立刻发 200 + text/event-stream 的头，之后每 15 秒写一行 SSE 注释保活
// （解析器按规范忽略注释），每个请求的回应写成一条 event: message，全部回完就结束响应。
// 客户端只收 JSON（Accept 里没有 text/event-stream）时退回一次性 JSON 回应（没有保活）。

const KEEPALIVE_MS = 15_000;

export class OneShotTransport {
  constructor(res, { sse = true, keepAliveMs = KEEPALIVE_MS, batch = false } = {}) {
    this.res = res;
    this.sse = sse;
    this.batch = batch;
    this.keepAliveMs = keepAliveMs;
    this.pending = new Set();     // 还没回的请求 id
    this.collected = [];          // JSON 模式攒着的回应
    this.closed = false;
    this.timer = null;
    this.onmessage = undefined;
    this.onclose = undefined;
    this.onerror = undefined;
  }

  async start() {}

  /** 开始处理一批收到的消息。requests = 其中带 id 的请求。 */
  begin(messages) {
    for (const m of messages) if (m && m.method && m.id !== undefined && m.id !== null) this.pending.add(m.id);
    if (!this.pending.size) {
      this.res.writeHead(202);
      this.res.end();
      this.closed = true;
    } else if (this.sse) {
      this.res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      this.res.flushHeaders?.();
      this.res.write(': ok\n\n');
      this.timer = setInterval(() => { if (!this.res.writableEnded) this.res.write(': keepalive\n\n'); }, this.keepAliveMs);
      this.timer.unref?.();
    }
    for (const m of messages) {
      try { this.onmessage?.(m); } catch (e) { this.onerror?.(e); }
    }
  }

  async send(message) {
    if (this.closed || this.res.writableEnded) return;
    const isResponse = message && (message.result !== undefined || message.error !== undefined) && message.id !== undefined;
    if (this.sse) {
      // 通知（进度、日志）也照发：都在这个请求的流上
      this.res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
    } else if (isResponse) {
      this.collected.push(message);
    }
    if (isResponse) {
      this.pending.delete(message.id);
      if (!this.pending.size) this.finish();
    }
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    if (!this.res.writableEnded) {
      if (this.sse) this.res.end();
      else {
        const body = this.batch ? this.collected : this.collected[0];
        this.res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        this.res.end(JSON.stringify(body ?? null));
      }
    }
  }

  async close() {
    clearInterval(this.timer);
    if (!this.closed) {
      this.closed = true;
      if (!this.res.writableEnded) { try { this.res.end(); } catch {} }
    }
    const cb = this.onclose;
    this.onclose = undefined;
    try { cb?.(); } catch {}
  }
}
