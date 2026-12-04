// agy 发来的推理请求（CCPA 外壳 + Gemini generateContent 请求体）→ Anthropic Messages。
//
// 翻成 Anthropic 形状是为了接 Claude 代理那一整套改写（src/runtime/claude-providers-transform.mjs 的 applyParams：
// 档位、调用参数、兼容项、按型号的回传规则），再由它翻成 OpenAI / Gemini 协议。这里只管把 agy 的形状摆对：
//   · agy 的工具声明是 Gemini Schema：type 大写、maxItems 这类 int64 写成字符串（不转 DeepSeek 直接 400）；
//   · 工具结果有时挂在 role:model 下：一律放进 user 一侧的 tool_result；读图片的结果是 functionResponse.parts 里的 inlineData；
//   · 思考块不在 agy 的历史里，装在 functionCall 的 thoughtSignature 里回来（signature.mjs），还原到 assistant 内容最前面；
//   · Anthropic 对历史比 agy 挑：每个 tool_use 都要紧跟对应的 tool_result、tool_result 不能落单、第一条得是 user——
//     agy 的历史里有被打断的调用、被丢掉的空回合，翻的时候补齐或拆掉，不然整轮 400。
import { decodeThinking } from './signature.mjs';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const IMAGE_RE = /^image\/(png|jpe?g|webp|gif)$/i;
const INTERRUPTED = '（这次调用没有结果：被取消或中断了）';
// Gemini Schema 里 int64 的几个字段在 JSON 里是字符串
const INT_KEYS = new Set(['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties']);
// 只有 Gemini 认的写法，别家要么不认要么报错
const DROP_KEYS = new Set(['nullable', 'propertyOrdering', 'example', '$schema']);

/** Gemini Schema → JSON Schema（递归）。 */
export function toJsonSchema(s) {
  if (Array.isArray(s)) return s.map(toJsonSchema);
  if (!isObj(s)) return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (DROP_KEYS.has(k)) continue;
    if (k === 'type' && typeof v === 'string') {
      const t = v.toLowerCase();
      if (t && t !== 'type_unspecified') out.type = t;
      continue;
    }
    if (INT_KEYS.has(k) && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) { out[k] = Number(v); continue; }
    // properties 的键是参数名，别当成 schema 关键字处理
    if (k === 'properties' && isObj(v)) { out.properties = Object.fromEntries(Object.entries(v).map(([n, x]) => [n, toJsonSchema(x)])); continue; }
    out[k] = toJsonSchema(v);
  }
  return out;
}

function inputSchemaOf(fn) {
  const raw = isObj(fn.parametersJsonSchema) ? fn.parametersJsonSchema : isObj(fn.parameters) ? fn.parameters : null;
  const s = raw ? toJsonSchema(raw) : {};
  // Anthropic 要求工具参数的顶层是 object
  return { ...s, type: 'object', properties: isObj(s.properties) ? s.properties : {} };
}

function mediaBlock(inline) {
  const mime = String(inline?.mimeType || '').toLowerCase();
  const data = typeof inline?.data === 'string' ? inline.data : '';
  if (data && IMAGE_RE.test(mime)) return { type: 'image', source: { type: 'base64', media_type: mime === 'image/jpg' ? 'image/jpeg' : mime, data } };
  return { type: 'text', text: `[附件 ${mime || '未知类型'}：这个模型收不了这种文件，已省略]` };
}

function resultContent(fr) {
  const r = isObj(fr.response) ? fr.response : {};
  let text;
  if (typeof r.output === 'string') text = r.output;
  else if (r.output !== undefined) text = JSON.stringify(r.output);
  else if (r.error !== undefined) text = typeof r.error === 'string' ? r.error : String(r.error?.message || JSON.stringify(r.error));
  else text = Object.keys(r).length ? JSON.stringify(r) : '';
  const blocks = [{ type: 'text', text: text || '（空）' }];
  for (const p of Array.isArray(fr.parts) ? fr.parts : []) {
    if (p?.inlineData) blocks.push(mediaBlock(p.inlineData));
    else if (typeof p?.text === 'string' && p.text) blocks.push({ type: 'text', text: p.text });
  }
  const isError = r.output === undefined && r.error !== undefined;
  return { content: blocks.length === 1 ? blocks[0].text : blocks, ...(isError ? { is_error: true } : {}) };
}

const isResult = (b) => b?.type === 'tool_result';

/** 一条 contents → { assistant: [块], user: [块] }。calls：最近一条 assistant 的调用（没带 id 的工具结果按名字配对）。 */
function blocksOf(c, seq, calls) {
  const assistant = [], user = [];
  const fromModel = c?.role === 'model';
  let thinking = null;
  for (const p of Array.isArray(c?.parts) ? c.parts : []) {
    if (!isObj(p) || p.thought === true) continue;   // agy 历史里的思考摘要不回放（真思考块走签名）
    if (isObj(p.functionCall)) {
      if (!thinking) thinking = decodeThinking(p.thoughtSignature);
      const id = String(p.functionCall.id || '') || `call_byok_${seq.n++}`;
      assistant.push({ type: 'tool_use', id, name: String(p.functionCall.name || 'tool'), input: isObj(p.functionCall.args) ? p.functionCall.args : {} });
    } else if (isObj(p.functionResponse)) {
      const fr = p.functionResponse;
      let id = String(fr.id || '');
      if (!id) {
        const i = calls.findIndex((x) => x.name === fr.name);
        if (i >= 0) id = calls.splice(i, 1)[0].id;
      }
      user.push({ type: 'tool_result', tool_use_id: id || `call_byok_${seq.n++}`, ...resultContent(fr) });
    } else if (isObj(p.inlineData)) {
      (fromModel ? assistant : user).push(mediaBlock(p.inlineData));
    } else if (isObj(p.fileData)) {
      (fromModel ? assistant : user).push({ type: 'text', text: `[文件 ${p.fileData.mimeType || ''} ${p.fileData.fileUri || ''}]`.replace(/\s+\]$/, ']') });
    } else if (typeof p.text === 'string' && p.text) {
      (fromModel ? assistant : user).push({ type: 'text', text: p.text });
    }
  }
  if (thinking && thinking.length) assistant.unshift(...thinking);
  return { assistant, user };
}

// 同一角色连着两条就并成一条；user 里的 tool_result 一律排在最前（Anthropic 的要求）
function pushMessage(messages, role, blocks) {
  if (!blocks.length) return;
  const last = messages[messages.length - 1];
  if (last && last.role === role) {
    const all = [...last.content, ...blocks];
    last.content = role === 'user' ? [...all.filter(isResult), ...all.filter((b) => !isResult(b))] : all;
  } else {
    messages.push({ role, content: role === 'user' ? [...blocks.filter(isResult), ...blocks.filter((b) => !isResult(b))] : [...blocks] });
  }
}

// 调用与结果对齐：每个 tool_use 后面那条 user 里都得有它的 tool_result（缺的补一条「中断」），
// 前面那条 assistant 里没有对应调用的 tool_result 改成普通文字
function pairToolCalls(messages) {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user') {
      const prev = messages[i - 1];
      const ids = new Set(prev && prev.role === 'assistant' ? prev.content.filter((b) => b.type === 'tool_use').map((b) => b.id) : []);
      m.content = m.content.map((b) => {
        if (!isResult(b) || ids.has(b.tool_use_id)) return b;
        const text = typeof b.content === 'string' ? b.content : (b.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
        return { type: 'text', text: `[工具结果]\n${text}` };
      });
      continue;
    }
    const uses = m.content.filter((b) => b.type === 'tool_use');
    if (!uses.length) continue;
    let next = messages[i + 1];
    if (!next || next.role !== 'user') {
      next = { role: 'user', content: [] };
      messages.splice(i + 1, 0, next);
    }
    const have = new Set(next.content.filter(isResult).map((b) => b.tool_use_id));
    const missing = uses.filter((u) => !have.has(u.id)).map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: INTERRUPTED, is_error: true }));
    if (missing.length) next.content = [...next.content.filter(isResult), ...missing, ...next.content.filter((b) => !isResult(b))];
  }
}

function addCacheBreakpoint(messages) {
  const last = messages[messages.length - 1];
  const b = last && last.content[last.content.length - 1];
  // 缓存断点：applyParams 在服务没开「提示缓存」时会整个剥掉，开着（官方 Anthropic 等）时每轮都能续上前一轮的前缀
  if (b && (b.type === 'text' || b.type === 'image' || b.type === 'tool_result')) last.content[last.content.length - 1] = { ...b, cache_control: { type: 'ephemeral' } };
}

/**
 * CCPA 请求体 → Anthropic Messages 请求体（stream 恒为 true；model 由调用方换成上游的模型 id）。
 * 上游模型、档位、调用参数都不在这里：applyParams 统一写。
 */
export function toAnthropic(ccpa) {
  const r = isObj(ccpa?.request) ? ccpa.request : isObj(ccpa) ? ccpa : {};
  const messages = [];
  const seq = { n: 0 };
  let calls = [];
  for (const c of Array.isArray(r.contents) ? r.contents : []) {
    const { assistant, user } = blocksOf(c, seq, calls);
    if (assistant.some((b) => b.type === 'tool_use')) calls = assistant.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name }));
    pushMessage(messages, 'assistant', assistant);
    pushMessage(messages, 'user', user);
  }
  if (messages.length && messages[0].role !== 'user') messages.unshift({ role: 'user', content: [{ type: 'text', text: '…' }] });
  pairToolCalls(messages);
  for (const m of messages) if (!m.content.length) m.content = [{ type: 'text', text: '…' }];
  addCacheBreakpoint(messages);

  const body = { model: '', max_tokens: 0, stream: true, messages };
  const sys = (Array.isArray(r.systemInstruction?.parts) ? r.systemInstruction.parts : []).map((p) => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n\n');
  if (sys) body.system = [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }];

  const fns = (Array.isArray(r.tools) ? r.tools : []).flatMap((t) => (Array.isArray(t?.functionDeclarations) ? t.functionDeclarations : []))
    .filter((f) => f && f.name);
  if (fns.length) {
    body.tools = fns.map((f) => ({ name: String(f.name), description: String(f.description || ''), input_schema: inputSchemaOf(f) }));
    const fc = r.toolConfig?.functionCallingConfig;
    const mode = String(fc?.mode || '').toUpperCase();
    const allowed = Array.isArray(fc?.allowedFunctionNames) ? fc.allowedFunctionNames : [];
    if (mode === 'ANY') body.tool_choice = allowed.length === 1 ? { type: 'tool', name: String(allowed[0]) } : { type: 'any' };
    else if (mode === 'NONE') body.tool_choice = { type: 'none' };
  }

  const gc = isObj(r.generationConfig) ? r.generationConfig : {};
  const maxOut = Number(gc.maxOutputTokens);
  if (Number.isFinite(maxOut) && maxOut > 0) body.max_tokens = Math.floor(maxOut);
  else delete body.max_tokens;
  if (Number.isFinite(gc.temperature)) body.temperature = gc.temperature;
  if (Number.isFinite(gc.topP)) body.top_p = gc.topP;
  if (Number.isFinite(gc.topK)) body.top_k = gc.topK;
  if (Array.isArray(gc.stopSequences) && gc.stopSequences.length) body.stop_sequences = gc.stopSequences.map(String).slice(0, 8);
  return body;
}
