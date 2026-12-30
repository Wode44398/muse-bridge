<script>
  // 旧设置外壳的整数框（桌面、手机两份正文共用）。失焦或回车才提交；不合格的不提交，框边写明原因。
  import { ss, valueOf, setSetting, settingLabel, readInt } from '../../../modules/studio/settings.svelte.js';

  let { key, ios = false } = $props();
  const uid = $props.id();
  let draft = $state(null);   // 正在改的字；null = 显示已保存的值
  const value = $derived(valueOf(key));
  const read = $derived(draft === null ? { value } : readInt(key, draft));
  const bad = $derived(read.bad || '');

  async function commit() {
    if (draft === null || bad) return;
    const sent = draft;
    if (read.value !== value) await setSetting(key, read.value);   // 前一项还在保存时要等一会儿，这期间照旧显示填的数
    if (draft === sent) draft = null;   // 保存失败时回到服务端的值，原因由页面底部那行说
  }
  function onkeydown(e) {
    if (e.isComposing) return;
    if (e.key === 'Enter') e.currentTarget.blur();
    else if (e.key === 'Escape' && draft !== null) { e.stopPropagation(); draft = null; }
  }
</script>

<span class="nf" class:ios>
  {#if bad}<span class="why" id={uid} role="alert">{bad}</span>{/if}
  <input class:bad={!!bad} type="text" inputmode="numeric" autocomplete="off" enterkeyhint="done" value={draft ?? String(value ?? '')} disabled={ss.busy === key}
    aria-label={settingLabel(key)} aria-invalid={!!bad} aria-describedby={bad ? uid : undefined}
    oninput={(e) => (draft = e.currentTarget.value)} onblur={commit} {onkeydown} />
</span>

<style>
  .nf { flex: none; display: inline-flex; align-items: center; gap: 8px; }
  input { box-sizing: border-box; width: 64px; height: 26px; padding: 0 8px; border: 0; border-radius: var(--dsk-r-xs, 6px); outline: 0; font: inherit; font-size: var(--dsk-fs-ui, 13px);
    text-align: right; font-variant-numeric: tabular-nums; color: inherit; background: var(--dsk-panel, transparent); box-shadow: inset 0 0 0 1px var(--dsk-line); }
  input:focus-visible { box-shadow: inset 0 0 0 1.5px currentColor; }
  input:disabled { opacity: .5; }
  .why { font-size: var(--dsk-fs-sm, 12px); line-height: 1.4; color: var(--dsk-crit, var(--c-red)); }
  .ios input { width: 72px; height: 36px; border-radius: 9px; font-size: 16px; background: var(--c-tile); box-shadow: none; }
  .ios input:focus-visible { box-shadow: inset 0 0 0 1.5px currentColor; }
  .ios .why { max-width: 92px; font-size: 12.5px; text-align: right; color: var(--c-red); }
  input.bad, .ios input.bad { box-shadow: inset 0 0 0 1.5px var(--dsk-crit, var(--c-red)); }
</style>
