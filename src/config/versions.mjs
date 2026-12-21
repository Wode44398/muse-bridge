// 版本号与这一版的更新说明。
// · 版本号是单一来源：android/app/build.gradle 构建期从这里解析 versionCode / versionName，build-apk.ps1 出包后再用 aapt 核对；
//   手机端用 /api/app/version 比对自己的 versionCode 判断「有新版」。
// · 发版用 `node scripts/bump-version.mjs`（用法见它的文件头）：号 +1、换下面的说明，同时在 changelog.json（更新日志）最前面插一条。
//   别手改这三行，也别再把上一版的说明挪成注释——每一版的说明都在 changelog.json 里，build-apk.ps1 出包前会核对两边对得上。
export const APP_VERSION_CODE = 995;
export const APP_VERSION_NAME = '11.82';
export const APP_RELEASE_NOTES = 'Claude 分页与 dimensio 新增 Anthropic 当日发布的两款模型：① Opus 5.6 成为 Claude 分页的默认模型，Sonnet 5.6 接替 Sonnet 5.5，二者进入模型菜单主列表，Opus 5.5、Sonnet 5.5 移至「More models」；两款均为 1M 上下文、128K 输出，推理强度五档，未选择时为 Medium。② Opus 5.6 在订阅与官方 API 上暂不提供 Fast，选中它时不显示 Speed 控件；需要 Fast 时请改选 Opus 5.5 或 Fable 5.2。③ 子 agent 的 opus、sonnet 别名与「自动」各档随之指向 5.6，评分数据更新前沿用 5.5 的分数排序。④ dimensio 的 Anthropic 服务与模型中心同步收录这两款，并按官方要求处理它们的思考块校验。⑤ 内置 Claude Code 升级至 2.1.354（Agent SDK 0.3.354），在服务空闲时自动安装。';
