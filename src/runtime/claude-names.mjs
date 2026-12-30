// 认 Claude 自己的型号名。单独成文件：任务卡、历史解析只要这一条规则，不必为它把整套自定义服务拉进来。

/** Claude 自己的型号名与 CLI 的别名（含 opusplan 这类）。哪怕某个中转站也挂了同名型号，也不算点名第三方。 */
export const isClaudeName = (name) => /^(claude[-_.]|opus|sonnet|haiku|fable)/i.test(String(name || ''));
