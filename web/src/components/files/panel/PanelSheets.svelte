<script>
  // 工作空间（手机 FilesPanel）的表单页：兜底预览、分享链接、压缩、发送给 AI、移动到 / 复制到、显示简介。
  // 底是 ios27/Sheet 的玻璃；里面的分组卡、行、按钮按这一页的墨色排（强调只有墨，不带哪一家分页的颜色）。
  // 改名和新建不在这里了：它们在列表里原地改（见 panelOps.startRename）。
  // 每张表单页外面包一层 .ov：由代码关掉的（点了确认、按了返回键）也播完退场再卸——退场期间给里面的表单页挂上它自己的收起类。
  // P 是外壳（FilesPanel.svelte）交出来的状态与动作视图；颜色令牌由外壳根上的 .wsk 给。
  import Sym from '../../ios27/Sym.svelte';
  import Sheet from '../../ios27/Sheet.svelte';
  import TextField from '../../ios27/TextField.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import Segmented from '../../ios27/Segmented.svelte';
  import { t, tc, tr } from '../../../lib/i18n.js';
  import { relTime } from '../../../lib/format.js';
  import { folderIcon } from '../../../lib/fileIcons.js';
  import { AI_NAMES, COMPRESS_FORMATS, COMPRESS_LEVELS, SHARE_TTLS } from '../../../lib/files-business.js';
  import { fmtSize, kindOf } from '../../../lib/files/common.js';
  import M from '../../../lib/files/wsMotion.js';
  import { AI_IC, STUDIO_TILE, fileIcon, fmtFull, ln, locGlyph, locLabel, typeLabel } from './panelLook.js';

  const { P } = $props();

  function leave(node) {
    const sh = node.querySelector('.sh-root');
    // 自己已经在收了（点了关闭钮 / 往下拖走）：不用再等一遍
    if (M.reduced || !sh || sh.classList.contains('leaving')) return { duration: 0 };
    sh.classList.add('leaving'); node.classList.add('ov-leaving');
    return { duration: 260 };
  }
  // 分享的是哪些：一项写名字，多项写「n 项」
  const shareCap = (d) => (d.items?.length > 1 ? t('{n} 项', { n: d.items.length }) : d.item.name);
</script>

  <!-- 文件预览（只给接不住的类型兜底：压缩包等） -->
  {#if P.preview}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet title={P.preview.name} closeLabel={t('关闭')} onclose={() => (P.preview = null)}>
        <div class="pv-other">
          <div class="big">{@html fileIcon(P.preview.name, { size: 96 })}</div>
          <p>{t('该类型暂不支持内嵌预览')}</p>
          {#if !P.isLocal && !P.desktopExtra && kindOf(P.preview.name) === 'zip' && !P.readonly}<button class="k-btn prom" disabled={P.extracting} onclick={() => { const n = P.preview.name; P.preview = null; P.doExtract({ name: n }); }}>{P.extracting ? t('解压中…') : t('解压到当前文件夹')}</button>{/if}
          {#if P.desktopNative}<button class="k-btn prom" onclick={() => { const it = { name: P.preview.name, rel: P.preview.rel }; P.preview = null; P.doDesktopOpen(it); }}>{t('用默认应用打开')}</button>{/if}
          {#if !P.isLocal}<button class="k-btn" onclick={() => P.download(P.preview.rel)}>{P.desktopNative ? t('另存为…') : t('下载文件')}</button>{/if}
        </div>
      </Sheet>
    </div>
  {/if}

  <!-- 分享链接：设置（密码开关 + 过期时间）→ 结果（链接 + 复制） -->
  {#if P.shareDlg}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      {#if !P.shareDlg.result}
        <Sheet title={tc('files', '分享链接')} closeLabel={t('取消')} confirmLabel={P.shareDlg.busy ? t('创建中…') : t('创建链接')}
          confirmDisabled={P.shareDlg.busy} onclose={() => { if (!P.shareDlg?.busy) P.shareDlg = null; }} onconfirm={P.doShareLink}>
          <p class="k-cap">{#if P.shareDlg.item.isDir && !(P.shareDlg.items?.length > 1)}<span class="k-cap-ic">{@html folderIcon({ size: 18 })}</span>{/if}{shareCap(P.shareDlg)}</p>
          <div class="k-card">
            <div class="k-row">
              <span class="k-tx">{t('启用分享密码')}</span>
              <Toggle checked={P.shareDlg.pwOn} onchange={() => (P.shareDlg.pwOn = !P.shareDlg.pwOn)} label={t('启用分享密码')} />
            </div>
          </div>
          {#if P.shareDlg.pwOn}
            <div class="k-gap"><TextField bind:value={P.shareDlg.password} placeholder={t('设置分享密码')} maxlength="64" onkeydown={(e) => e.key === 'Enter' && P.doShareLink()} autocapitalize="off" autocorrect="off" spellcheck="false" /></div>
          {/if}
          <h4 class="k-head">{t('过期时间')}</h4>
          <Segmented options={SHARE_TTLS.map((x) => ({ value: x.h, label: tr(x.lb) }))} value={P.shareDlg.ttl} onchange={(v) => (P.shareDlg.ttl = v)} label={t('过期时间')} />
          <div class="pk-foot">
            <button class="k-btn prom wide" disabled={P.shareDlg.busy} onclick={P.doShareLink}>{P.shareDlg.busy ? t('创建中…') : t('创建链接')}</button>
          </div>
        </Sheet>
      {:else}
        <Sheet title={t('链接已创建')} closeLabel={t('完成')} confirmLabel={t('复制链接')} onclose={() => (P.shareDlg = null)} onconfirm={P.copyShare}>
          <p class="k-cap">{shareCap(P.shareDlg)}</p>
          <button class="k-card k-url" onclick={P.copyShare}>{P.shareDlg.result.url}</button>
          <p class="k-foot">
            {t('{time} 过期', { time: P.fmtExpire(P.shareDlg.result.expiresAt) })}
            {#if P.shareDlg.result.pw}<br />{t('访问密码')} <b class="sel-text">{P.shareDlg.result.pw}</b>{t('（复制时一并带上）')}{/if}
          </p>
          <div class="pk-foot">
            <button class="k-btn prom wide" onclick={P.copyShare}>{t('复制链接')}</button>
          </div>
        </Sheet>
      {/if}
    </div>
  {/if}

  <!-- 压缩选项：名称 + 格式 + 级别。压缩期间可直接关掉，服务端照常压完 -->
  {#if P.zipDlg}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet title={t('压缩')} closeLabel={P.zipDlg.busy ? t('后台继续') : t('取消')} confirmLabel={P.zipDlg.busy ? t('正在压缩…') : t('压缩')}
        confirmDisabled={P.zipDlg.busy || !P.zipDlg.name.trim()} onclose={P.closeZipDlg} onconfirm={P.runZipDlg}>
        <p class="k-cap">{#if P.zipDlg.isDir}<span class="k-cap-ic">{@html folderIcon({ size: 18 })}</span>{/if}{P.zipDlg.sub}</p>
        <h4 class="k-head">{t('存档名称')}</h4>
        <div class="k-gap zp-name">
          <TextField bind:value={P.zipDlg.name} placeholder={t('存档名称')} disabled={P.zipDlg.busy} onkeydown={(e) => e.key === 'Enter' && P.runZipDlg()} autocapitalize="off" autocorrect="off" spellcheck="false" />
          <span class="zp-ext">{COMPRESS_FORMATS.find((f) => f.value === P.zipDlg.format)?.ext}</span>
        </div>
        <h4 class="k-head">{t('格式')}</h4>
        <Segmented options={COMPRESS_FORMATS.filter((f) => P.zipDlg.formats.includes(f.value)).map((f) => ({ value: f.value, label: f.label }))}
          value={P.zipDlg.format} disabled={P.zipDlg.busy} onchange={(v) => (P.zipDlg.format = v)} label={t('格式')} />
        <h4 class="k-head zp-gap">{t('压缩级别')}</h4>
        <Segmented options={COMPRESS_LEVELS.map((x) => ({ value: x.value, label: tr(x.lb) }))}
          value={P.zipDlg.level} disabled={P.zipDlg.busy} onchange={(v) => (P.zipDlg.level = v)} label={t('压缩级别')} />
        <p class="k-foot">{P.zipDlg.note || t('存档放在同一个文件夹里，重名自动编号')}</p>
      </Sheet>
    </div>
  {/if}

  <!-- 「发送给 AI」目标选择：分组列表；子层（Media Studio / 视频素材位 / 选择对话）左钮换成返回 -->
  {#snippet aiOpt(onclick, bg, icon, img, label, sub, chev)}
    <button class="k-row k-btnrow" {onclick}>
      <span class="k-tile" class:dark={!!bg} style:background={bg || null}>{#if img}<img src={img} alt="" />{:else}{@html icon}{/if}</span>
      <span class="k-tx">{label}<small>{sub}</small></span>
      {#if chev}<Sym name="chevron.right" weight={600} size={15} class="k-chev" />{/if}
    </button>
  {/snippet}
  {#if P.ai.item}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet closeLabel={t('取消')} backLabel={t('返回')}
        title={P.ai.view === 'root' ? (P.ai.more.length ? t('发送 {n} 项给', { n: P.ai.more.length + 1 }) : t('发送「{name}」给', { name: P.ai.item.name }))
          : P.ai.view === 'studio' ? t('发送「{name}」到 Media Studio', { name: P.ai.item.name })
          : P.ai.view === 'video' ? t('视频 · 这张图用作')
          : t('发送到 {name} · 选择对话', { name: AI_NAMES[P.ai.chat?.target] || '' })}
        onback={P.ai.view === 'root' ? null : P.ai.view === 'chat' ? P.ai.chatBack : P.ai.view === 'video' ? () => (P.ai.view = 'studio') : () => (P.ai.view = 'root')}
        onclose={() => { P.ai.item = null; P.ai.view = 'root'; }}>
        {#if P.ai.view === 'root'}
          <div class="k-card">
            {#if P.ai.caps.claude}{@render aiOpt(() => P.ai.pick('claude'), '#1d1b18', AI_IC.claude, '', 'Claude', t('当附件向 Claude 提问'), true)}{/if}
            {#if P.ai.caps.agy}{@render aiOpt(() => P.ai.pick('agy'), '#101829', '', P.BASE + 'assets/icons/antigravity.svg', 'Antigravity', t('当附件向 Antigravity 提问'), true)}{/if}
            {#if P.ai.caps.studio && !P.ai.more.length}{@render aiOpt(() => (P.ai.view = 'studio'), STUDIO_TILE, '', P.BASE + 'assets/icons/studio-light.svg', 'Media Studio', t('生成图像 / 视频 / 配音 / 音乐'), true)}{/if}
          </div>
        {:else if P.ai.view === 'studio'}
          {#if P.ai.caps.video || P.ai.caps.image || P.ai.caps.audio || P.ai.caps.music}
            <div class="k-card">
              {#if P.ai.caps.video}{@render aiOpt(() => (P.ai.caps.mode === 'image' ? (P.ai.view = 'video') : P.ai.pick('video')), '', AI_IC.video, '', t('视频'), P.ai.caps.mode === 'image' ? t('选首帧 / 尾帧 / 参考图') : t('作为提示词'), P.ai.caps.mode === 'image')}{/if}
              {#if P.ai.caps.image}{@render aiOpt(() => P.ai.pick('image'), '', AI_IC.image, '', t('图像'), P.ai.caps.mode === 'image' ? t('作为改图素材') : t('作为提示词'), false)}{/if}
              {#if P.ai.caps.audio}{@render aiOpt(() => P.ai.pick('audio'), '', AI_IC.audio, '', t('配音'), t('作为朗读文本'), false)}{/if}
              {#if P.ai.caps.music}{@render aiOpt(() => P.ai.pick('music'), '', AI_IC.music, '', t('音乐'), t('作为描述'), false)}{/if}
            </div>
          {/if}
        {:else if P.ai.view === 'video'}
          <div class="k-card">
            {@render aiOpt(() => P.ai.pickVideoSlot('first'), '', AI_IC.first, '', t('首帧素材'), t('视频从这张图开始'), false)}
            {@render aiOpt(() => P.ai.pickVideoSlot('last'), '', AI_IC.last, '', t('尾帧素材'), t('视频结束于这张图'), false)}
            {@render aiOpt(() => P.ai.pickVideoSlot('ref'), '', AI_IC.ref, '', t('参考图'), t('带入主体 / 风格'), false)}
          </div>
        {:else if P.ai.view === 'chat' && P.ai.chat}
          <label class="k-search">{@html ln('search', 18)}<input type="search" placeholder={t('搜索对话')} bind:value={P.ai.chat.q} /></label>
          <div class="k-card">
            {@render aiOpt(() => P.ai.pickChat('new'), '', AI_IC.plus, '', t('新对话'), t('开一个新对话，附件挂进输入栏'), false)}
          </div>
          <div class="k-card">
            {#each P.ai.filtered as s (s.id)}
              <button class="k-row k-btnrow k-chat" onclick={() => P.ai.pickChat(s.id)}>
                {#if P.ai.chat.target === 'claude' || P.ai.chat.target === 'agy'}<span class="ai-chat-dot {s.thinking ? 'work' : s.pending ? 'ask' : ''}"></span>{/if}
                <span class="k-tx k-one">{P.ai.chatTitle(s)}</span>
                {#if s.id === P.ai.cur}<span class="ai-chat-cur">{t('当前')}</span>{/if}
                {#if s.mtime}<span class="k-val">{relTime(s.mtime)}</span>{/if}
              </button>
            {:else}
              <div class="k-row k-empty">{P.ai.chat.loading ? t('加载中…') : P.ai.chat.q ? t('没有匹配的对话') : t('还没有历史对话')}</div>
            {/each}
          </div>
        {/if}
      </Sheet>
    </div>
  {/if}

  <!-- 移动到 / 复制到 目录选择器；✓ 与底部大按钮是同一件事——放到当前浏览的这一层 -->
  {#if P.picker}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet title={P.picker.mode === 'move' ? t('移动 {n} 项到…', { n: P.picker.names.length }) : t('复制 {n} 项到…', { n: P.picker.names.length })}
        closeLabel={t('取消')} confirmLabel={P.pickerBtnLabel} confirmDisabled={P.isLocal && P.multiRoot && !P.picker.path}
        onclose={() => (P.picker = null)} onconfirm={P.pickerConfirm}>
        <div class="pk-crumb">
          <button class:cur={!P.picker.path} onclick={() => P.pickerLoad('')}>{P.isLocal ? t('这台手机') : (P.picker.rootLabel || t('工作空间'))}</button>
          {#each P.picker.path.split('/').filter(Boolean) as s, i}<span class="pk-sep">{@html ln('chev', 12, 2)}</span><button class:cur={i === P.picker.path.split('/').filter(Boolean).length - 1} onclick={() => P.pickerCrumb(i)}>{P.segLabel(s, i)}</button>{/each}
        </div>
        {#if P.showCloudLocs && !P.isLocal && !P.picker.path}
          <!-- 目标也可以在别的电脑位置：跨根的移动 / 复制由服务端一次做完 -->
          <div class="pk-locs">
            {#each P.cloudLocs as loc (loc.id)}
              <button class="pk-loc" class:on={P.locRoot(loc) === P.picker.root} onclick={() => P.pickerSetLoc(loc)}>{@html locGlyph(loc, 17)}<span>{loc.id === 'ws' ? t('工作空间') : locLabel(loc)}</span></button>
            {/each}
          </div>
        {/if}
        {#if P.picker.loading}<div class="pk-empty">{t('加载中…')}</div>
        {:else if !P.picker.items.length}<div class="pk-empty">{t('这里没有子文件夹')}<br /><small>{P.isLocal && P.multiRoot && !P.picker.path ? t('还没有已授权的本地位置') : t('可直接放到当前位置')}</small></div>
        {:else}
          <div class="k-card">
            {#each P.picker.items as f (f.name)}
              <button class="k-row k-btnrow" onclick={() => P.pickerEnter(f.name)}>
                <span class="pk-fico">{@html folderIcon({ size: 30 })}</span>
                <span class="k-tx k-one">{f.label || f.name}</span>
                <Sym name="chevron.right" weight={600} size={15} class="k-chev" />
              </button>
            {/each}
          </div>
        {/if}
        <div class="pk-foot">
          <button class="k-btn prom wide" disabled={P.isLocal && P.multiRoot && !P.picker.path} onclick={P.pickerConfirm}>{P.pickerBtnLabel}</button>
        </div>
      </Sheet>
    </div>
  {/if}

  <!-- 选择器：新建并直接选为工作空间 -->
  {#if P.createPickDlg}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet title={t('新建并选为工作空间')} closeLabel={t('取消')} confirmLabel={P.createPickDlg.busy ? t('创建中…') : t('创建并选定')}
        confirmDisabled={P.createPickDlg.busy || !P.createPickDlg.name.trim()}
        onclose={() => { if (!P.createPickDlg?.busy) P.createPickDlg = null; }} onconfirm={P.runCreatePickDlg}>
        {#if P.createPickDlg.parentAbs}<p class="k-cap k-mono">{P.createPickDlg.parentAbs}</p>{/if}
        <h4 class="k-head">{t('文件夹名称')}</h4>
        <div class="k-gap">
          <TextField bind:value={P.createPickDlg.name} placeholder={t('输入新文件夹名称')} disabled={P.createPickDlg.busy}
            onkeydown={(e) => e.key === 'Enter' && P.runCreatePickDlg()} autocapitalize="off" autocorrect="off" spellcheck="false" />
        </div>
        {#if P.createPickDlg.err}<p class="k-foot k-err">{P.createPickDlg.err}</p>{/if}
        <div class="pk-foot">
          <button class="k-btn prom wide" disabled={P.createPickDlg.busy || !P.createPickDlg.name.trim()} onclick={P.runCreatePickDlg}>
            {P.createPickDlg.busy ? t('创建中…') : t('创建并选定')}
          </button>
        </div>
      </Sheet>
    </div>
  {/if}

  <!-- 选择器：直达路径 -->
  {#if P.gotoDlg}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet title={t('直达路径')} closeLabel={t('取消')} confirmLabel={P.gotoDlg.busy ? t('跳转中…') : t('前往')}
        confirmDisabled={P.gotoDlg.busy || !P.gotoDlg.value.trim()}
        onclose={() => { if (!P.gotoDlg?.busy) P.gotoDlg = null; }} onconfirm={P.runGotoDlg}>
        <h4 class="k-head">{t('完整路径或当前位置内的子路径')}</h4>
        <div class="k-gap">
          <TextField bind:value={P.gotoDlg.value} placeholder={P.gotoDlg.placeholder || ''} disabled={P.gotoDlg.busy}
            onkeydown={(e) => e.key === 'Enter' && P.runGotoDlg()} autocapitalize="off" autocorrect="off" spellcheck="false" />
        </div>
        {#if P.gotoDlg.err}<p class="k-foot k-err">{P.gotoDlg.err}</p>
        {:else}<p class="k-foot">{t('仅可前往当前账号已授权的位置内的文件夹')}</p>{/if}
        <div class="pk-foot">
          <button class="k-btn prom wide" disabled={P.gotoDlg.busy || !P.gotoDlg.value.trim()} onclick={P.runGotoDlg}>
            {P.gotoDlg.busy ? t('跳转中…') : t('前往')}
          </button>
        </div>
      </Sheet>
    </div>
  {/if}

  <!-- 显示简介：分组卡（左标签右值） -->
  {#if P.infoItem}
    <div class="ov" out:leave onoutrostart={() => P.ovLeave(1)} onoutroend={() => P.ovLeave(-1)}>
      <Sheet title={t('显示简介')} closeLabel={t('完成')} onclose={() => (P.infoItem = null)}>
        <div class="info-top">
          <span class="info-ico">{@html P.infoItem.isDir ? P.dirIc(P.infoItem, 72) : fileIcon(P.infoItem.name, { size: 72 })}</span>
          <div class="info-name">{P.infoItem.name}</div>
        </div>
        <div class="k-card">
          <div class="k-row"><span class="k-tx">{t('种类')}</span><span class="k-val">{typeLabel(P.infoItem)}</span></div>
          <div class="k-row"><span class="k-tx">{t('大小')}</span><span class="k-val">{P.infoItem.isDir ? t('文件夹') : fmtSize(P.infoItem.size)}</span></div>
          <div class="k-row"><span class="k-tx">{t('修改时间')}</span><span class="k-val">{fmtFull(P.infoItem.mtime)}</span></div>
          <div class="k-row top"><span class="k-tx">{t('位置')}</span><span class="k-val wrap selectable">{P.infoLocation}</span></div>
          {#if P.infoItem.loading}<div class="k-row"><span class="k-tx">{t('Windows 属性')}</span><span class="k-val">{t('读取中…')}</span></div>{/if}
          {#if P.infoItem.absolutePath}<div class="k-row top"><span class="k-tx">{t('完整路径')}</span><span class="k-val wrap selectable">{P.infoItem.absolutePath}</span></div>{/if}
          {#if P.infoItem.linkType}<div class="k-row top"><span class="k-tx">{t('链接')}</span><span class="k-val wrap selectable">{P.infoItem.linkType}{P.infoItem.linkTarget ? ` → ${P.infoItem.linkTarget}` : ''}</span></div>{/if}
          {#if P.infoItem.absolutePath}<div class="k-row"><span class="k-tx">{t('访问')}</span><span class="k-val">{P.infoItem.readable ? t('可读') : t('不可读')} · {P.infoItem.writable ? t('可写') : t('只读')}{P.infoItem.longPath ? ' · ' + t('长路径') : ''}</span></div>{/if}
          {#if P.infoItem.inspectError}<div class="k-row top"><span class="k-tx">{t('Windows 属性')}</span><span class="k-val wrap">{P.infoItem.inspectError}</span></div>{/if}
        </div>
        {#if P.infoItem.acl}<h4 class="k-head">ACL</h4><pre class="k-acl">{P.infoItem.acl}</pre>{/if}
      </Sheet>
    </div>
  {/if}

<style>
  /* 退场期间的包裹层：不占版面、不建层叠上下文（里面的表单页是 fixed 的） */
  .ov { position: absolute; left: 0; top: 0; width: 0; height: 0; }
  /* —— 表单页里的内容件：分组卡、行、标题、脚注、按钮（墨与象牙：卡是纸，强调只有墨）—— */
  .k-card { display: block; width: 100%; margin: 0 0 14px; background: var(--card); border-radius: 22px; box-shadow: var(--e1); overflow: hidden; border: 0; padding: 0; font: inherit; color: inherit; text-align: left; }
  .k-row { position: relative; display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px; padding: 10px 16px; border: 0; background: none; font: inherit; color: inherit; text-align: left; }
  .k-row.top { align-items: flex-start; }
  .k-row + .k-row::before { content: ''; position: absolute; left: 16px; right: 0; top: 0; height: .5px; background: var(--sep); }
  .k-btnrow { cursor: pointer; -webkit-tap-highlight-color: transparent; transition: background .12s; }
  .k-btnrow:active { background: var(--press); }
  .k-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; font-size: 16px; line-height: 21px; letter-spacing: -.2px; }
  .k-tx small { font-size: 13px; line-height: 18px; letter-spacing: 0; color: var(--tx2); }
  .k-tx small:lang(en) { white-space: normal; }
  .k-one { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .k-val { flex: none; max-width: 60%; font-size: 15px; line-height: 21px; color: var(--tx2); text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .k-val.wrap { flex: 1; max-width: none; white-space: normal; word-break: break-all; }
  .k-val.selectable { user-select: text; -webkit-user-select: text; }
  .k-row :global(.k-chev) { color: var(--tx3); flex: none; }
  /* 目标的小方块：中性底 + 墨线字形；有自己应用图标的（深底）用图 */
  .k-tile { flex: none; width: 30px; height: 30px; border-radius: 9px; display: flex; align-items: center; justify-content: center; background: var(--fill); color: var(--tx); overflow: hidden; }
  .k-tile.dark { color: #f3eee4; }
  .k-tile img { width: 22px; height: 22px; object-fit: contain; }
  .k-tile :global(svg) { width: 19px; height: 19px; }
  .k-head { margin: 4px 0 8px; padding: 0 16px; font-size: 13px; line-height: 18px; font-weight: 600; letter-spacing: .2px; color: var(--tx2); }
  .k-cap { margin: 0 0 14px; padding: 0 16px; display: flex; align-items: center; gap: 6px; justify-content: center; font-size: 14px; line-height: 20px; color: var(--tx2); word-break: break-all; text-align: center; }
  .k-cap.k-mono { font-family: var(--ws-mono); font-size: 12px; }
  .k-cap-ic { display: inline-flex; flex: none; }
  .k-foot { margin: 0 0 16px; padding: 8px 16px 0; font-size: 12.5px; line-height: 18px; color: var(--tx2); text-align: center; }
  .k-foot.k-err { color: var(--red); }
  .k-foot b { color: var(--tx); user-select: text; -webkit-user-select: text; }
  .k-gap { margin: -4px 0 14px; }
  .zp-name { display: flex; align-items: center; gap: 8px; }
  .zp-name > :global(:first-child) { flex: 1; min-width: 0; }
  .zp-ext { flex: none; font-size: 14px; color: var(--tx2); font-family: var(--ws-mono); }
  .zp-gap { margin-top: 18px; }
  .k-url { padding: 14px 16px; font-size: 13.5px; line-height: 20px; font-family: var(--ws-mono); color: var(--tx); word-break: break-all; cursor: pointer; user-select: text; -webkit-user-select: text; }
  .k-acl { margin: 0 0 16px; padding: 12px 14px; max-height: 140px; overflow: auto; border-radius: 16px; background: var(--card); color: var(--tx2); user-select: text; -webkit-user-select: text; white-space: pre-wrap; word-break: break-all; font: 12px/1.4 var(--ws-mono); }
  .k-empty { justify-content: center; color: var(--tx2); font-size: 14px; }
  .k-chat { gap: 10px; }
  .k-search { display: flex; align-items: center; gap: 8px; height: 44px; margin: 0 0 14px; padding: 0 14px; border-radius: 22px; background: var(--fill); color: var(--tx2); }
  .k-search input { flex: 1; min-width: 0; border: none; background: none; outline: none; font: inherit; font-size: 16px; color: var(--tx); user-select: text; -webkit-user-select: text; }
  .k-search input::placeholder { color: var(--tx3); }
  .k-search input::-webkit-search-cancel-button { display: none; }
  /* 大按钮：48 高胶囊；主按钮是实心墨色，其余是浅底墨字 */
  .k-btn { height: 48px; padding: 0 26px; border: none; border-radius: 24px; background: var(--fill2); color: var(--tx); font: inherit; font-size: 15.5px; font-weight: 600; cursor: pointer;
    -webkit-tap-highlight-color: transparent; transition: transform 160ms cubic-bezier(.2,0,0,1), opacity 160ms linear; }
  .k-btn.prom { background: var(--accent); color: var(--on-accent); }
  .k-btn.wide { width: 100%; }
  .k-btn:active:not(:disabled) { transform: scale(.97); opacity: .86; }
  .k-btn:disabled { opacity: .35; cursor: default; }

  /* 文件预览 */
  .pv-other { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 26px 8px 16px; }
  .pv-other .big { display: flex; }
  .pv-other p { margin: 0 0 4px; color: var(--tx2); font-size: 14px; }

  /* 移动到 / 复制到 */
  .pk-crumb { display: flex; align-items: center; flex-wrap: wrap; gap: 3px; padding: 0 16px 12px; }
  .pk-crumb button { background: none; border: none; padding: 0; font: inherit; font-size: 14px; line-height: 20px; color: var(--tx2); cursor: pointer; }
  .pk-crumb button.cur { color: var(--tx); font-weight: 600; }
  .pk-sep { display: inline-flex; color: var(--tx4); }
  .pk-locs { display: flex; gap: 8px; overflow-x: auto; padding: 0 0 12px; scrollbar-width: none; }
  .pk-locs::-webkit-scrollbar { display: none; }
  .pk-loc { flex: none; height: 34px; max-width: 220px; display: inline-flex; align-items: center; gap: 6px; padding: 0 13px 0 10px; border: 0; border-radius: 999px; background: var(--fill); color: var(--tx); font: inherit; font-size: 14px; font-weight: 500; white-space: nowrap; cursor: pointer; }
  .pk-loc > span { overflow: hidden; text-overflow: ellipsis; }
  .pk-loc.on { background: var(--accent); color: var(--on-accent); }
  .pk-loc.on :global(svg.fi .i), .pk-loc.on :global(svg.fi .i2) { stroke: var(--on-accent); }
  .pk-fico { display: inline-flex; flex: none; }
  .pk-empty { padding: 36px 16px 30px; text-align: center; color: var(--tx2); font-size: 14px; line-height: 22px; }
  .pk-empty small { color: var(--tx3); font-size: 12.5px; }
  /* 底部的大按钮钉在表单页正文底：目录再长也不用划到底才点得到 */
  .pk-foot { position: sticky; bottom: 0; margin: 0 -16px; padding: 10px 16px 2px; }

  /* 显示简介 */
  .info-top { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 0 0 18px; }
  .info-ico { display: flex; }
  .info-name { font-size: 16px; line-height: 22px; font-weight: 600; text-align: center; word-break: break-all; padding: 0 12px; user-select: text; -webkit-user-select: text; }

  /* 「选择对话」里的状态点与「当前」徽标 */
  .ai-chat-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--tx4); }
  .ai-chat-dot.work { background: var(--tx); animation: aidot 1.2s ease-in-out infinite; }
  .ai-chat-dot.ask { background: var(--warn); animation: aidot 1.2s ease-in-out infinite; }
  @keyframes aidot { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
  .ai-chat-cur { font-size: 12px; line-height: 16px; color: var(--tx2); background: var(--fill); border-radius: 6px; padding: 2px 7px; flex: none; }
</style>
