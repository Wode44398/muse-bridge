// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 979;
export const APP_VERSION_NAME = '11.66';
export const APP_RELEASE_NOTES = '管理员可在设置的 Codex 页面中，按工作空间或对话选择导入本机 Codex 桌面端记录，也可全选。开启自动同步后，每分钟更新已导入的对话，并添加新的工作空间和对话。未选择的已有对话保持不变。';
