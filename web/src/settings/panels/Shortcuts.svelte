<script>
  // 快捷键：清单照客户端给的分组排。点组合键开始录入，直接按出想要的键；Esc 取消。
  // 急停在客户端里是两条，执行的是同一件事，并成一行、并排两个组合键。
  import { t, tr } from '../../lib/i18n.js';
  import { Act, Row, Section } from '../ui.js';
  import { reloadAdapter } from '../adapters/index.js';
  import { shortcutGroups, shortcutsLoad, troubleOf } from '../adapters/keys.svelte.js';
  import { recheck, reset, viewCell, write } from '../write.svelte.js';
  import Recorder from './shortcuts/Recorder.svelte';

  const STOP = ['stop-local-pc', 'stop-remote-control'];
  const groups = $derived(shortcutGroups().map((g) => {
    const both = g.items.filter((x) => STOP.includes(x.id));
    const one = (x) => ({ id: x.id, label: tr(x.label), items: [x] });
    return { ...g, rows: both.length < 2 ? g.items.map(one) : [...g.items.filter((x) => !both.includes(x)).map(one), { id: 'stop', label: t('急停'), items: both }] };
  }));
  const cell = (x) => viewCell(`keys.${x.id}`);
  const busy = (c) => c?.state === 'saving' || c?.state === 'waiting';
  const now = (x) => { const c = cell(x); return String((busy(c) ? c?.next : null) ?? c?.value ?? ''); };
  /** 一行的状态：正在写、没写成，先说这个；都没事再说按下去为什么没反应 */
  function said(row) {
    const bad = row.items.map((x) => ({ x, c: cell(x) })).find(({ c }) => c?.state !== 'ok');
    const who = (x) => (row.items.length > 1 ? tr(x.label) + '：' : '');
    if (bad?.c?.state === 'failed') return { state: 'rejected', error: who(bad.x) + (bad.c.error || '') };
    if (bad?.c?.state === 'unverified') return { state: 'unverified', onrecheck: () => recheck(`keys.${bad.x.id}`) };
    if (bad?.c) return { state: bad.c.state };
    const x = row.items.find((y) => troubleOf(y));
    return x ? { state: 'broken', error: who(x) + troubleOf(x) } : {};
  }
  /** 正在录哪一条 */
  let rec = $state('');
</script>

{#if shortcutsLoad() === 'loading'}{#each { length: 4 } as _, i (i)}<Row loading />{/each}
{:else if shortcutsLoad() === 'failed'}<div role="alert"><Row label={t('读取失败')}>{#snippet trail()}<Act onclick={() => reloadAdapter('keys')}>{t('重试')}</Act>{/snippet}</Row></div>
{:else}
  {#each groups as g (g.id)}
    <Section title={g.rows.length === 1 && g.rows[0].label === g.label ? '' : g.label}>
      {#each g.rows as r (r.id)}
        {@const solo = r.items.length === 1 ? r.items[0] : null}
        <Row label={r.label} tallText={!!solo} {...said(r)} onreset={solo && cell(solo)?.changed && rec !== solo.id ? () => reset(`keys.${solo.id}`) : null}>
          {#snippet trail()}
            <span class="ks">{#each r.items as x (x.id)}
              <span class="k" data-row="keys.{x.id}">
                <Recorder label={tr(x.label)} value={now(x)} pending={busy(cell(x))} bad={!!troubleOf(x)} changed={!!cell(x)?.changed} on={rec === x.id}
                  onopen={() => (rec = x.id)} onclose={() => { if (rec === x.id) rec = ''; }} onrecord={(v) => write(`keys.${x.id}`, v)} onreset={() => reset(`keys.${x.id}`)} />
              </span>{/each}</span>
          {/snippet}
        </Row>
      {/each}
    </Section>
  {/each}
{/if}

<style>
  .ks { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px 14px; }
  .k { position: relative; display: inline-flex; border-radius: 10px; }
</style>
