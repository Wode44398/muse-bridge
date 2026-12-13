// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 934;
export const APP_VERSION_NAME = '11.21';
export const APP_RELEASE_NOTES = '连接器只授了「bridge 操作」时，不能再调通用接口（api.get / api.call / api.routes）：这组接口能以你的身份调任意路由，会越过这一档本来不给的文件与连接器设置；要用请重新连接并勾上「完全访问」。这一档不给的操作也不再先弹一张批准卡。';
