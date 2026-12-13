// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 922;
export const APP_VERSION_NAME = '11.09';
export const APP_RELEASE_NOTES = 'Codex 分页可以发语音了：①型号能直接听语音时（现在是 GPT-6.3 Astra），输入栏空着的时候右下角是一颗语音键（四根竖条）——按住说话，松开就发；按着往左拖过线再松开是取消，按 Esc 也取消。点一下不会开始录，只会在键上方提示「按住说话」。②发过去的是录音本身，模型直接听，不是先转成文字。③录的时候输入框的位置上是一条跟着声音走的波形和时长，输入栏高度不变；发出后对话里是一条语音气泡，点播放键能回放，点或拖上面的柱子能跳到那里。④换到不能听语音的型号时这颗键会收起。电脑上用鼠标按住，手机上用手指，是同一套。';
