// Workaround for an Agent SDK / Claude Code session-log bug. Extended-thinking
// blocks get persisted to the session .jsonl with their TEXT emptied but the
// signature kept: { type:'thinking', thinking:'', signature:'<1.5KB>' }. On resume
// the SDK replays these blocks to the API, which validates the signature against the
// (now-missing) text and 400s:
//   "thinking blocks in the latest assistant message cannot be modified."
// The original text is gone and the signature is one-way, so the block can't be
// repaired — but the text / tool_use / tool_result blocks around it are intact. We
// strip the dead thinking blocks before resume: conversation content is preserved,
// only the (invisible) reasoning is dropped, and the API stops validating absent
// thinking. Most resumes survive without this; the ones that 400 are turns where a
// dead thinking block sits in a thinking+tool_use sequence the API checks strictly.
//
// The .jsonl stores ONE content block per line, chained by uuid/parentUuid into a
// turn. Dropping a thinking line therefore requires rewiring its child's parentUuid
// to the dropped line's parent so the chain the SDK walks stays unbroken.
//
// 几乎每次续聊都有新的死块，而转录可以到几百 MB，所以：只扫上次之后新增的部分（cache.mjs），只解析可能有思考块的行
// （blocks.mjs、scan.mjs），改写时尽量只动末尾一段（rewrite.mjs 选档）。整份读写放在主线程上会卡住整个服务。

export { sanitizeSessionThinking } from './session-sanitize/clean.mjs';
