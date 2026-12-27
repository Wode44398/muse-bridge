<script>
  // 运行与网络 · 线路：主地址与备用线路的状态与管理。数据与改动在 lib/publicLines.svelte.js。
  // 设备自己会在几条线路里选快的、断了换另一条；这里只登记已经能通的地址。
  import { untrack } from 'svelte';
  import { t, tc, tr, locale } from '../../lib/i18n.js';
  import { sa, pageVisible } from '../../lib/serverAdmin.svelte.js';
  import { markOf, usersView } from '../../lib/adminUserChange.js';
  import { fmtLineMs } from '../../lib/lines.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { pl, loadLines, renameLine, watchLines } from '../../lib/publicLines.svelte.js';
  import { LABEL_MAX, allLines, findLine, lineMs, needsAttention, newerCheck } from '../../lib/publicLinesView.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { splitMiddle } from '../settings/ios/midText.js';
  import { reasonOf, reportChange } from './lineReport.js';
  import SaLineAdd from './SaLineAdd.svelte';
  import SaLineDetail from './SaLineDetail.svelte';

  $effect(() => { sa.tick; untrack(loadLines); });
  // 状态变化服务器会推；耗时与设备数不推，页面在前台时定时重读
  $effect(() => {
    const timer = setInterval(() => { if (pageVisible()) loadLines(); }, 45_000);
    const onVis = () => { if (pageVisible()) loadLines(); };
    document.addEventListener('visibilitychange', onVis);
    const off = watchLines();
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); off(); };
  });

  const d = $derived(pl.data);
  const lines = $derived(allLines(d));
  const view = $derived(usersView({ count: lines.length, usersAt: pl.at, usersErr: pl.err }));
  const errText = $derived(pl.err ? reasonOf(pl.err) : '');
  const readAt = $derived(pl.at ? new Date(pl.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '');
  const full = $derived(!!d && !d.managed.lines && d.lines.length >= d.max);
  const saving = $derived(Object.keys(pl.marks).some((o) => markOf(pl.marks, o) === 'saving'));
  // 正在添加、还不在清单里的
  const pending = $derived(Object.keys(pl.marks).filter((o) => markOf(pl.marks, o) && !findLine(d, o)));

  let open = $state('');
  let adding = $state(false);
  let renaming = $state('');   // 正在重命名哪条（origin）
  let newName = $state('');
  $effect(() => { if (adding || renaming) return pushBackLayer(() => { adding = false; renaming = ''; }, { name: 'sa-lines-modal' }); });

  const hostOf = (origin) => origin.replace(/^https?:\/\//, '');
  const nameOf = (l) => l.label || l.host;
  const TONE = { up: 'green', down: 'red', off: 'gray', unknown: '' };
  const WORD = { up: tc('线路', '正常'), down: tc('线路', '断开'), off: t('已停用'), unknown: tc('线路', '未知') };
  const meta = (l) => [
    l.primary ? t('主地址') : '', l.kind === 'temporary' ? t('临时地址') : '', l.current ? t('当前连接') : '', l.share ? tc('线路', '分享链接') : '',
    l.enabled ? t('{n} 台设备', { n: l.devices }) : '',
  ].filter(Boolean);
  // 状态是「正常」也可能有配置问题（例如外部访问被当成本机访问），不点开就要看得到。手写配置超过上限的，设备收不到
  const flags = (l) => [
    needsAttention(l, newerCheck(l.check, pl.checks[l.origin])) ? t('需处理') : '', l.enabled && l.issued === false ? t('未生效') : '',
  ].filter(Boolean);
  const markWord = (m) => (m === 'saving' ? t('正在保存…') : m === 'waiting' ? t('仍在确认') : t('尚未核实'));

  async function doRename() {
    const origin = renaming;
    renaming = '';
    const done = (res) => reportChange(res, t('已重命名'));
    done(await renameLine(origin, newName, done));
  }
  const focus = (node) => { node.focus(); node.select(); };
</script>

{#snippet mid(s)}{@const [a, b] = splitMiddle(s, 14)}<span class="ma">{a}</span>{#if b}<span class="mb">{b}</span>{/if}{/snippet}
{#snippet retry(word = t('重试'))}<button type="button" class="sa-btn sm" disabled={pl.loading} onclick={() => loadLines()}>{pl.loading ? t('正在读取…') : word}</button>{/snippet}

<!-- 调试实例整块不可用，上面「公网访问」已经说明 -->
{#if !d || d.available}
<div class="sa-card">
  <div class="sa-card-h">
    <span>{t('线路')}</span>
    <span class="sa-sp"></span>
    {#if d && !d.managed.lines}<button type="button" class="sa-btn sm" disabled={!d.canAdd || saving} onclick={() => { adding = true; }}>{t('添加线路')}</button>{/if}
  </div>
  {#if view.stale}
    <div class="stale" role="status"><span>{t('线路状态未更新：{reason}。当前显示 {time} 读取的数据。', { reason: errText, time: readAt })}</span>{@render retry()}</div>
  {/if}
  {#if pl.notice}
    <div class="stale" role="status"><span>{tr(pl.notice)}</span><button type="button" class="sa-btn sm" onclick={() => { pl.notice = ''; }}>{t('关闭')}</button></div>
  {/if}

  {#if pl.unsupported}
    <div class="sa-empty">{t('当前服务器版本不支持线路管理，请更新服务器。')}</div>
  {:else if view.view === 'loading'}
    <div class="sa-empty" role="status">{t('正在加载…')}</div>
  {:else if view.view === 'failed'}
    <div class="sa-empty failed" role="alert"><span>{t('线路读取失败：{reason}', { reason: errText })}</span>{@render retry()}</div>
  {:else}
    {#if view.view === 'empty' && !pending.length}<div class="sa-empty">{t('暂无线路')}</div>{/if}
    <div class="sa-rows">
      {#each lines as l (l.origin)}
        {@const m = markOf(pl.marks, l.origin)}
        {@const ms = lineMs(l)}
        <div class="ln" class:off={!l.enabled}>
          <button type="button" class="lr" aria-expanded={open === l.origin} onclick={() => { open = open === l.origin ? '' : l.origin; }}>
            <span class="tx">
              {#if l.label}<span class="nm lb" title={l.origin} use:fadeOverflow>{l.label}</span>{:else}<span class="nm" title={l.origin}>{@render mid(l.host)}</span>{/if}
              {#if meta(l).length || flags(l).length || m}<small>{#each meta(l) as x, i (x)}{i ? ' · ' : ''}<span class="nb">{x}</span>{/each}{#each flags(l) as x (x)}{' '}<span class="pend">{x}</span>{/each}{#if m}{' '}<span class="pend" class:dim={m === 'saving'}>{markWord(m)}</span>{/if}</small>{/if}
            </span>
            <span class="sa-badge {TONE[l.state] ?? ''}">{WORD[l.state] || WORD.unknown}{#if ms != null}<span class="ms">{fmtLineMs(ms)}</span>{/if}</span>
            <svg class="cv" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6" /></svg>
          </button>
          {#if open === l.origin}<SaLineDetail line={l} name={nameOf(l)} onrename={() => { renaming = l.origin; newName = l.label; }} />{/if}
        </div>
      {/each}
      {#each pending as o (o)}
        {@const m = markOf(pl.marks, o)}
        <div class="ln"><div class="lr">
          <span class="tx"><span class="nm">{@render mid(hostOf(o))}</span></span>
          <span class="pend" class:dim={m === 'saving'}>{m === 'saving' ? t('正在添加…') : markWord(m)}</span>
          {#if m !== 'saving'}{@render retry(t('重新核实'))}{/if}
        </div></div>
      {/each}
      {#if d.share.mode === 'custom'}
        <div class="ln"><div class="lr"><span class="tx">{t('分享链接地址')}{#if d.share.valid === false}<small><span class="pend">{t('无效')}</span></small>{/if}</span><span class="cu sa-mono" title={d.share.value || d.share.origin}>{@render mid(hostOf(d.share.value || d.share.origin))}</span></div></div>
      {/if}
      {#each [d.managed.lines, d.managed.share].filter(Boolean) as x (x.env)}
        <div class="ln"><p class="env">{tr(x.text)}</p></div>
      {/each}
      {#if full}<div class="ln"><p class="env">{t('备用线路最多 {n} 条。', { n: d.max })}</p></div>{/if}
    </div>
  {/if}
  <div style="height:8px"></div>
</div>
{/if}

{#if adding && d}<SaLineAdd onclose={() => { adding = false; }} />{/if}

{#if renaming}
  <button type="button" class="sa-mask" aria-label={t('关闭')} onclick={() => { renaming = ''; }}></button>
  <div class="sa-modal" role="dialog" aria-modal="true" aria-labelledby="ln-rn-h">
    <h3 id="ln-rn-h">{t('重命名线路')}</h3>
    <input class="sa-in" type="text" maxlength={LABEL_MAX} placeholder={hostOf(renaming)} aria-label={t('名称')} bind:value={newName} use:focus
      onkeydown={(e) => { if (e.key === 'Enter') doRename(); }} />
    <div class="acts">
      <button type="button" class="sa-btn" onclick={() => { renaming = ''; }}>{t('取消')}</button>
      <button type="button" class="sa-btn pri" onclick={doRename}>{t('保存')}</button>
    </div>
  </div>
{/if}
<svelte:window onkeydowncapture={(e) => { if (renaming && e.key === 'Escape') { e.stopPropagation(); renaming = ''; } }} />

<style>
  .ln { position: relative; }
  .ln + .ln::before { content: ''; position: absolute; top: 0; left: 0; right: -18px; height: 1px; background: var(--sa-sep); }
  .lr { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 56px; padding: 9px 0; border: 0; background: none; font: inherit; color: inherit; text-align: left; }
  button.lr { cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .tx { flex: 1; min-width: 0; font-size: 15px; line-height: 21px; }
  .tx small { display: block; margin-top: 1px; font-size: 12.5px; line-height: 18px; color: var(--sa-tx2); font-variant-numeric: tabular-nums; }
  /* 放不下时从中间省略：几条线路往往只有开头或结尾不同 */
  .nm, .cu { display: flex; min-width: 0; white-space: nowrap; }
  .lb { display: block; overflow: hidden; }
  .ma { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: pre; }
  .mb { flex: none; white-space: pre; }
  .cu { flex: 0 1 auto; font-size: 12.5px; color: var(--sa-tx2); }
  .off .nm { color: var(--sa-tx2); }
  .sa-badge { flex: none; font-variant-numeric: tabular-nums; }
  .ms { color: var(--sa-tx2); font-weight: 400; }
  .cv { flex: none; width: 15px; height: 15px; color: var(--sa-tx3); transition: transform 200ms ease; }
  .lr[aria-expanded="true"] .cv { transform: rotate(180deg); }
  .pend { flex: none; font-size: 10.5px; line-height: 16px; font-weight: 600; padding: 1px 7px; border-radius: 20px; white-space: nowrap;
    background: color-mix(in srgb, var(--sa-warn) 15%, transparent); color: var(--sa-warn); }
  .pend.dim { background: var(--sa-fill); color: var(--sa-tx2); }
  small .pend { display: inline-block; margin-left: 2px; }
  small .pend:first-child { margin-left: 0; }
  .nb { white-space: nowrap; }
  .env { margin: 0; padding: 12px 0; font-size: 12.5px; line-height: 1.55; color: var(--sa-tx2); overflow-wrap: anywhere; }
  .stale { display: flex; align-items: center; gap: 10px; padding: 8px 18px 4px; font-size: 12.5px; line-height: 1.5; color: var(--sa-warn); }
  .stale span { flex: 1; min-width: 0; }
  .stale .sa-btn { flex: none; }
  .failed { display: flex; flex-direction: column; align-items: center; gap: 10px; }
  @media (prefers-reduced-motion: reduce) { .cv { transition: none; } }
</style>
