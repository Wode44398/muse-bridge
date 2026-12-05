// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 814;
export const APP_VERSION_NAME = '10.01';
export const APP_RELEASE_NOTES = '手机上更省电、更顺，样子一点没变：主页玻璃每帧的计算量减到原来的六分之一左右（画出来逐像素一样）；设置页盖住主页、或进了别的分页时，月尘和月桥壁纸整个停下，回来从停下的那一刻接着动，不再跳一下；离开 Claude 页后空会话的字符底纹也停住；菜单背后的压暗、几处文字流光和设置页顶部的模糊改成更省的画法。';
