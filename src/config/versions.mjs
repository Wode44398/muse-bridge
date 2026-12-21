// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 994;
export const APP_VERSION_NAME = '11.81';
export const APP_RELEASE_NOTES = 'Claude 分页模型菜单底部的「Speed」控件重新设计：① 两格闪电分段换成一枚拨档，外观与 Effort 拉条一致；Standard 一侧不显示图形，Fast 为一枚闪电，Ultrafast 为两枚叠放的闪电，图形取自 Claude 的官方图标；② 整行均可点按，点按「Speed」文字即切换到下一档，也可按住滑钮拖动，键盘左右键换档；③ 输入栏与定时任务表单中模型名后的速度标记同步更换。Codex、dimensio、Antigravity 分页不变。';
