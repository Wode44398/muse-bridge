// 流式回答半路断开（点了停止、进程退了）时，已经输出了多少。真数在最后那条 message_delta 里；没等到它就按收到的正文估，
// 约 4 字节一个 token。两个本机代理（claude-upstream、claude-providers-proxy）给花服主的请求入账时用，免得提前断开就不算。
const FRAME = 90;   // 一行正文增量里除正文以外的字节数（data: {"type":"content_block_delta",…}）

export function cutMeter() {
  let bytes = 0, final = false;
  return {
    /** 逐行喂 SSE。思考签名不是正文，不算。 */
    line(l) {
      if (/"type":\s*"content_block_delta"/.test(l)) { if (!/"signature_delta"/.test(l)) bytes += Math.max(0, Buffer.byteLength(l) - FRAME); }
      else if (/"type":\s*"message_delta"/.test(l) && /"output_tokens"/.test(l)) final = true;
    },
    /** known = 到断开为止上游报过的输出数 */
    output(known) { const n = Number(known) || 0; return final ? n : Math.max(n, Math.ceil(bytes / 4)); },
  };
}
