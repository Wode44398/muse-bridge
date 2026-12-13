<script>
  // 工作空间 · 桌面版（FilesDesktop）的对话框：简介、分享链接、压缩选项、发送给 AI。玻璃底加高光边；进场带一点回弹，退场短。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import { tick } from 'svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import { relTime } from '../../../lib/format.js';
  import { AI_NAMES, COMPRESS_FORMATS, COMPRESS_LEVELS, SHARE_TTLS, shareClipboardText } from '../../../lib/files-business.js';
  import { nativeWorkspaceReveal } from '../../../lib/nativeDesktop.js';
  import { liquidPress } from '../../../lib/liquid/press.js';
  import { t, tr } from '../../../lib/i18n.js';
  import { fmtSize } from '../../../lib/files/common.js';
  import { fileIconHtml, fmtFull, folderIconHtml, joinPath, ln, typeLabel } from './fdLook.js';
  import { boxFlip, fade, pop, popOut } from './fdMotion.js';

  const { P } = $props();
  const stop = (e) => e.stopPropagation();
  const autofocus = (node) => { queueMicrotask(() => { try { node.focus({ preventScroll: true }); } catch {} }); };
  // 发到 Media Studio 的那几项：字形都是墨线，不各带一种颜色
  const AI_GLYPH = {
    claude: '<path d="M12 3.5l2.2 6.3 6.3 2.2-6.3 2.2L12 20.5l-2.2-6.3-6.3-2.2 6.3-2.2z"/>',
    video: '<rect x="3.5" y="5.25" width="17" height="13.5" rx="2.8"/><path d="M10.2 9.3v5.4l4.5-2.7z" fill="currentColor" stroke="none"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="2.6"/><path d="M3.9 15.7l4.3-4.1a1.5 1.5 0 0 1 2.1 0l6.2 6.1"/><circle cx="15.6" cy="9.6" r="1.7"/>',
    audio: '<path d="M4.5 10v4M8.25 7v10M12 4.5v15M15.75 8.25v7.5M19.5 10.5v3"/>',
    music: '<path d="M9 17.5V6.6l10-2.1v10.9"/><circle cx="6.8" cy="17.5" r="2.2"/><circle cx="16.8" cy="15.4" r="2.2"/>',
    first: '<rect x="3.5" y="5.25" width="17" height="13.5" rx="2.8"/><path d="M7.5 5.6v12.8" stroke-width="2.4"/>',
    last: '<rect x="3.5" y="5.25" width="17" height="13.5" rx="2.8"/><path d="M16.5 5.6v12.8" stroke-width="2.4"/>',
    ref: '<circle cx="12" cy="12" r="8.25"/><path d="M12 8.5v7M8.5 12h7"/>',
    plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  };
  const glyph = (k) => `<svg class="ln" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">${AI_GLYPH[k] || ''}</svg>`;
  const chev = ln('chev', 15, 1.8);
  let pwInput = $state();
  function togglePw() {
    const d = P.shareDlg;
    d.pwOn = !d.pwOn;
    if (d.pwOn) tick().then(() => pwInput?.focus({ preventScroll: true }));
  }
</script>

{#snippet subline(item)}
  <p class="fd-dlg-sub">{#if item.isDir}{@html folderIconHtml(item.name, 18)}{:else}{@html fileIconHtml(item.name, 18)}{/if}<span>{item.name}</span></p>
{/snippet}

<!-- 选择器：新建并直接选为工作空间 -->
{#if P.createPickDlg}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="fd-dlg-mask" onclick={() => { if (!P.createPickDlg.busy) P.createPickDlg = null; }} role="presentation" transition:fade={{ duration: 160 }}>
    <div class="fd-dlg" onclick={stop} role="presentation" in:pop out:popOut>
      <div class="fd-dlg-in">
        <h3>{t('新建并选为工作空间')}</h3>
        {#if P.createPickDlg.parentLabel}<p class="fd-dlg-sub fd-mono-sub"><span>{P.createPickDlg.parentLabel}</span></p>{/if}
        <input class="fd-dlg-input" use:autofocus bind:value={P.createPickDlg.name} placeholder={t('输入新文件夹名称')} disabled={P.createPickDlg.busy}
          spellcheck="false" autocomplete="off"
          onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') P.runCreatePick(); else if (e.key === 'Escape' && !P.createPickDlg.busy) P.createPickDlg = null; }} />
        {#if P.createPickDlg.err}<p class="fd-sh-meta fd-err">{P.createPickDlg.err}</p>{/if}
        <div class="fd-dlg-btns">
          <button type="button" class="fd-b" use:liquidPress disabled={P.createPickDlg.busy} onclick={() => (P.createPickDlg = null)}>{t('取消')}</button>
          <button type="button" class="fd-b go" use:liquidPress disabled={P.createPickDlg.busy || !P.createPickDlg.name.trim()} onclick={P.runCreatePick}>
            {P.createPickDlg.busy ? t('创建中…') : t('创建并选定')}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<!-- 简介 -->
{#if P.infoDlg}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="fd-dlg-mask" onclick={() => (P.infoDlg = null)} role="presentation" transition:fade={{ duration: 160 }}>
    <div class="fd-dlg info" onclick={stop} role="presentation" in:pop out:popOut use:boxFlip>
      <div class="fd-dlg-in">
        <div class="fd-info-top">
          {#if P.infoDlg.isDir}{@html folderIconHtml(P.infoDlg.name, 64)}{:else}{@html fileIconHtml(P.infoDlg.name, 64)}{/if}
          <div class="fd-info-name">{P.infoDlg.name}</div>
        </div>
        <div class="fd-info-rows">
          <div class="fd-ir"><span>{t('种类')}</span><b>{typeLabel(P.infoDlg)}</b></div>
          <div class="fd-ir"><span>{t('大小')}</span><b>{P.infoDlg.isDir ? P.dirInfoLabel(P.infoDlg) : fmtSize(P.infoDlg.size)}</b></div>
          <div class="fd-ir"><span>{t('修改时间')}</span><b>{fmtFull(P.infoDlg.mtime)}</b></div>
          <div class="fd-ir"><span>{t('位置')}</span><b class="fd-sel-text">{P.absOk ? joinPath(P.curLoc.abs, P.infoDlg.dir || '') : P.rootLabel + (P.infoDlg.dir ? ' / ' + P.infoDlg.dir.split('/').join(' / ') : '')}</b></div>
          {#if P.infoDlg.loading}<div class="fd-ir"><span>{t('Windows 属性')}</span><b>{t('读取中…')}</b></div>{/if}
          {#if P.infoDlg.absolutePath}
            <div class="fd-ir"><span>{t('完整路径')}</span><b class="link" title={t('点击复制')} role="button" tabindex="0" onclick={() => P.copyText(P.infoDlg.absolutePath, t('已复制路径'))} onkeydown={(e) => e.key === 'Enter' && P.copyText(P.infoDlg.absolutePath, t('已复制路径'))}>{P.infoDlg.absolutePath}</b></div>
            <div class="fd-ir"><span>{t('访问')}</span><b>{P.infoDlg.readable ? t('可读') : t('不可读')} · {P.infoDlg.writable ? t('可写') : t('只读')}{P.infoDlg.longPath ? ' · ' + t('长路径') : ''}</b></div>
          {/if}
          {#if P.infoDlg.linkType}<div class="fd-ir"><span>{t('链接')}</span><b class="fd-sel-text">{P.infoDlg.linkType}{P.infoDlg.linkTarget ? ` → ${P.infoDlg.linkTarget}` : ''}</b></div>{/if}
          {#if P.infoDlg.acl}<div class="fd-ir acl"><span>ACL</span><pre>{P.infoDlg.acl}</pre></div>{/if}
          {#if P.infoDlg.inspectError}<div class="fd-ir"><span>{t('Windows 属性')}</span><b class="fd-sel-text">{tr(P.infoDlg.inspectError)}</b></div>{/if}
        </div>
        <div class="fd-dlg-btns">
          {#if P.nativeFs}<button type="button" class="fd-b" use:liquidPress onclick={() => { nativeWorkspaceReveal(P.infoDlg.rel, P.locationId).catch(() => {}); }}>{t('在资源管理器中显示')}</button>{/if}
          <button type="button" class="fd-b go" use:liquidPress onclick={() => (P.infoDlg = null)}>{t('完成')}</button>
        </div>
      </div>
    </div>
  </div>
{/if}

<!-- 分享链接 -->
{#if P.shareDlg}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="fd-dlg-mask" onclick={() => { if (!P.shareDlg.busy) P.shareDlg = null; }} role="presentation" transition:fade={{ duration: 160 }}>
    <div class="fd-dlg" onclick={stop} role="presentation" in:pop out:popOut use:boxFlip>
      <div class="fd-dlg-in">
        {#if !P.shareDlg.result}
          <h3>{t('分享链接')}</h3>
          {@render subline(P.shareDlg.item)}
          <!-- 打开开关：这一行左边的字原地换成密码框（对话框不变高，不跳） -->
          <div class="fd-sh-row">
            <div class="fd-sh-pw" class:on={P.shareDlg.pwOn}>
              <span>{t('启用分享密码')}</span>
              <input class="fd-dlg-input" bind:this={pwInput} bind:value={P.shareDlg.password} placeholder={t('设置分享密码')} maxlength="64" disabled={!P.shareDlg.pwOn}
                onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') P.doShareLink(); }} />
            </div>
            <Toggle checked={P.shareDlg.pwOn} label={t('启用分享密码')} onchange={togglePw} />
          </div>
          <div class="fd-chips">
            {#each SHARE_TTLS as ttl (ttl.h)}
              <button type="button" class:on={P.shareDlg.ttl === ttl.h} onclick={() => (P.shareDlg.ttl = ttl.h)}>{ttl.lb}</button>
            {/each}
          </div>
          <div class="fd-dlg-btns">
            <button type="button" class="fd-b" use:liquidPress onclick={() => (P.shareDlg = null)}>{t('取消')}</button>
            <button type="button" class="fd-b go" use:liquidPress disabled={P.shareDlg.busy} onclick={P.doShareLink}>{P.shareDlg.busy ? t('创建中…') : t('创建链接')}</button>
          </div>
        {:else}
          <h3>{t('链接已创建')}</h3>
          {@render subline(P.shareDlg.item)}
          <button type="button" class="fd-sh-url" onclick={() => P.copyText(shareClipboardText(P.shareDlg.result), t('已复制链接'))}>{P.shareDlg.result.url}</button>
          <p class="fd-sh-meta">{t('{time} 过期', { time: P.fmtExpire(P.shareDlg.result.expiresAt) })}{#if P.shareDlg.result.pw}{' · '}{t('密码')} <b class="fd-sel-text">{P.shareDlg.result.pw}</b>{/if}</p>
          <div class="fd-dlg-btns">
            <button type="button" class="fd-b" use:liquidPress onclick={() => (P.shareDlg = null)}>{t('完成')}</button>
            <button type="button" class="fd-b go" use:liquidPress onclick={() => P.copyText(shareClipboardText(P.shareDlg.result), t('已复制链接'))}>{t('复制链接')}</button>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<!-- 压缩（内置选项：桌面壳以外；桌面壳弹的是系统「创建存档」窗口） -->
{#if P.zipDlg}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="fd-dlg-mask" onclick={() => { if (!P.zipDlg.busy) P.zipDlg = null; }} role="presentation" transition:fade={{ duration: 160 }}>
    <div class="fd-dlg" onclick={stop} role="presentation" in:pop out:popOut use:boxFlip>
      <div class="fd-dlg-in">
        <h3>{t('压缩')}</h3>
        <p class="fd-dlg-sub">{P.zipDlg.sub}</p>
        <div class="fd-zp-lb">{t('存档名称')}</div>
        <div class="fd-zp-name">
          <input class="fd-dlg-input" bind:value={P.zipDlg.name} disabled={P.zipDlg.busy} spellcheck="false"
            onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') P.runZipDlg(); }} />
          <span class="fd-zp-ext">{COMPRESS_FORMATS.find((f) => f.value === P.zipDlg.format)?.ext}</span>
        </div>
        <div class="fd-zp-lb">{t('格式')}</div>
        <div class="fd-chips">
          {#each COMPRESS_FORMATS.filter((f) => P.zipDlg.formats.includes(f.value)) as f (f.value)}
            <button type="button" class:on={P.zipDlg.format === f.value} disabled={P.zipDlg.busy} onclick={() => (P.zipDlg.format = f.value)}>{f.label}</button>
          {/each}
        </div>
        <div class="fd-zp-lb">{t('压缩级别')}</div>
        <div class="fd-chips">
          {#each COMPRESS_LEVELS as lv (lv.value)}
            <button type="button" class:on={P.zipDlg.level === lv.value} disabled={P.zipDlg.busy} onclick={() => (P.zipDlg.level = lv.value)}>{tr(lv.lb)}</button>
          {/each}
        </div>
        {#if P.zipDlg.note}<p class="fd-sh-meta" style="margin-top:12px">{P.zipDlg.note}</p>{/if}
        <div class="fd-dlg-btns">
          <button type="button" class="fd-b" use:liquidPress disabled={P.zipDlg.busy} onclick={() => (P.zipDlg = null)}>{t('取消')}</button>
          <button type="button" class="fd-b go" use:liquidPress disabled={P.zipDlg.busy || !P.zipDlg.name.trim()} onclick={P.runZipDlg}>{P.zipDlg.busy ? t('正在压缩…') : t('压缩')}</button>
        </div>
      </div>
    </div>
  </div>
{/if}

<!-- 发送给 AI -->
{#if P.ai.item}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="fd-dlg-mask" onclick={() => P.ai.close()} role="presentation" transition:fade={{ duration: 160 }}>
    <div class="fd-dlg ai" onclick={stop} role="presentation" in:pop out:popOut use:boxFlip>
      <div class="fd-dlg-in">
        {#if P.ai.view === 'root'}
          <h3>{t('发送「{name}」给', { name: P.ai.item.name })}</h3>
          {#if P.ai.caps.claude}
            <button type="button" class="fd-ai-opt" onclick={() => P.ai.pick('claude')}>
              <span class="fd-ai-ic">{@html glyph('claude')}</span>
              <span class="fd-ai-lb">Claude<small>{t('当附件向 Claude 提问')}</small></span>
              <span class="fd-ai-chev">{@html chev}</span>
            </button>
          {/if}
          {#if P.ai.caps.agy}
            <button type="button" class="fd-ai-opt" onclick={() => P.ai.pick('agy')}>
              <span class="fd-ai-ic"><img src="{P.BASE}assets/icons/antigravity.svg" alt="" /></span>
              <span class="fd-ai-lb">Antigravity<small>{t('当附件向 Antigravity 提问')}</small></span>
              <span class="fd-ai-chev">{@html chev}</span>
            </button>
          {/if}
          {#if P.ai.caps.studio}
            <button type="button" class="fd-ai-opt" onclick={() => (P.ai.view = 'studio')}>
              <span class="fd-ai-ic"><img src="{P.BASE}assets/icons/studio.svg" alt="" /></span>
              <span class="fd-ai-lb">Media Studio<small>{t('生成图像 / 视频 / 配音 / 音乐')}</small></span>
              <span class="fd-ai-chev">{@html chev}</span>
            </button>
          {/if}
        {:else if P.ai.view === 'studio'}
          <h3><button type="button" class="fd-ai-back" aria-label={t('返回')} onclick={() => (P.ai.view = 'root')}>{@html ln('back', 16, 1.9)}</button>{t('发到 Media Studio')}</h3>
          {#if P.ai.caps.video}
            <button type="button" class="fd-ai-opt" onclick={() => (P.ai.caps.mode === 'image' ? (P.ai.view = 'video') : P.ai.pick('video'))}>
              <span class="fd-ai-ic">{@html glyph('video')}</span>
              <span class="fd-ai-lb">{t('视频')}<small>{P.ai.caps.mode === 'image' ? t('作为首帧 / 尾帧 / 参考图') : t('作为提示词')}</small></span>
            </button>
          {/if}
          {#if P.ai.caps.image}
            <button type="button" class="fd-ai-opt" onclick={() => P.ai.pick('image')}>
              <span class="fd-ai-ic">{@html glyph('image')}</span>
              <span class="fd-ai-lb">{t('图像')}<small>{P.ai.caps.mode === 'image' ? t('作为改图素材') : t('作为提示词')}</small></span>
            </button>
          {/if}
          {#if P.ai.caps.audio}
            <button type="button" class="fd-ai-opt" onclick={() => P.ai.pick('audio')}>
              <span class="fd-ai-ic">{@html glyph('audio')}</span>
              <span class="fd-ai-lb">{t('配音')}<small>{t('作为朗读文本')}</small></span>
            </button>
          {/if}
          {#if P.ai.caps.music}
            <button type="button" class="fd-ai-opt" onclick={() => P.ai.pick('music')}>
              <span class="fd-ai-ic">{@html glyph('music')}</span>
              <span class="fd-ai-lb">{t('音乐')}<small>{t('作为描述')}</small></span>
            </button>
          {/if}
        {:else if P.ai.view === 'video'}
          <h3><button type="button" class="fd-ai-back" aria-label={t('返回')} onclick={() => (P.ai.view = 'studio')}>{@html ln('back', 16, 1.9)}</button>{t('这张图用作')}</h3>
          <button type="button" class="fd-ai-opt" onclick={() => P.ai.pickVideoSlot('first')}><span class="fd-ai-ic">{@html glyph('first')}</span><span class="fd-ai-lb">{t('首帧素材')}<small>{t('视频从这张图开始')}</small></span></button>
          <button type="button" class="fd-ai-opt" onclick={() => P.ai.pickVideoSlot('last')}><span class="fd-ai-ic">{@html glyph('last')}</span><span class="fd-ai-lb">{t('尾帧素材')}<small>{t('视频结束于这张图')}</small></span></button>
          <button type="button" class="fd-ai-opt" onclick={() => P.ai.pickVideoSlot('ref')}><span class="fd-ai-ic">{@html glyph('ref')}</span><span class="fd-ai-lb">{t('参考图')}<small>{t('带入主体 / 风格')}</small></span></button>
        {:else if P.ai.view === 'chat' && P.ai.chat}
          <h3><button type="button" class="fd-ai-back" aria-label={t('返回')} onclick={() => P.ai.chatBack()}>{@html ln('back', 16, 1.9)}</button>{t('发送到 {name} · 选择对话', { name: AI_NAMES[P.ai.chat.target] })}</h3>
          <div class="fd-ai-search">
            {@html ln('search', 15)}
            <input type="search" placeholder={t('搜索对话')} bind:value={P.ai.chat.q} onkeydown={stop} />
          </div>
          <button type="button" class="fd-ai-opt" onclick={() => P.ai.pickChat('new')}>
            <span class="fd-ai-ic">{@html glyph('plus')}</span>
            <span class="fd-ai-lb">{t('新对话')}<small>{t('开一个新对话，附件挂进输入栏')}</small></span>
          </button>
          <div class="fd-ai-list">
            {#each P.ai.filtered as s (s.id)}
              <button type="button" class="fd-ai-row" onclick={() => P.ai.pickChat(s.id)}>
                {#if P.ai.chat.target === 'claude' || P.ai.chat.target === 'agy'}<span class="fd-ai-dot" class:work={s.thinking} class:ask={!s.thinking && s.pending}></span>{/if}
                <span class="fd-ai-title">{P.ai.chatTitle(s)}</span>
                {#if s.id === P.ai.cur}<span class="fd-ai-cur">{t('当前')}</span>{/if}
                {#if s.mtime}<span class="fd-ai-time">{relTime(s.mtime)}</span>{/if}
              </button>
            {:else}
              <div class="fd-ai-empty">{P.ai.chat.loading ? t('加载中…') : P.ai.chat.q ? t('没有匹配的对话') : t('还没有历史对话')}</div>
            {/each}
          </div>
        {/if}
        <div class="fd-dlg-btns"><button type="button" class="fd-b" use:liquidPress onclick={() => P.ai.close()}>{t('取消')}</button></div>
      </div>
    </div>
  </div>
{/if}
