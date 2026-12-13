<script>
  // 连接器调用记录的列表（设置 › Agent 接入 › 连接器；桌面壳与 iOS 外壳共用）：每行 时间 · 客户端 · 工具，
  // 下面一行是等宽的摘要（单行省略），行尾是结果——一个小图形标记加中性术语，颜色只在标记上。
  // variant 只换颜色令牌（桌面 --dsk-*，iOS --i-*），结构一样；外层分组卡由各自的外壳画。
  import { t, tr } from '../../lib/i18n.js';
  import { RESULT_LABEL, fmtWhen } from '../../lib/connector.svelte.js';

  let { calls = [], variant = 'desk' } = $props();
  const LABEL = RESULT_LABEL();
  const known = (r) => (r in LABEL ? r : 'error');
</script>

<ul class="al {variant}">
  {#each calls as c, i (i)}
    {@const r = known(c.result)}
    <li class="al-row">
      <div class="al-top">
        <span class="al-when">{fmtWhen(c.at)}</span>
        <span class="al-who">{c.client || '—'}</span>
        <span class="al-tool">{c.tool}</span>
        <span class="al-res" title={c.ms != null ? t('用时 {ms} 毫秒', { ms: c.ms }) : undefined}>
          <svg class="al-mark r-{r}" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
            {#if r === 'ok'}
              <circle cx="6" cy="6" r="5.25" fill="currentColor" />
              <path d="M3.6 6.1 5.3 7.7 8.4 4.5" fill="none" stroke="var(--al-bg)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            {:else if r === 'error'}
              <path d="M6 1.2 11 10.3H1Z" fill="currentColor" stroke="currentColor" stroke-width=".8" stroke-linejoin="round" />
              <path d="M6 4.6v2.6" stroke="var(--al-bg)" stroke-width="1.4" stroke-linecap="round" />
              <circle cx="6" cy="8.8" r=".75" fill="var(--al-bg)" />
            {:else if r === 'denied'}
              <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4" />
              <path d="M2.9 9.1 9.1 2.9" stroke="currentColor" stroke-width="1.4" />
            {:else if r === 'expired'}
              <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4" />
              <path d="M6 3.4V6l1.8 1.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            {:else}
              <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 1.6" />
            {/if}
          </svg>
          <span>{LABEL[r]}</span>
        </span>
      </div>
      {#if c.summary}<div class="al-sum sel-text" title={c.summary}>{tr(c.summary)}</div>{/if}
    </li>
  {/each}
</ul>

<style>
  .al { list-style: none; margin: 0; padding: 0; }
  .al.desk {
    --al-ink: var(--dsk-ink); --al-ink2: var(--dsk-ink-2); --al-ink3: var(--dsk-ink-3); --al-line: var(--dsk-line); --al-bg: var(--dsk-panel);
    --al-ok: var(--dsk-ok); --al-crit: var(--dsk-crit); --al-warn: var(--dsk-warn);
    --al-fs: var(--dsk-fs-ui); --al-fs-sm: var(--dsk-fs-sm); --al-pad: var(--dsk-s2) var(--dsk-s3);
    font-family: var(--dsk-font);
  }
  .al.ios {
    --al-ink: var(--i-label); --al-ink2: var(--i-label2); --al-ink3: var(--i-label3); --al-line: var(--i-sep); --al-bg: var(--i-card);
    --al-ok: var(--i-ok); --al-crit: var(--i-red); --al-warn: var(--i-warn);
    --al-fs: 14px; --al-fs-sm: 12.5px; --al-pad: 10px 16px;
  }
  .al-row { position: relative; padding: var(--al-pad); display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .al-row + .al-row::before { content: ''; position: absolute; top: 0; left: 12px; right: 0; height: 1px; background: var(--al-line); }
  .al-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; font-size: var(--al-fs); line-height: 1.4; color: var(--al-ink); }
  .al-when { flex: none; font-variant-numeric: tabular-nums; color: var(--al-ink3); font-size: var(--al-fs-sm); }
  .al-who { flex: 0 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--al-ink2); }
  .al-tool { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 500; }
  .al-res { flex: none; display: inline-flex; align-items: center; gap: 5px; align-self: center; font-size: var(--al-fs-sm); color: var(--al-ink2); }
  .al-mark { flex: none; color: var(--al-ink3); }
  .al-mark.r-ok { color: var(--al-ok); }
  .al-mark.r-error { color: var(--al-crit); }
  .al-mark.r-denied { color: var(--al-warn); }
  .al-sum {
    min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
    font-family: var(--i-mono, ui-monospace, "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace);
    font-size: var(--al-fs-sm); line-height: 1.45; color: var(--al-ink2); user-select: text;
  }
</style>
