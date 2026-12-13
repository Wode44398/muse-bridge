# brand-logos-extra 来源

各厂商官网（或其官方子站）上的官方矢量标，只取图形标（mark）。取自横版字标的，只截出字标左侧的图形部分、没有改动路径。
所有文件已用 svgo 去掉多余属性、精简小数位，viewBox 重新取成正方形让图形居中。
单色标一律 `#000`（生成器会换成 currentColor）；彩色标保留原色。2026-12-08 收集。

key | 厂商名 | 来源 URL | 单色/彩色 | 备注
--- | --- | --- | --- | ---
recursive | Recursive | https://recursive.com/ （页头内联 logo） | 单色 | 截字标左侧的六边形图形；原图是浅色 rgb(249,244,241)，在深色底页面上使用。官网域名 recursive.com（recursive.si 跳转过去）
ricursiveai | Ricursive Intelligence（ricursiveAI） | https://www.ricursive.com/ （页头内联 logo） | 单色 | 截字标左侧的圆形图形（后 4 段路径）
writer | WRITER | https://writer.com/wp-content/themes/writer-com-fse/assets/images/footer/footer-logo.svg | 单色 | 页脚 W 标，去掉了白色底圆；与官网 favicon（writer-w-logo-1.png）的 W 一致
nomic | Nomic AI | https://nomic.ai/favicon.svg | 单色 | 去掉白色方底和 favicon 专用的 0.85 加粗描边，只留 N 形
cartesia | Cartesia | https://cartesia.ai/ （页头内联、只有图形的那份 logo，viewBox 0 0 90 83） | 单色 | 官网用品牌绿 #309D4B 显示
eleutherai | EleutherAI | https://www.eleuther.ai/assets/eleutherai-logo.svg | 单色 | 截字标左侧的图形
sourceful | Sourceful | https://www.sourceful.com/ （页头内联 logo） | 单色 | 截字标左侧的圆形 S 标，原色 #222222。官网确认有 Riverflow
radixark | RadixArk | https://www.radixark.com/images/RadixArk-Wordmark-Full.svg | 单色 | 截字标左侧的火焰图形（前 2 段），品牌橙 #D55816。radixark.ai 跳到 radixark.com，官网确认有 DaisyRose
prismml | PrismML | https://cdn.prod.website-files.com/697a3312d33c2cc715ec3899/69961847735f3ec32aafc18e_prism-logo.svg （prismml.com 页头 img） | 单色 | 截字标左侧的三角图形（前 4 段），原色 #262C35
particleai | Particle AI | https://particle.ai/ （页头内联 logo） | 单色 | 截字标左侧的圆形图形（第 9 段起）；官网确认有 Particle-1
motif | Motif Technologies | https://motiftech.io/icon.svg | 单色 | 去掉了用 <style> 做的深浅色切换
elorian | Elorian | https://elorian.ai/assets/favicon.svg | 单色 | 去掉了用 <style> 设置 color 的深浅色切换，currentColor 改成 #000
twelvelabs | TwelveLabs | https://twelvelabs.io/favicon.svg | 单色 | 去掉了 <style> 深浅色切换；favicon 注释说明它就是 assets/icons/logo.svg 的 mark
nexagi | Nex AGI | https://nex-agi.cn/favicon.svg （nex.sii.edu.cn 同站） | 单色 | 原图是两块黑色 + 36 宽白描边做分隔；为了深浅底都能用，白描边改成遮罩挖空（遮罩里用 color 属性 + currentColor 取黑白，生成器会认成单色），形状不变
openbmb | OpenBMB | https://openbmb.cn/favicon.svg | 彩色 | #315EFE / #00D3ED
subquadratic | Subquadratic | https://subq.ai/favicon.svg （subquadratic.ai 跳转过去） | 彩色 | 五个色块
unbiased | Unbiased AI | https://unbiased.ai/assets/Favicons/favicon.svg | 彩色 | 两段橙色弧（#FF7764 / #FF563F）；站上另有带渐变方底的 favicon-filled.svg，没用。官网说明 Pareto 与 Unbiased Chat 已停服
moondream | Moondream | https://docs.moondream.ai/img/md_logo.svg | 彩色 | 官方文档站的彩色月亮脸；主站 safari-pinned-tab.svg 全黑叠在一起只剩圆盘，主站彩色 logo 只有 png
kt | KT | https://enterprise.kt.com/resource/images/gnb2/kt_logo.svg | 彩色 | 截字标里的「kt」+ 红色弧线（#031B4B / #EC193A），不含右边的 Enterprise 字样；kt.com 主站只有 favicon.ico
unisound | 云知声 Unisound | https://unisound.com/static/yunzhi/assets/logo.svg | 彩色 | 截横版 logo 的图形部分（三段渐变）；渐变原本靠 <style> 类和 xlink:href 继承，改成直接写在属性上。首页导航用的是另一版配色（青+藏青）的 png

## 未收

key | 厂商名 | 查过的来源 | 原因
--- | --- | --- | ---
thinkingmachines | Thinking Machines Lab | https://thinkingmachines.ai/ （首页、/inkling/）、/favicon.svg 等常见路径 | 页头 logo 是用字体排的文字「THINKING MACHINES」，favicon 和 apple-touch-icon 都是 png，没找到官方矢量
heygen | HeyGen | https://www.heygen.com/assets_2025_redesign/_next/static/immutable/media/HeyGen-orb.1s2ld9vxh5sjb.svg | 有官方矢量（四色宝石 orb），但原文件 46KB、几十层渐变叠加，svgo 一位小数后仍有 19.5KB，超过 8KB；页头 logo 是 png
mixedbread | Mixedbread | https://www.mixedbread.com/ （页头内联 svg，viewBox 0 0 2020 1130） | 有官方矢量（66 段、约 50 种颜色的彩色图形），原 39KB，取整数精度后仍有 10.3KB，超过 8KB；favicon 都是 png/ico
scaledown | ScaleDown | https://scaledown.ai/brand/scaledown_star_blue.svg、scaledown_lockup_blue.svg | 官方星形标由 803 个透明度各不相同的小圆点组成，47KB，没法压到 8KB 以内又不改图形；favicon 是 png
ornith | Ornith AI | https://ornith.ai/ （单页应用及其 JS 包） | 只有 favicon.ico；JS 包里的 svg 只有通用图标和装饰图，没有品牌标
- kt：藏青「kt」改为 currentColor（深色底也看得见），红弧保留原色 #EC193A。
