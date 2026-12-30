<script>
  // 正文的编辑页：写、和官方正文对比。微调从官方全文改起，全部重写从空白写起；没保存的离开再回来还在
  import { t } from '../../../lib/i18n.js';
  import { merge } from '../../../../../src/runtime/prompt-presets/tweak.mjs';
  import { Act, Empty, Seg } from '../../ui.js';
  import { diff } from './diff.js';
  let { desk, tab = $bindable('edit') } = $props();
  const tweak = $derived(desk.s.body === 'tweak'), text = $derived(desk.text);
  let now = $state.raw(null), error = $state(''), busy = $state(false);
  async function load() {
    error = '';
    try { now = await desk.official(); } catch { error = t('无法读取官方正文'); }
  }
  load();
  // 微调存的是当时的官方原文：先把改动并到眼下这一版，对比里才只剩自己改过的
  const mine = $derived(!now ? '' : tweak && desk.base ? merge(desk.base.text, text, now.text).text : text);
  const d = $derived(tab === 'diff' && now ? diff(now.text, mine) : null);
  const same = $derived(!!now && (tweak && desk.base ? text === desk.base.text : text === now.text));
  async function start() {
    busy = true;
    try { await desk.restart(); }
    catch { error = t('无法读取官方正文'); }
    busy = false;
  }
</script>

<div class="bar"><Seg tabs label={t('正文')} options={[{ value: 'edit', label: t('编辑') }, { value: 'diff', label: t('与官方对比') }]} value={tab} onchange={(v) => (tab = v)} />
  {#if tweak || (tab === 'edit' && !text.trim())}<Act disabled={same} {busy} onclick={start}>{tweak ? t('放弃全部改动') : t('以官方正文开始')}</Act>{/if}</div>
{#if tab === 'edit'}
  <textarea class="lk-area ed" aria-label={t('正文')} spellcheck="false" value={text} readonly={busy} placeholder={tweak ? '' : t('例如：你是一位长篇小说的合作者。')} oninput={(e) => desk.write(e.currentTarget.value)}></textarea>
{:else if error}<Empty text={error} /><Act onclick={load}>{t('重试')}</Act>
{:else if !d}<Empty text={t('正在读取官方正文…')} />
{:else}
  <p class="cap"><span>{desk.product.words.versus(now.version)}</span><span>{d.same ? t('无差异') : t('新增 {a} 行，删除 {b} 行', { a: d.add, b: d.del })}</span></p>
  {#if !d.same}<div class="df">{#each d.lines as x, i (i)}{#if x.k === '…'}<p class="gap">{t('{n} 行未更改', { n: x.n })}</p>{:else}<p class:add={x.k === '+'} class:del={x.k === '-'}><i aria-label={x.k === '+' ? t('新增') : x.k === '-' ? t('删除') : null}>{x.k === '+' ? '+' : x.k === '-' ? '−' : ''}</i><span>{x.t || ' '}</span></p>{/if}{/each}</div>{/if}
{/if}

<style>
  .bar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-bottom: 16px; min-height: 46px; flex-wrap: wrap; }
  .ed { field-sizing: content; resize: none; min-height: 280px; font-size: 14px; line-height: 23px; padding: 10px 0 14px; box-shadow: none; border-block: 1px solid var(--lk-line); }
  .ed:focus { box-shadow: none; border-bottom-color: var(--lk-ink); }
  :global(.look.phone) .ed { font-size: 16px; line-height: 25px; min-height: 320px; }
  .cap { display: flex; justify-content: space-between; gap: 16px; font-size: 13px; line-height: 18px; color: var(--lk-ink2); padding-bottom: 10px; }
  .df { border-block: 1px solid var(--lk-line); padding: 8px 0; }
  .df p { display: flex; font-size: 13px; line-height: 21px; padding: 1px 0; color: var(--lk-ink2); overflow-wrap: anywhere; user-select: text; }
  .df i { width: 20px; flex: none; font-style: normal; color: var(--lk-ink3); } .df span { min-width: 0; white-space: pre-wrap; }
  .df .add { background: var(--lk-fill); color: var(--lk-ink); font-weight: 500; } .df .add i { color: var(--lk-ink); }
  .df .del span { color: var(--lk-ink3); text-decoration: line-through; text-decoration-color: var(--lk-ink3); }
  .df .gap { color: var(--lk-ink3); padding: 6px 0 6px 20px; font-size: 12px; }
</style>
