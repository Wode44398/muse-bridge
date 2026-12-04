// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 806;
export const APP_VERSION_NAME = '9.93';
export const APP_RELEASE_NOTES = '工作空间里一个文件夹有上千个文件时（比如几千章的小说章节），以前只列出前 1500 项，剩下的只能靠搜索找到。现在列表滚到底会自动接着加载下一批，一直能滑到最后一个文件；顺序按名字自然排（第 1501 章接在第 1500 章后面），底部一行显示还剩多少项，没加载出来时点它重试。';
