<script>
  // 主页布局：每个入口一行，图标、名字、上移下移、显示不显示。次序就是主页上的次序；超出 8 格的写明位于「更多」中。
  import { flip } from 'svelte/animate';
  import { t } from '../../lib/i18n.js';
  import { bezier } from '../../lib/motion.js';
  import { DUR, Empty, Order, Row, Switch, reduced } from '../ui.js';
  import { homeEntries } from '../adapters/home.svelte.js';
  import { act, viewCell, write } from '../write.svelte.js';
  const list = $derived(homeEntries()), EASE = bezier(0.2, 0, 0, 1);
</script>

{#each list as e, i (e.id)}
  {@const on = !!viewCell('home.shown', { item: e.id })?.value}
  <div animate:flip={{ duration: reduced() ? 0 : DUR.base, easing: EASE }}>
    <Row id="home.entry:{e.id}" label={e.title} sub={e.sub} off={!on}>
      {#snippet lead()}<span class="ic" class:dim={!on} aria-hidden="true">{#if e.icon.src}<img src={e.icon.src} alt="" draggable="false" />{:else}{@html e.icon.svg}{/if}</span>{/snippet}
      {#snippet trail()}
        <Order label={e.title} first={!i} last={i === list.length - 1} onmove={(d) => act(d < 0 ? 'home.up' : 'home.down', { item: e.id })} />
        <Switch {on} label={t('在主页显示「{name}」', { name: e.title })} onchange={(v) => write('home.shown', v, { item: e.id })} />
      {/snippet}
    </Row>
  </div>
{:else}<Empty text={t('暂无可添加到主页的入口')} />{/each}

<style>
  .ic { display: grid; place-items: center; width: 24px; height: 24px; color: var(--lk-ink); transition: opacity 200ms; }
  .ic.dim { opacity: .45; }
  .ic img { width: 22px; height: 22px; object-fit: contain; }
  .ic :global(svg) { width: 20px; height: 20px; }
</style>
