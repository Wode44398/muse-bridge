<script>
  // i18n-ignore-file（开发专用页，不翻译）
  // 成员桥与一个实例的详情：Bridge + Tide 接在一起的样子
  import { untrack } from 'svelte';
  import { AWAY, Act, Amount, Bridge, Float, Back, HOT, Head, LADDER, Name, Page, Pill, SOFT, Scales, Section, Row, Spring, Stepper, Tide, TableRow, Todo, Glyph, blend, camber, coarse, clamp, lerp, stateText, stoneFor, useLook, reduced } from '../index.js';
  import { AS_OF, HOSTS, METRICS, NOW, RANGES, amount, history, instances, pair, quotaAt, rung, totalOf, weight } from './data.js';
  let { W, q } = $props();
  const lk = useLook(), N = q.get('n') ?? '9', phone = $derived(lk.phone);
  let items = $state(N === 'empty' ? [] : instances(N === 'small' || N === 'states' ? N : +N)), metric = $state(q.get('m') ?? 'mem'), sel = $state(null), zoom = $state(false), hot = $state(null), busy = $state({}), range = $state(q.get('range') ?? '24h'), at = $state(null), draft = $state(null), scrolled = $state(0), H = $state(0), br = $state(), bk = $state();
  const stale = q.get('read') === 'stale', loading = q.get('read') === 'load', HO = HOSTS[N === 'small' ? 'small' : 'big'], TOT = totalOf(HO), cam = new Spring(0, SOFT);
  const pad = $derived(phone ? 20 : Math.max(40, (W - 1060) / 2)), Y = $derived(phone ? 292 : 318), R = $derived(phone ? 76 : 140), cur = $derived(items.find((i) => i.id === sel));
  const stone = $derived(stoneFor(Math.max(1e-6, ...items.map((i) => weight(i, metric))), LADDER[metric]));
  let seq = $state.raw([]); $effect.pre(() => { const L = items; untrack(() => (seq = camber(L, seq, (i) => i.q.mem))); });   // 带着上一次的先后：改了配额、加了人，原来的几孔不换位置
  const live = (i) => i.st !== 'unknown' && i.st !== 'archived' && (metric === 'sto' || i.st === 'running'), uOf = (i) => (live(i) && i.q[metric] ? i.use[metric] / i.q[metric] : null);
  const list = $derived(items.map((i) => ({ id: i.id, name: i.name, st: i.st, w: weight(i, metric), u: uOf(i), bare: metric === 'sto' && !i.q.sto, laid: i.st === 'starting' ? i.laid ?? .5 : undefined })));
  const notes = $derived(items.filter((i) => i.attn).map((i) => ({ id: i.id, name: i.name, sev: i.attn.sev, short: i.attn.short, act: busy[i.id] ? '正在保存…' : i.attn.act, busy: !!busy[i.id] })));
  // 三条读数跟着图走：回看时三项一起变成那一刻的，那一刻没有记录就写「无记录」；改配额的草稿时写草稿
  const heads = $derived(METRICS.map((m) => {
    if (!cur) { const v = items.reduce((n, i) => n + weight(i, m.id), 0), p = pair(m.id, v, TOT[m.id]); return { id: m.id, label: m.label, p: TOT[m.id] ? v / TOT[m.id] : 0, n: p.used, unit: `/ ${p.quota} ${p.unit}` }; }
    if (at?.kind === 'none') return { id: m.id, label: m.label, p: 0, n: '', unit: '无记录' };
    const v = at ? (at.kind === 'off' && m.id !== 'sto' ? 0 : blend(history(cur)[m.id], at.hours, coarse(RANGES.find((r) => r.id === range).h))?.v ?? 0) : cur.use[m.id], all = at ? quotaAt(cur, m.id, at.hours) : m.id === metric && draft ? draft : cur.q[m.id], p = pair(m.id, v, all);
    return { id: m.id, label: m.label, p: all ? v / all : 0, n: p.used, unit: all ? `/ ${p.quota} ${p.unit}` : p.unit, hot: !!all && v / all >= HOT };
  }));
  const quota = $derived(cur?.q[metric] ?? 0), want = $derived(draft ?? quota), seen = $derived(at?.quota ?? want);
  const lens = $derived(cur ? { ratio: at ? at.ratio : 1, n: seen ? seen / stoneFor(seen, LADDER[metric]) : 1, u: at ? at.u : undefined, scale: draft ? quota / draft : 1, word: at ? { none: '无记录', off: '未运行' }[at.kind] ?? '' : live(cur) ? '' : stateText(cur.st), tone: cur.st === 'error' ? 'err' : cur.st === 'expired' ? 'warn' : '' } : null);
  const left = $derived.by(() => { const n = Math.max(0, TOT[metric] - items.reduce((s, i) => s + weight(i, metric), 0)); return n ? { n: +(n / (metric === 'mem' ? 1024 : 1)).toFixed(1), unit: metric === 'cpu' ? '核' : 'GB' } : null; });
  const dims = (w) => { const p = amount(metric, w); return p.unit === 'MB' && N !== 'small' ? +(w / 1024).toFixed(2) : p.n; };
  export function open(id) { sel = id; at = null; draft = null; cam.set(1, { o: SOFT }); }
  export function close() { cam.set(0, { o: AWAY }); }
  $effect(() => { if (cam.v === 0 && cam.to === 0) sel = null; });
  $effect(() => { const id = q.get('open'); if (id) { sel = id; cam.jump(1); if (q.get('draft')) draft = rung(metric, items.find((i) => i.id === id).q[metric], 1); } else if (q.has('enter') && !reduced()) br?.enter(); if (q.get('zoom')) zoom = true; });
  $effect(() => { if (cur && bk) untrack(() => { if (document.activeElement !== document.body) bk.focus(); }); });   // 推近之后焦点放到返回上；收回来由 Bridge 还给原来那一孔
  let td = $state(); $effect(() => { const k = q.get('peek'); if (k && td) { const f = setTimeout(() => td.peek(+k), 300); return () => clearTimeout(f); } });
  function fix(id) {
    const it = items.find((i) => i.id === id); if (busy[id]) return;
    if (it.st === 'error' || it.st === 'asleep') { it.attn = null; it.st = 'starting'; it.laid = 0; let k = 0; const f = setInterval(() => { k += 1 / 6; if (k > .99) { clearInterval(f); it.st = 'running'; it.use.mem = .4 * it.q.mem; } else it.laid = k * .86; }, 500); return; }
    busy[id] = true; setTimeout(() => { busy[id] = false; if (it.st === 'expired') it.st = 'stopped'; else if (it.attn?.fix === 'raise') it.q.mem = Math.min(HO.max.mem, it.q.mem * 1.5); it.attn = null; }, 620);
  }
</script>

<Page y={Y} {pad} hd={phone ? 72 : 74} bind:scrolled>
  {#if !cur || cam.v < .5}<div style:opacity={clamp(1 - cam.v * 2.3)}><Head title="成员" subs={[`${items.filter((i) => i.st === 'running').length} 个运行中`, '可再运行 5 个']} /></div>
  {:else}<div style:opacity={clamp((cam.v - .4) / .5)}><Head title={cur.name} subs={[cur.login, { text: stateText(cur.st), tone: cur.st === 'error' ? 'err' : '' }]} /></div>{/if}
  {#if items.length && !loading}<div class="lk-resw"><Scales items={heads} value={metric} label="资源" onpick={(m) => (metric = m)} /></div>{/if}
  <Bridge bind:this={br} items={list} {seq} total={TOT[metric]} each={HO.def[metric]} {stone} {W} {pad} {Y} {notes} {stale} {loading} {zoom} {dims} left={stale ? null : left} capText="整机 {pair(metric, null, TOT[metric]).quota} GB" bind:hot bind:height={H} intro={q.has('enter')}
    sel={sel} cam={cam.v} focus={{ x: W - pad - R, R, h: Y + R + 60, line: phone ? 0 : R + 28 }} hd={74} {lens} label="整机资源分配" onopen={open} onrest={() => (zoom = true)} onact={fix}>
    {#snippet behind(g)}{#if cur}<Tide bind:this={td} {...g} pad={pad} id={metric} data={history(cur)[metric]} {quota} draft={draft} log={cur.log[metric] ?? []} span={RANGES.find((r) => r.id === range).h} now={+NOW} edge={stale ? AS_OF : 0} marks={cur.bk.map((b) => ({ id: b.id, h: b.ago }))} fmt={(v) => { const p = amount(metric, v); return `${p.n} ${p.unit}`; }} bind:at />{/if}{/snippet}
  </Bridge>
  {#if cur && cam.v > .4}
    <div style="position:absolute;left:{W - pad - R - (phone ? 0 : 0)}px;width:{R * 2}px;top:calc({Y + R * .4}px + var(--lk-top))" class="lk-ford"><Pill on={!live(cur) && !at} label="启动实例" tight={phone} onclick={() => fix(cur.id)} /></div>
    <div style="position:absolute;left:{W - pad - R - 62}px;width:124px;top:calc({Y + R + 6}px + var(--lk-top));display:flex;justify-content:center;opacity:{clamp((cam.v - .4) / .5)}"><Stepper value={want} min={256} max={HO.max[metric]} next={(v, d) => rung(metric, v, d)} show={(v) => amount(metric, v)} label="配额" onchange={(v) => (draft = v === quota ? null : v)} /></div>
  {/if}
  <div class="lk-flow after wide" style:opacity={cur ? clamp((cam.v - .4) / .5) : 1}>
    {#if cur}
      <div style="display:flex;gap:20px;margin:{phone ? 4 : 0}px 0 20px">{#each RANGES as r (r.id)}<Act disabled={range === r.id} onclick={() => (range = r.id)}>{r.label}</Act>{/each}</div>
      <Section title="备份">{#snippet act()}<Act>创建备份</Act>{/snippet}{#each cur.bk as b (b.id)}<Row label={b.at} value="{b.gb} GB" />{/each}</Section>
    {:else if !loading}
      {#if phone}<Todo items={notes} {stale} onopen={open} onact={fix} />{/if}
      {#if zoom}<div style="margin:0 0 8px"><Act onclick={() => (zoom = false)}>显示全部成员</Act></div>{/if}
      {#each items.slice(0, 12) as it (it.id)}{@const p = pair(metric, live(it) ? it.use[metric] : null, it.q[metric])}
        <TableRow cols="36px minmax(0,1fr) 120px 110px" narrow="38px minmax(0,1fr) auto" two={phone} hov={hot === it.id} onhover={(v) => (hot = v ? it.id : null)} onclick={() => open(it.id)}><Glyph st={it.st} u={uOf(it)} {stale} /><Name name={it.name} sub={it.login} />{#if !phone}<span class="lk-qy" class:err={it.attn?.sev === 'critical'} class:warn={it.attn && it.attn.sev !== 'critical'}>{it.attn?.short ?? stateText(it.st)}</span>{/if}<Amount used={p.used} all={p.quota ?? '—'} unit={p.unit} hot={uOf(it) >= HOT} /></TableRow>{/each}
    {/if}
  </div>
</Page>
{#if cur}<Float at="tl"><Back bind:this={bk} title={cur.name} show={phone && scrolled > 34} onclick={close} /></Float>{/if}
