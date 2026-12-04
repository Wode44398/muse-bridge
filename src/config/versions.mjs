// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 804;
export const APP_VERSION_NAME = '9.91';
export const APP_RELEASE_NOTES = '默认壁纸换成了「月尘」：新装的 bridge、还没自己选过壁纸的设备，明亮和深色两个主题都用月尘——同一座石拱和倒影，画面是悬在液体里的小颗粒，在主页点左上角 THE BRIDGE 换明暗时由它自己演一遍黄昏或黎明，不再换成另一张图。已经自己选过壁纸的不受影响；选的上传壁纸被删掉时，也退回月尘。它是实时算出来的画面，手机上要是发热或不够顺，到 设置 › 外观 里换回多洛米蒂和流光就行。另外修了空闲重启有时一直等不到空闲的问题。';
