<script>
  // 说明面板：当前动作逐条细节（落在当前时刻的那几条亮起，点一条跳到它开始的那一刻）、调参、怎么看。
  import Seg from './Seg.svelte';
  import { ICONS } from './icons.js';

  let {
    heading = '', notes = [], t = 0, live = false, onnote, tabs = null, tab = null, ontab,
    params = [], values = {}, onparam, onresetparams, help = [], sheet = false, onclose,
  } = $props();

  const KIT_HELP = [
    '演一遍：按当前速度从头演选中的动作；1× 时时钟不插手，时序和正式版一样。',
    '逐帧：画面停住，用两侧的键一帧一帧走；拖时间轴会从头重演到那一刻，同一时刻每次画面一样。',
    '卡顿仿真：模拟手机主线程掉帧。画面在这里撕开、边缘来回跳，说明同一块画面被两只表分头驱动。',
    '快捷键：R 演一遍，P 逐帧，逗号 / 句号 上一帧 / 下一帧。',
  ];
  const on = (n) => live && n[0] >= 0 && t >= n[0] && t <= n[1];
  const fmt = (n) => (n[0] < 0 ? '全程' : `${n[0]}–${n[1]}`);
  let copied = $state(false);
  async function copy() {
    const text = JSON.stringify(values, null, 2);
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      document.body.append(ta); ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }
    copied = true;
    setTimeout(() => (copied = false), 1400);
  }
  const optsOf = (p) => (p.options || []).map((o) => (typeof o === 'object' ? o : { id: o, label: String(o) }));
  const numFmt = (p, v) => (p.format ? p.format(v) : `${+(+v).toFixed(p.digits ?? (String(p.step ?? 1).split('.')[1]?.length || 0))}${p.unit || ''}`);
</script>

<aside class="panel" class:sheet aria-label="说明">
  {#if sheet}<div class="grab"><button type="button" onclick={onclose} aria-label="收起说明"></button></div>{/if}
  <div class="scroll">
    {#if notes.length || heading}
      <section>
        <header>
          <h2>{heading}</h2>
          {#if tabs}<Seg items={tabs} value={tab} onchange={ontab} label="看哪一版的说明" dense />{/if}
        </header>
        {#if notes.length}
          <ol class="notes">
            {#each notes as n, i (i)}
              <li class:on={on(n)}>
                <button type="button" onclick={() => n[0] >= 0 && onnote?.(n[0])} disabled={n[0] < 0} title={n[0] >= 0 ? '跳到这一刻' : ''}>
                  <span class="rg">{fmt(n)}</span><span class="tx">{n[2]}</span>
                </button>
              </li>
            {/each}
          </ol>
        {:else}
          <p class="empty">这个动作没有写说明。</p>
        {/if}
      </section>
    {/if}

    {#if params.length}
      <section>
        <header>
          <h2>参数</h2>
          <div class="acts">
            <button type="button" class="mini" onclick={onresetparams} title="恢复默认">{@html ICONS.reset}</button>
            <button type="button" class="mini" onclick={copy} title="复制参数（JSON）">{@html copied ? ICONS.check : ICONS.copy}</button>
          </div>
        </header>
        <div class="params">
          {#each params as p, i (p.id)}
            {#if p.group && p.group !== params[i - 1]?.group}<h3 class="grp">{p.group}</h3>{/if}
            {#if p.type === 'color'}
              <label class="prow sw">
                <span class="pl">{p.label}<em>{values[p.id]}</em></span>
                <input type="color" class="color" value={values[p.id]} oninput={(e) => onparam(p.id, e.currentTarget.value)} />
              </label>
            {:else if typeof p.value === 'boolean'}
              <label class="prow sw">
                <span class="pl">{p.label}</span>
                <input type="checkbox" role="switch" checked={!!values[p.id]} onchange={(e) => onparam(p.id, e.currentTarget.checked)} />
              </label>
            {:else if p.options && optsOf(p).length > 5}
              <label class="prow">
                <span class="pl">{p.label}</span>
                <select value={values[p.id]} onchange={(e) => { const o = optsOf(p).find((x) => String(x.id) === e.currentTarget.value); onparam(p.id, o ? o.id : e.currentTarget.value); }}>
                  {#each optsOf(p) as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
                </select>
              </label>
            {:else if p.options}
              <div class="prow col">
                <span class="pl">{p.label}</span>
                <Seg items={optsOf(p)} value={values[p.id]} onchange={(v) => onparam(p.id, v)} label={p.label} dense />
              </div>
            {:else}
              <label class="prow col">
                <span class="pl">{p.label}<em>{numFmt(p, values[p.id])}</em></span>
                <input type="range" min={p.min ?? 0} max={p.max ?? 1} step={p.step ?? 0.01} value={values[p.id]} oninput={(e) => onparam(p.id, +e.currentTarget.value)} />
              </label>
            {/if}
            {#if p.hint}<p class="hint">{p.hint}</p>{/if}
          {/each}
        </div>
      </section>
    {/if}

    <section>
      <header><h2>怎么看</h2></header>
      <ul class="help">
        {#each [...help, ...KIT_HELP] as h, i (i)}<li>{h}</li>{/each}
      </ul>
    </section>
  </div>
</aside>

<style>
  .panel { display: flex; flex-direction: column; min-height: 0; border-radius: 20px; background: var(--k-cap); backdrop-filter: blur(22px) saturate(1.5);
    -webkit-backdrop-filter: blur(22px) saturate(1.5); box-shadow: var(--k-shadow), inset 0 0 0 .5px var(--k-hair); overflow: hidden; }
  .panel.sheet { border-radius: 22px 22px 0 0; }
  .grab { display: flex; justify-content: center; padding: 6px 0 0; }
  .grab button { width: 44px; height: 18px; border: 0; background: none; cursor: pointer; position: relative; }
  .grab button::after { content: ''; position: absolute; left: 8px; right: 8px; top: 7px; height: 4px; border-radius: 2px; background: var(--k-fg3); opacity: .6; }
  .scroll { overflow: auto; padding: 6px 6px 10px; overscroll-behavior: contain; }
  section { padding: 10px 10px 6px; }
  section + section { border-top: .5px solid var(--k-hair); }
  header { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; margin-bottom: 6px; }
  h2 { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .02em; color: var(--k-fg2); }
  .notes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .notes button { display: grid; grid-template-columns: 64px 1fr; gap: 8px; width: 100%; padding: 7px 8px; border: 0; border-radius: 10px; background: none; color: var(--k-fg2);
    font: inherit; font-size: 12.5px; line-height: 1.55; text-align: left; cursor: pointer; transition: background .2s, color .2s; }
  .notes button:disabled { cursor: default; }
  .notes button:hover:not(:disabled) { background: var(--k-hover); }
  .notes li.on button { background: var(--k-sel); color: var(--k-fg); box-shadow: var(--k-sel-shadow); }
  .rg { font: 11px/1.9 var(--k-mono); color: var(--k-fg3); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .on .rg { color: var(--k-fg2); }
  .empty { margin: 4px 8px; font-size: 12.5px; color: var(--k-fg3); }
  .acts { display: flex; gap: 2px; }
  .mini { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 0; border-radius: 999px; background: none; color: var(--k-fg2); cursor: pointer; }
  .mini:hover { background: var(--k-hover); color: var(--k-fg); }
  .params { display: flex; flex-direction: column; gap: 4px; padding: 0 8px; }
  .prow { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 32px; font-size: 12.5px; color: var(--k-fg); }
  .prow.col { flex-direction: column; align-items: stretch; gap: 2px; padding: 4px 0; }
  .pl { display: flex; justify-content: space-between; gap: 8px; }
  .pl em { font: 11.5px var(--k-mono); font-style: normal; color: var(--k-fg2); font-variant-numeric: tabular-nums; }
  .hint { margin: -2px 0 4px; font-size: 11.5px; line-height: 1.5; color: var(--k-fg3); }
  .grp { margin: 10px 0 2px; font-size: 11px; font-weight: 600; letter-spacing: .04em; color: var(--k-fg3); }
  .grp:first-child { margin-top: 0; }
  select { max-width: 160px; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; background: var(--k-hover); color: var(--k-fg); font: inherit; font-size: 12.5px; cursor: pointer; }
  .color { width: 36px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: none; cursor: pointer; }
  .prow input[type=range] { width: 100%; margin: 4px 0; accent-color: var(--k-ink); }
  .sw input { appearance: none; -webkit-appearance: none; position: relative; width: 36px; height: 22px; margin: 0; border-radius: 999px; background: var(--k-track); cursor: pointer; transition: background .2s; }
  .sw input::after { content: ''; position: absolute; left: 2px; top: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .25); transition: transform .25s cubic-bezier(.3, 1.3, .4, 1); }
  .sw input:checked { background: var(--k-ink); }
  .sw input:checked::after { transform: translateX(14px); background: var(--k-ink-fg); }
  .help { margin: 0; padding: 0 8px 0 24px; display: flex; flex-direction: column; gap: 6px; font-size: 12px; line-height: 1.6; color: var(--k-fg2); }
  button:focus-visible, input:focus-visible { outline: 1.5px solid var(--k-focus); outline-offset: 1px; }
</style>
