<script>
  // 附加内容、CLAUDE.md 与记忆、工具范围
  import { tick } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicInOut } from 'svelte/easing';
  import { t } from '../../../lib/i18n.js';
  import { Act, ActionRow, ChoiceRow, DUR, LineForm, Row, Section, TextRow, ToggleRow, reduced } from '../../ui.js';
  import Title from './Title.svelte';
  import { MDS, MEMS, TOOLS, fileName, partWhy } from './labels.js';
  const FILES = 50;   // 与服务端的上限一致
  let { desk, k } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { can, live, row } = desk.product;
  const s = $derived(desk.s), dur = () => ({ duration: desk.bulk || reduced() ? 0 : DUR.slow ?? 280, easing: cubicInOut }), seg = (id) => desk.segs.find((x) => x.id === id && x.on);
  let adding = $state(false), path = $state('');
  $effect.pre(() => { void desk.cur; adding = false; path = ''; });
  const same = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
  const strip = (v) => v.trim().replace(/^"(.*)"$/, '$1');   // 资源管理器「复制为路径」带引号
  const check = (v) => (s.files.some((x) => same(x, strip(v))) ? t('该文件已添加') : s.files.length >= FILES ? t('附加文件最多 {n} 个', { n: FILES }) : '');
  async function add(v) { const p = strip(v); path = ''; adding = false; if (await desk.put({ files: (L) => (L.some((x) => same(x, p)) ? L : [...L, p]) })) seek('f:' + p); }
  // 全文要等接口算回来才有这一段
  function seek(id, n = 0) { if (!k.side) return; if (desk.segs.some((x) => x.on && x.id.startsWith(id))) tick().then(() => k.onview(desk.segs.find((x) => x.on && x.id.startsWith(id)).id)); else if (n < 20) setTimeout(() => seek(id, n + 1), 100); }
</script>

<section class="lk-sec"><Title src="custom" text={t('附加内容')} />
  <!-- 换一套预设就换一个输入框：没提交的字不带到另一套去 -->
  {#key s.id}<TextRow id="{row}append" label={t('追加指令')} lines={4} max={200000} value={s.append} placeholder={t('例如：回答先给结论，再给依据。')} flash={k.flash === 'append'} onchange={(v) => desk.put({ append: v })} {...desk.op('append')} />{/key}
  <ActionRow id="{row}files" label={t('附加文件')} sub={live && s.files.length ? t('文件有改动时，提示缓存失效一次') : ''} acts={[{ text: adding ? t('取消') : t('添加'), onclick: () => (adding = !adding) }]} {...desk.op('files')} />
  {#if adding}<div class="add" transition:slide={dur()}><LineForm bind:value={path} label={t('文件路径')} placeholder={t('文本文件的路径，可相对对话目录')} yes={t('添加')} {check} onsubmit={add} /></div>{/if}
  {#each s.files as f (f)}{@const x = seg('f:' + f)}<div transition:slide={dur()}><Row id="f:{f}" dep label={fileName(f)} sub={f} flash={k.flash === 'f:' + f} hov={k.hot === 'f:' + f} onhover={(v) => (k.hot = v ? 'f:' + f : null)}>
    {#snippet trail()}{#if x?.note}<span class="lk-vl">{partWhy(x.note)}</span>{/if}{#if x?.text}<Act aria-label={t('查看「{name}」的内容，约 {n} token', { name: fileName(f), n: x.tok })} onclick={() => k.onview('f:' + f)}>{x.tok}</Act>{/if}<Act onclick={() => desk.put({ files: (L) => L.filter((q) => q !== f) })}>{t('移除')}</Act>{/snippet}</Row></div>{/each}
  {#if can.attach}<ToggleRow id="{row}attach" label={t('展开文本附件')} sub={t('附件全文随消息发送')} on={s.attach} onchange={(v) => desk.put({ attach: v })} {...desk.op('attach')} />{/if}
</section>

{#if can.md || can.mem}<section class="lk-sec"><Title src="local" text={t('CLAUDE.md 与记忆')} />
  {#if can.md}<ChoiceRow id="{row}md" label="CLAUDE.md" as="menu" options={MDS()} value={s.md} flash={k.flash === 'md'} onchange={(v) => { desk.put({ md: v }); if (v !== 'none') seek('md:'); }} {...desk.op('md')} />{/if}
  {#if can.mem}<ChoiceRow id="{row}mem" label={t('记忆')} sub={s.mem === 'all' ? t('记忆有改动时，提示缓存失效一次') : ''} as="menu" options={MEMS()} value={s.mem} flash={k.flash === 'mem'} onchange={(v) => { desk.put({ mem: v }); if (v !== 'none') seek('mem'); }} {...desk.op('mem')} />{/if}
</section>{/if}

{#if can.tools}<Section title={t('工具')} desc={t('工具范围不同的预设仅可在新对话中选用。')}>
  <ChoiceRow id="{row}tools" label={t('可用工具')} as="menu" options={TOOLS()} value={s.tools} onchange={(v) => desk.put({ tools: v })} {...desk.op('tools')} />
  {#if can.skills}<ToggleRow id="{row}skills" label={t('技能、插件与子 agent')} on={s.skills && s.tools === 'all'} disabled={s.tools !== 'all'} onchange={(v) => desk.put({ skills: v })} {...desk.op('skills')} />{/if}
</Section>{/if}
<style>.add { padding: 2px 0 12px; }</style>
