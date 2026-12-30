<script>
  // 适用项目，以及预设自己的名称、删除、恢复
  import { onMount } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicInOut } from 'svelte/easing';
  import { t } from '../../../lib/i18n.js';
  import { presetName } from '../../../lib/promptPresets/create.svelte.js';
  import { Act, ActionRow, DUR, Pick, Row, Section, TextRow, reduced } from '../../ui.js';
  import { fileName } from './labels.js';
  let { desk, projects = $bindable(null), ongone } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { row, store: { pp } } = desk.product;
  const s = $derived(desk.s), dur = () => ({ duration: desk.bulk || reduced() ? 0 : DUR.slow ?? 280, easing: cubicInOut });
  let failed = $state(false), ask = $state.raw(null);
  $effect.pre(() => { void desk.cur; ask = null; });
  async function load() { failed = false; try { projects = await desk.product.projects(); } catch { failed = true; } }
  onMount(load);
  const norm = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
  const given = $derived(Object.values(pp.assign ?? {})), of = $derived(new Map(given.map((a) => [norm(a.path), a.preset])));
  // 文件夹已经不在项目清单里的指派也列出来，否则撤不掉
  const mine = $derived(given.filter((a) => a.preset === s.id).map((a) => ({ path: a.path, name: projects?.find((p) => norm(p.path) === norm(a.path))?.name ?? fileName(a.path) })));
  const free = $derived((projects ?? []).filter((p) => of.get(norm(p.path)) !== s.id)), rest = $derived((projects ?? []).filter((p) => !of.has(norm(p.path))).length);
  const label = (p) => { const o = pp.list.find((x) => x.id === of.get(norm(p.path))); return o ? t('{name}（{by}）', { name: p.name, by: presetName(o) }) : p.name; };
  let last = $state(''); const bad = $derived(desk.opOf('assign:' + last));
  const give = (path, id) => { last = path; desk.assign(path, id); };
  const drop = () => { ask = { id: 'drop', q: t('删除预设「{name}」？', { name: presetName(s) }), t: mine.length ? t('{n} 个项目将改用「默认」。此操作无法撤销。', { n: mine.length }) : t('此操作无法撤销。'), yes: t('删除'), red: true, fn: async () => { if (await desk.drop(s.id)) ongone(); } }; };
  const reset = () => { ask = { id: 'reset', q: t('恢复「{name}」的初始设置？', { name: presetName(s) }), t: t('对此预设的更改将被清除，适用项目保留。此操作无法撤销。'), yes: t('恢复'), red: true, fn: () => desk.drop(s.id) }; };
</script>

<Section title={t('适用项目')}>
  {#if s.id === 'default'}<div transition:slide={dur()}><Row id="{row}assign" label={t('所有未单独指定的项目')} value={projects ? t('{n} 个', { n: rest }) : ''} /></div>
  {:else}{#each mine as p (p.path)}{@const o = desk.opOf('assign:' + p.path)}<div transition:slide={dur()}><Row icon="folder" label={p.name} sub={p.path} state={o?.state ?? ''} error={o?.error ?? ''} onretry={o?.again ?? null}>{#snippet trail()}<Act aria-label={t('移除「{name}」', { name: p.name })} onclick={() => give(p.path, null)}>{t('移除')}</Act>{/snippet}</Row></div>{/each}
    {#if failed}<Row label={t('添加项目')} state="broken" error={t('无法读取项目')} onretry={load} />
    {:else if free.length || !mine.length}<Row id="{row}assign" label={t('添加项目')} value={projects && !free.length ? t('暂无项目') : ''} state={bad && !mine.some((p) => p.path === last) ? bad.state : ''} error={bad?.error ?? ''} onretry={bad?.again ?? null}>{#snippet trail()}{#if free.length}<Pick label={t('添加项目')} text={t('选择')} options={free.map((p) => ({ value: p.path, label: label(p) }))} value="" onchange={(v) => give(v, s.id)} />{/if}{/snippet}</Row>{/if}{/if}
</Section>

{#if !s.builtin || s.changed}<Section title={t('预设')}>
  {#if s.builtin}<div transition:slide={dur()}><ActionRow id="{row}reset" label={t('恢复初始设置')} acts={[{ text: t('恢复'), onclick: reset }]} ask={ask?.id === 'reset' ? ask : null} onask={() => (ask = null)} {...desk.op('preset')} /></div>
  {:else}<div transition:slide={dur()}>{#key s.id}<TextRow id="{row}name" label={t('名称')} value={presetName(s)} max={40} check={(v) => desk.nameBad(v, s.id)} onchange={(v) => desk.put({ name: v.trim() })} {...desk.op('name')} />{/key}
    <Row id="{row}drop" label={t('删除预设')} danger onclick={drop} ask={ask?.id === 'drop' ? ask : null} onask={() => (ask = null)} {...desk.op('preset')} /></div>{/if}
</Section>{/if}
