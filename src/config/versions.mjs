// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 1074;
export const APP_VERSION_NAME = '12.61';
export const APP_RELEASE_NOTES = '修复全新安装后的两处临时对话问题：① 重启服务后，此前的临时对话和正在运行的临时对话从侧栏消失；受影响的对话升级后会重新列出，清理时间从升级时重新计算。② 首次运行期间，「存为工作空间」的文件夹名称反复变化。';
