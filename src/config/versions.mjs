// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 973;
export const APP_VERSION_NAME = '11.60';
export const APP_RELEASE_NOTES = '模型中心、Vertex AI、Antigravity、Claude 自定义服务与 dimensio 全面支持 Google Gemini Helium（gemini-helium）：① 共享型号知识与模型中心适配 1M 上下文、64K 输出、图像/视频/音频输入及 minimal 至 xhigh 五档思考深度（默认 medium），并兼容 gemini-4-helium 别名；② Vertex AI 内置列表与在线检测识别不带代数段的元素代号模型，搜索资源预设同步增加 gemini-helium；③ Antigravity 模型菜单将 Gemini Helium 归入 Gemini 4 分组，补齐回退目录、转录型号解析与 512k 上下文压缩上限。';
