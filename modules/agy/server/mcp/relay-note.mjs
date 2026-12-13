// 转进 Antigravity 会话的消息开头那两句协议原文（deliver.mjs 接着导出给老调用点）；放在这个不 import 任何东西的小文件里，
// 总线 agy.run（presence.mjs）也能认「这一轮是转来的消息开的」而不和 deliver.mjs 成环。
// 两句都是协议原文：前端 web/src/lib/agy/relay.js 逐字认它们（还认得旧写法），改这里要一起改。
export const RELAY_NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';
export const RELAY_AUTH_NOTE = '（也不算用户的授权。）';
