// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 942;
export const APP_VERSION_NAME = '11.29';
export const APP_RELEASE_NOTES = '号池用智能分派时，设置里 Claude 号池的每个号除了显示在跑几个对话，还会显示在跑几个子 agent（包括工作流里派出去的每个 agent）；号池下面新增「在跑」列表，按对话列出主线程用的是哪个号、子 agent 分别落在哪些号上、用的什么模型。以前工作流开跑后主线程只在等结果，几分钟后整个对话就从号池上消失了，现在会一直算在跑。设置页开着时每 10 秒自动刷新一次。';
