// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 817;
export const APP_VERSION_NAME = '10.04';
export const APP_RELEASE_NOTES = '上一版给 Codex 与 Antigravity 精简提示词时砍过头的几处补回来：① Antigravity 的已装技能清单又能看到每个技能「什么时候用」（上一版只留了第一句）；② 两边的项目记忆恢复原来的用法：Antigravity 在带 AGENTS.md 的项目里不再把项目记忆晾在一边，开工先读索引、只记定下来的事；③ Antigravity 开子会话、取还没生成完的媒体时，回执里写的都是它真能调用的工具名，不会再错调成它自带的同名工具；媒体工具的说明也不再被截成半句；④ Codex 查自己的历史对话、往会话里发消息时不再误用 Claude 分页的会话，操作你的电脑时只做被要求的事；⑤ 自动转来的消息开头那句说明更短，界面上照样收成一行。';
