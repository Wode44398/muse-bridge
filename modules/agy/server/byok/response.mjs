// 上游的回答（统一成 Anthropic 的流式事件）→ agy 认的 CCPA 流：每块 data: {"response": GenerateContentResponse, "traceId", "metadata"}。
//
//   text_delta → { text }；thinking_delta → { thought: true, text }（agy 照常显示成思考）；
//   tool_use 收齐参数后 → 一个 { functionCall: { name, args, id } }。这一步的思考块（连签名）编进第一个 functionCall 的
//   thoughtSignature（signature.mjs），agy 下一轮原样带回来，request.mjs 再还原。
//   用量：agy 按模型回报的数算上下文（它的压缩线 use_model_reported_token_count），所以每块都带当前的 usageMetadata，
//   口径按 Gemini：promptTokenCount 含缓存命中，命中数另报 cachedContentTokenCount。
//
// 中途出错：agy 对流里的 {"error"} 一声不吭地当正常结束（实测），所以错误写成最后一段正文给人看见。
import { randomBytes } from 'node:crypto';
import { encodeThinking } from './signature.mjs';

const FINISH = { max_tokens: 'MAX_TOKENS' };

export class CcpaStream {
  constructor({ model = '' } = {}) {
    this.model = model;
    this.responseId = 'byok_' + randomBytes(9).toString('base64url');
    this.blocks = new Map();     // 事件里的 index → { type, id, name, json, text, sig, data }
    this.thinking = [];          // 这一步收齐的思考块（等着跟第一个调用走）
    this.sigUsed = false;
    this.stop = '';
    this.error = '';
    this.usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    this.sawOutput = false;
  }

  usageMetadata() {
    const u = this.usage;
    const prompt = u.input + u.cacheRead + u.cacheWrite;
    return {
      promptTokenCount: prompt,
      candidatesTokenCount: u.output,
      totalTokenCount: prompt + u.output,
      ...(u.cacheRead ? { cachedContentTokenCount: u.cacheRead } : {}),
    };
  }

  #chunk(parts, finishReason) {
    return {
      response: {
        candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }],
        usageMetadata: this.usageMetadata(),
        modelVersion: this.model,
        responseId: this.responseId,
      },
      traceId: this.responseId,
      metadata: {},
    };
  }

  #noteUsage(u) {
    if (!u || typeof u !== 'object') return;
    const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    // message_start 带输入、message_delta 带输出；有的兼容接口把整份用量都放在 message_delta 里（OpenAI 翻过来的就是）
    if (u.input_tokens != null || u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null) {
      const total = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
      if (total) this.usage = { ...this.usage, input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
    }
    if (u.output_tokens != null && num(u.output_tokens)) this.usage.output = num(u.output_tokens);
  }

  /** 一个 Anthropic 流式事件 → 要发给 agy 的块（0 到多个）。 */
  push(ev) {
    if (!ev || typeof ev !== 'object') return [];
    switch (ev.type) {
      case 'message_start':
        this.#noteUsage(ev.message?.usage);
        return [];
      case 'content_block_start': {
        const cb = ev.content_block || {};
        const b = { type: cb.type, id: cb.id || '', name: cb.name || '', json: '', text: '', sig: cb.signature || '', data: cb.data || '', input: cb.input };
        this.blocks.set(ev.index, b);
        if (cb.type === 'text' && cb.text) { b.text = cb.text; this.sawOutput = true; return [this.#chunk([{ text: cb.text }])]; }
        if (cb.type === 'thinking' && cb.thinking) { b.text = cb.thinking; return [this.#chunk([{ thought: true, text: cb.thinking }])]; }
        return [];
      }
      case 'content_block_delta': {
        const b = this.blocks.get(ev.index);
        const d = ev.delta || {};
        if (d.type === 'text_delta' && d.text) { if (b) b.text += d.text; this.sawOutput = true; return [this.#chunk([{ text: d.text }])]; }
        if (d.type === 'thinking_delta' && d.thinking) { if (b) b.text += d.thinking; return [this.#chunk([{ thought: true, text: d.thinking }])]; }
        if (d.type === 'signature_delta' && b) b.sig += d.signature || '';
        if (d.type === 'input_json_delta' && b) b.json += d.partial_json || '';
        return [];
      }
      case 'content_block_stop': {
        const b = this.blocks.get(ev.index);
        if (!b) return [];
        if (b.type === 'thinking') this.thinking.push({ type: 'thinking', thinking: b.text, signature: b.sig });
        else if (b.type === 'redacted_thinking' && b.data) this.thinking.push({ type: 'redacted_thinking', data: b.data });
        else if (b.type === 'tool_use') {
          let args = {};
          if (b.json.trim()) { try { args = JSON.parse(b.json); } catch { args = { _raw: b.json }; } }
          else if (b.input && typeof b.input === 'object' && !Array.isArray(b.input)) args = b.input;
          const part = { functionCall: { name: b.name, args: args && typeof args === 'object' && !Array.isArray(args) ? args : { value: args }, id: b.id || 'call_byok_' + randomBytes(6).toString('hex') } };
          if (!this.sigUsed && this.thinking.length) {
            const sig = encodeThinking(this.thinking);
            if (sig) { part.thoughtSignature = sig; this.sigUsed = true; }
          }
          this.sawOutput = true;
          return [this.#chunk([part])];
        }
        return [];
      }
      case 'message_delta':
        if (ev.delta?.stop_reason) this.stop = ev.delta.stop_reason;
        this.#noteUsage(ev.usage);
        return [];
      case 'error':
        this.error = String(ev.error?.message || ev.message || '上游出错了');
        return [];
      default:
        return [];
    }
  }

  /** 收尾：最后一块带 finishReason；出过错就把错误写成最后一段正文。 */
  end(errorMessage = '') {
    const why = errorMessage || this.error;
    if (why) return [this.#chunk([{ text: `${this.sawOutput ? '\n\n' : ''}⚠ ${why}` }], 'STOP')];
    return [this.#chunk([{ text: '' }], FINISH[this.stop] || 'STOP')];
  }
}

/** 流式块 → 一整份 generateContent 应答（agy 发非流式请求时用）：同类正文拼起来，调用照原样。 */
export function aggregateChunks(chunks) {
  const parts = [];
  let finishReason = 'STOP', usageMetadata = {}, modelVersion = '', responseId = '';
  for (const c of chunks) {
    const r = c?.response;
    if (!r) continue;
    usageMetadata = r.usageMetadata || usageMetadata;
    modelVersion = r.modelVersion || modelVersion;
    responseId = r.responseId || responseId;
    const cand = r.candidates?.[0];
    if (cand?.finishReason) finishReason = cand.finishReason;
    for (const p of cand?.content?.parts || []) {
      const last = parts[parts.length - 1];
      if (typeof p.text === 'string' && !p.functionCall) {
        if (!p.text) continue;
        if (last && typeof last.text === 'string' && !!last.thought === !!p.thought) last.text += p.text;
        else parts.push({ ...p });
      } else parts.push({ ...p });
    }
  }
  return { response: { candidates: [{ content: { role: 'model', parts }, finishReason }], usageMetadata, modelVersion, responseId }, traceId: responseId, metadata: {} };
}

/** 发给 agy 的一块 SSE。 */
export const sseLine = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`;
