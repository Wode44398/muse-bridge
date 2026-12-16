// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 951;
export const APP_VERSION_NAME = '11.38';
export const APP_RELEASE_NOTES = '协作空间中的工作组在侧栏里始终以组块显示：① 四个分页的会话列表随附工作组信息，侧栏首帧即排出组块，不再先显示为规划者加缩进子会话的会话树、随后变为组块；② 工作组列表尚未就绪、获取失败、连接中断或切换分页时，组块保持原样并原地更新；③ 已归档工作组的会话在首帧即不显示；④ 普通文件夹中的子会话树保持不变。';
