<script>
  // 「分页扩展」：Media Studio / Codex / Antigravity / dimensio，各是 bridge 里的一个分页。装没装都在这一节、常驻：
  // 它们在安装包版里是单独装的扩展包，用户把它们当自己装的东西看，不跟内置功能一起折进页底抽屉。
  // 一个分页一张紧凑卡片，真品牌标；右边一个槽，按状态原地换：
  //   装好的 → 开关（这个分页的总开关，即时生效），装包版的旁边多一个「卸载」
  //   没装的 → 「+」→ 下载中（原地转圈，卡片底边一根墨线走进度）→「撤销」（已下载、待重启）→ 重启后原地变成开关
  // 数据和动作在 modules.svelte.js。
  import { scale } from 'svelte/transition';
  import { backOut } from 'svelte/easing';
  import { t, tr } from '../../../lib/i18n.js';
  import { ui } from '../../../lib/state.svelte.js';
  import { agentMark } from '../../../lib/settingsIcons.js';
  import { ic } from '../icons.js';
  import { MODULE_DESC, fmtSize, jobOn, pct, jobText, whyText, showWhy } from './modules.svelte.js';

  // kit：新设置外壳的控件。标题与「上传离线包」是清单里的节，不在这里画
  let { mods, kit: K = null, ops = null } = $props();   // kit、ops：新设置外壳的控件、开关走的写入口（settings/panels/ops.js）
  const dark = $derived(ui.theme !== 'light');
  const POP = { start: 0.6, duration: 260, easing: backOut };
  let fileInput;

  // 说明那一行：状态标签（只有它带颜色）+ 一句中性的话
  function line(m) {
    if (jobOn(m.job)) return { text: jobText(m.job) };
    if (m.job?.phase === 'error') return { tag: t('失败'), tone: 'crit', text: tr(m.job.error || '') };
    if (m.pending?.action === 'install') return { tag: t('待重启'), tone: 'warn', text: m.installed ? t('重启后更新到 {v}', { v: m.pending.version || '' }) : t('已下载 {v}，重启后安装', { v: m.pending.version || '' }) };
    if (m.pending?.action === 'remove') return { tag: t('待重启'), tone: 'warn', text: t('重启后卸载') };
    if (m.error) return { tag: t('失败'), tone: 'crit', text: tr(m.error) };
    if (m.installed) {
      if (m.remote?.action === 'update') return { tag: t('可更新'), tone: 'upd', text: t('可更新到 {v}', { v: m.remote.version }) };
      return { text: [m.builtin ? t('内置') : m.version && m.version !== 'dev' ? m.version : t('已安装'), K ? '' : MODULE_DESC[m.id] || ''].filter(Boolean).join(' · ') };
    }
    if (m.remote?.checking) return { text: t('正在查询 GitHub…') };
    if (showWhy(m)) return { text: whyText(m.remote) };
    return { text: [t('未安装'), m.remote?.action && m.remote.size ? fmtSize(m.remote.size) : ''].filter(Boolean).join(' · ') };
  }
  // 槽里放什么（一次只有一个）
  function slot(m) {
    if (jobOn(m.job) || (mods.busy[m.id] && !m.installed)) return 'busy';
    if (m.pending) return 'undo';
    if (!m.installed) return m.remote?.action ? 'add' : m.remote?.code === 'offline' && !m.remote.checking ? 'retry' : '';
    return m.remote?.action === 'update' ? 'update' : 'sw';
  }
</script>

{#if !K}
<input bind:this={fileInput} type="file" accept=".zip" hidden onchange={(e) => { mods.upload(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />

<div class="ph" data-fk="ph:mods">
  <h3 class="cz-h">{t('分页扩展')} <span class="cz-n">{mods.list.length}</span></h3>
  <span class="grow"></span>
  <button class="cz-btn sm mt-up" disabled={mods.upPct >= 0} onclick={() => fileInput?.click()}>
    {@html ic('upload')}<span>{mods.upPct >= 0 ? (mods.upPct < 100 ? t('上传中 {p}%', { p: mods.upPct }) : t('安装中…')) : t('上传离线包')}</span>
  </button>
</div>
{/if}

<div class="mt-grid" class:mtl={!!K}>
  {#each mods.list as m (m.id)}
    {@const f = line(m)}
    {@const s = slot(m)}
    {@const op = K ? ops.at('module', m.id) : null}
    <div class="mt" class:off={(m.installed && !m.enabled) || (!m.installed && !m.pending && !jobOn(m.job))} data-fk={'mod:' + m.id}>
      <span class="mt-mark">{#if agentMark(m.id, dark)}<img src={agentMark(m.id, dark)} alt="" draggable="false" />{/if}</span>
      <span class="mt-tx">
        <b>{m.label}</b>
        {#snippet foot()}<small>{#if f.tag}<i class="pp-tg {f.tone}">{f.tag}</i>{/if}{f.text}</small>{/snippet}
        {#if K}<K.Said state={op.state} error={op.error} onretry={op.onretry} onrecheck={op.onrecheck} children={foot} />{:else}{@render foot()}{/if}
      </span>
      <!-- 槽里一次只有一个：新的从中心长出来（只动 transform / opacity），旧的当场摘掉，卡片不跳 -->
      <span class="mt-slot">
        {#if s === 'add'}
          <button class="cz-add" title={t('安装')} aria-label={t('安装 {name}', { name: m.label })} onclick={() => mods.install(m)} in:scale={POP}>{@html ic('plus', 2)}</button>
        {:else if s === 'busy'}
          <span class="cz-add mt-busy" aria-label={t('下载中')} data-kit-live in:scale={POP}><span class="cz-spin"></span></span>
        {:else if s === 'undo'}
          <button class="cz-btn sm" onclick={() => mods.cancel(m)} in:scale={POP}>{t('撤销')}</button>
        {:else if s === 'retry'}
          <button class="cz-btn sm" onclick={() => mods.load(true)} in:scale={POP}>{t('重试')}</button>
        {:else if s === 'update'}
          <button class="cz-btn sm pri" onclick={() => mods.install(m)} in:scale={POP}>{t('更新')}</button>
        {:else if s === 'sw'}
          <span class="mt-sw" in:scale={POP}>
            {#if !m.builtin}<button class="cz-btn sm" onclick={() => mods.uninstall(m)}>{t('卸载')}</button>{/if}
            {#if m.loaded}
              {#if K}<K.Switch on={op.on} state={op.state} disabled={op.disabled || !!mods.busy[m.id]} label={t('启用 {name}', { name: m.label })} onchange={(v) => ops.set('module', m.id, v)} />{:else}<button class="cz-sw" class:on={m.enabled} role="switch" aria-checked={m.enabled} disabled={!!mods.busy[m.id]} aria-label={t('启用 {name}', { name: m.label })} onclick={() => mods.toggle(m)}><span></span></button>{/if}
            {/if}
          </span>
        {/if}
      </span>
      {#if jobOn(m.job)}
        {@const det = m.job.phase === 'download' && m.job.total}
        <span class="mt-prog" class:indet={!det} data-kit-live={det ? null : ''}><i style:transform={det ? `scaleX(${pct(m.job) / 100})` : null}></i></span>
      {/if}
    </div>
  {/each}
</div>

<style>
  .ph { display: flex; align-items: center; gap: 10px; min-height: 30px; margin: 0 0 14px; }
  .ph .grow { flex: 1; }
  .ph .cz-h { margin: 0; white-space: nowrap; }
  .mt-up :global(svg) { width: 15px; height: 15px; }
  /* 紧凑卡片：电脑两列、手机一列；和上面的大卡同一种面，矮一截 */
  .mt-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 10px; }
  .mt { position: relative; display: flex; align-items: center; gap: 12px; min-height: 64px; padding: 10px 12px 10px 12px; border-radius: 12px; overflow: hidden;
    background: var(--cz-card); box-shadow: inset 0 0 0 1px var(--cz-line2); }
  .mt-mark { flex: none; width: 40px; height: 40px; border-radius: 10px; display: flex; align-items: center; justify-content: center; background: var(--cz-tile); box-shadow: inset 0 0 0 1px var(--cz-line); }
  .mt-mark img { width: 24px; height: 24px; display: block; }
  .mt-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .mt-tx b { font-size: 15px; font-weight: 600; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mt-tx small { font-size: 12.5px; color: var(--cz-ink3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 关着的分页、还没装的：名字和标淡一档（状态说明不淡） */
  .mt.off .mt-tx b, .mt.off .mt-mark { opacity: .55; }
  .mt-slot { flex: none; display: grid; justify-items: end; align-items: center; min-width: 34px; }
  .mt-sw { display: inline-flex; align-items: center; gap: 10px; }
  .mt-busy { pointer-events: none; }
  .mt-busy :global(.cz-spin) { width: 15px; height: 15px; }
  /* 下载进度：卡片底边一根墨线（只动 transform） */
  .mt-prog { position: absolute; left: 12px; right: 12px; bottom: 0; height: 2px; border-radius: 1px; background: var(--cz-line); overflow: hidden; }
  .mt-prog i { position: absolute; inset: 0; background: var(--cz-ink); transform-origin: 0 50%; transform: scaleX(0); transition: transform .2s linear; }
  .mt-prog.indet i { width: 30%; transform: none; transition: none; animation: mt-slide 1.1s ease-in-out infinite; }
  @keyframes mt-slide { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
  @media (prefers-reduced-motion: reduce) { .mt-prog.indet i { animation: none; width: 100%; opacity: .5; } }
  .pp-tg { display: inline-block; margin-right: 7px; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 5px; font-style: normal; font-size: 11.5px; font-weight: 600; vertical-align: 1px; }
  .pp-tg.crit { color: var(--cz-crit); background: color-mix(in srgb, var(--cz-crit) 13%, transparent); }
  .pp-tg.warn { color: var(--cz-warn); background: color-mix(in srgb, var(--cz-warn) 15%, transparent); }
  .pp-tg.upd { color: var(--cz-ink); background: var(--cz-sel); }
</style>
