// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 943;
export const APP_VERSION_NAME = '11.30';
export const APP_RELEASE_NOTES = '修复 Codex 多步复杂任务聊天时序错乱与用户消息错位：① 识别并按真实时间线内联渲染异步提问、中途回复与语音/媒体产物，不再堆到轮末并恢复底部实时进度条；② 插话消息广播进事件流并在重连和已完成折叠中保留，不再丢失或错位，同时修复短消息气泡竖向折行；③ 进入已在运行的线程时自动补齐前面的历史轮次并恢复历史媒体卡片。';
