# 原生视频播放器（apk，Media3）网页 ↔ 原生接口 v1

2026-12-11 维护者拍板方案 B（样稿 `D:\Notes\bridge build\bridge前端设计\未实装\native-video-player-demo`，五项全选 A）。
手机 App 里视频交给原生全屏播放器（Media3 ExoPlayer + SurfaceView，HDR 直通）；网页只负责「卡片」和交接。

- 原生实现：`android/app/src/main/java/com/claudebridge/app/vp/`（VpController 管播放与交接，VpView 画界面）。
- 网页实现：`web/src/lib/nativeVideo.js`（能力检测、组包、事件、续播记账）、`web/src/components/preview/NativeVideoCard.svelte`（卡片）。

## 什么时候走原生

- 只在 apk 里（`window.AndroidStore.nvVersion?.() >= 1`）、触屏、条目能被原生直接取到时：
  http(s) 地址（局域网代理地址先还原成真地址），或本地 SAF / 整机文件（`origin: 'local'` 且没有 dataUrl）。
  blob: / data: 地址的视频照旧走网页播放器。
- 入口两处：
  1. `openPreview`（宿主是 `'app'`、打开的那一项是视频）：不开网页查看器，直接 `nvOpen`，从点的那张缩略图（`originRect`）长出来。
     播放列表 = 这一组里所有视频（顺序不变）。
  2. 网页查看器里本来要挂 `VideoPlayer` 的地方（`MediaViewer` 的视频页、`ImageGallery` 混排里的视频页、工作台内嵌预览）：
     改挂 `NativeVideoCard`（海报 / 上次的画面 + 中间一颗播放钮 + 底下时间和进度线），点了才 `nvOpen`，从卡片里画面的矩形长出来。

## 网页 → 原生（`window.AndroidStore`）

| 方法 | 说明 |
|---|---|
| `nvVersion(): number` | 1。没有这个方法 = 旧 apk，照旧网页播放器 |
| `nvOpen(json): boolean` | 打开。返回 false = 没接（正在开 / 参数不对），网页照旧自己播 |
| `nvRect(id, json)` | 回复 `closing`：这一项此刻在页面上的卡片矩形（CSS px，视口坐标）`{x,y,w,h,r,fit}`；给 `'null'` = 没有卡片，原生原地淡出 |
| `nvReply(id, json)` | 回复 `act`：比如下载开始了 `{"act":"download","dl":"<任务 id>"}`；做不了 `{"act":"download","error":"…"}` |
| `nvClose(id)` | 网页要求关（页面要重载 / 退出登录）：原生直接收起，照常发 `closing` / `closed` |

`nvOpen` 的参数：

```ts
{
  id: string,                 // 这次交接的编号（网页起，例如 'nv' + Date.now().toString(36)），之后每个事件都带回来
  index: number,              // 先放哪一项
  items: [{
    key: string,              // 续播键（item.resumeKey || item.cacheKey || item.key）
    name: string,
    urls: string[],           // 原画地址（绝对 http(s)，带 token），[主线路, 备用线路(隧道)]；本地文件给空数组
    local?: string,           // 本地文件的 rel（saveTarget.rel），原生自己解析成 content://
    stream?: string[],        // 「流畅」转码流地址（绝对，不带 &t=，原生自己拼 &t=<秒>），[主, 备]
    probe?: string,           // 转码流探测地址（…&probe=1）→ {duration,width,height,vcodec,bitrate,hasAudio,hdr}
    poster?: string,          // 海报 / 缩略图（绝对地址）
    dur?: number, w?: number, h?: number, size?: number, mtime?: number,
    subs?: [{ label: string, url: string, lang?: string, mime: 'text/vtt' | 'application/x-subrip' }],
    acts?: ('download' | 'share' | 'openWith' | 'reveal')[],   // ⋮ 里这一项能做的文件操作（网页真能做的才给）
  }],
  t?: number,                 // items[index] 从第几秒开始（卡片上次停在哪）
  resume?: number,            // > 0 时出「从 x:xx 继续」（续播记录 ≥ 30 秒、t 为 0 时给）
  play?: boolean,             // 落地后自动播（默认 true）
  fs?: boolean,               // 点的是卡片上的全屏：落地后直接进全屏
  rate?: number, loop?: boolean, quality?: 'orig' | 'smooth',
  rect?: { x, y, w, h, r },   // 画面此刻所在的卡片矩形（CSS px，视口坐标）；没有 = 原地淡入
  fit?: 'cover' | 'contain',  // 画面怎么摆在 rect 里（缩略图多半是 cover 裁切）
  frame?: string,             // 当前帧 data:image/jpeg;base64（和 t 同一时刻；没有就用 poster）
  headers?: { [k: string]: string },   // 取流额外带的头（Authorization）
  lang?: 'zh' | 'en'
}
```

## 原生 → 网页（`window.dispatchEvent(new CustomEvent('bridge-nv', { detail }))`）

| type | detail | 网页要做的 |
|---|---|---|
| `open` | `{id, index, key}` | 盖上了（可以把查看器的屏幕常亮 / 媒体会话交出去） |
| `pos` | `{id, index, key, t, dur, playing}` | 播放中约每 5 秒、暂停时各一次：记续播位置 |
| `item` | `{id, index, key}` | 列表换到了另一项（播完下一个、通知栏下一个） |
| `closing` | `{id, index, key, t, dur, ended, frame}` | 开始收起：卡片当场换成 `frame`、进度停到 `t`；150 ms 内回 `nvRect` |
| `closed` | `{id, index, key, t, dur, ended}` | 收完了：记续播（`ended` 就清掉这一项的续播） |
| `act` | `{id, act, index, key}` | ⋮ 里点了文件操作；`reveal` 是先收起再发 |

续播记账照网页播放器：≥ 30 秒才记，播完清掉（`lib/avUtil.js` 的 `resumeStore`）。

## 实现时补上的细节（v1）

- `nvReply` 对每个 `act` 都回：download 回 `{act, dl}` 或 `{act, error}`；share / openWith / reveal 回 `{act, ok: true}` 或 `{act, error}`。
  `error` 是按当前界面语言写好的文字，原生在顶部提示胶囊里直接显示。
- `reveal` 只给手机本地文件：交给系统文件管理器打开所在文件夹（同网页 ⋮ 的「在文件管理器中显示」）。工作空间里的云端文件网页定位不过去，不给。
- 本地文件：`urls: []`、`local` 给 rel，不给 `poster` / `stream` / `probe` / `subs`（它们是 `/__localfile` 地址，原生取不到）；海报由原生按 rel 自己抽帧。
- `nvRect` 回的对象带 `fit`（缩略图 `cover`、卡片 `contain`）；缩略图圆角网页不知道，给 `r: 8`，卡片 `r: 0`；缩略图不在屏上回 `'null'`。
- 事件编号对不上：`closing` 照样回 `'null'`（免得原生白等）；`pos` / `closed` 不认编号也照记续播（页面重载后原生可能还开着）。
- 直接从列表点开的视频暂时不带字幕：字幕清单要先取一次媒体信息，等它会拖慢「从缩略图长出来」那一下；卡片路径（查看器里的视频页）预取过，带得上。
- 网页这边：`play` 恒为 true；卡片上没有全屏钮，所以 `fs`、`loop`、`quality` 不给。有交接在进行时 2 秒内的重复点击直接忽略。
- 原生打开期间 WebView 停稳后会被藏起来（不再出帧，省电）；收起一开始就放出来，`closing` 事件在那之后才发。

## 版本演进

加字段只加不改；要改语义就 `nvVersion` +1，网页按版本分支。
