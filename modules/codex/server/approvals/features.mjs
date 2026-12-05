// 每个 CODEX_HOME 的 config.toml 里，审批与提问要用到的特性开关。由号池在建 / 改 home 时写进 [features] 表；
// 这里只给键值，不碰文件（home 里的 [features] 表还有号池自己的键，TOML 不许同一张表声明两次）。

/**
 * @param {{ userInputInDefaultMode?: boolean }} [settings]
 *   userInputInDefaultMode：request_user_input 平时只在 Plan 模式下发给模型；打开后默认模式也能向用户提问
 *   （bridge 有提问卡接得住，与 Claude 的 AskUserQuestion 对齐）
 * @returns {Record<string, boolean>} [features] 表里的键值
 */
export function homeFeatures({ userInputInDefaultMode = true } = {}) {
  return { default_mode_request_user_input: !!userInputInDefaultMode };
}

/** 同上，写成可直接插进 [features] 表下面的行。 */
export function homeFeatureLines(settings) {
  return Object.entries(homeFeatures(settings)).map(([k, v]) => `${k} = ${v ? 'true' : 'false'}`);
}
