<script>
  // 输入行：没有框，只有一道线。回车或离开时提交，Esc 还原；check 回一句原因就不提交，写的字留着，原因写在标签下面，再改就撤掉。
  // form 是整表保存的页用的：边写边报给草稿，不自己提交；was 给了就写「原为 …」。
  // hold：此刻交不出去（断线）。正在写的接着写，离开时字留着、不当作提交，写明「尚未保存」；交得出去以后由人自己点保存
  import { t } from '../lib/i18n.js';
  import Row from './Row.svelte';
  let { value = '', check = null, form = false, was = null, bad = '', lines = 1, width = 160, unit = '', placeholder = '', mode = undefined, max = undefined, secret = false, state: st = '', disabled = false, hold = false, onchange, after = null, ...row } = $props();
  let draft = $state(null), why = $state(''), writing = $state(false), kept = $state(false);
  const shown = $derived(draft ?? String(value ?? '')), wrong = $derived(bad || why), uid = $props.id();
  const dead = $derived((disabled || !!row.stale) && !(hold && writing)), now = $derived(wrong ? 'invalid' : kept ? 'unsaved' : st);
  function commit() {
    writing = false;
    if (draft === null) return; const s = lines > 1 ? draft : draft.trim(); if (form) { why = check?.(s) ?? ''; draft = null; return; }
    if (s === String(value ?? '')) { drop(); return; } why = check?.(s) ?? ''; if (why) return;
    if (hold) { draft = s; kept = true; return; }
    drop(); onchange?.(s);
  }
  function drop() { draft = null; why = ''; kept = false; }
  const save = () => { const s = draft; drop(); onchange?.(s); };
  const on = {
    onfocus: () => (writing = !dead), oninput(e) { draft = e.currentTarget.value; why = ''; if (form) onchange?.(draft); }, onblur: commit,
    onkeydown(e) { if (e.isComposing) return; if (e.key === 'Enter' && (lines === 1 || e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); if (!why) e.currentTarget.blur(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (form && was !== null) onchange?.(String(was)); drop(); e.currentTarget.blur(); } },
  };
</script>
{#if lines > 1}
  <Row {...row} input={uid} state={now} error={wrong || row.error} onsave={hold ? null : save}>{#snippet below()}{#if !row.loading}<div class="lk-blw"><textarea id={uid} class="lk-area" class:bad={wrong} rows={lines} maxlength={max} value={shown} readonly={dead} {placeholder} aria-label={row.label} aria-invalid={!!wrong} {...on}></textarea>{@render after?.()}</div>{/if}{/snippet}</Row>
{:else}
  <Row {...row} input={uid} kind="k-input {was !== null ? 'chg' : ''}" state={now} error={wrong || row.error} onsave={hold ? null : save}>{#snippet trail()}
    {#if was !== null}<span class="lk-was">{t('原为 {v}', { v: was === '' ? placeholder || t('未填写') : was })}</span>{/if}
    <input id={uid} class="lk-inp" class:bad={wrong} type={secret ? 'password' : 'text'} autocomplete={secret ? 'new-password' : 'off'} autocapitalize="none" spellcheck="false" inputmode={mode} maxlength={max} value={shown} readonly={dead} {placeholder} aria-label={row.label} aria-invalid={!!wrong} style:width="{width}px" {...on} />
    {#if unit}<span class="lk-un">{unit}</span>{/if}{@render after?.()}{/snippet}</Row>
{/if}
