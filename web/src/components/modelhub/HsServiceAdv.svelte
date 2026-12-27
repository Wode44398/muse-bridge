<script>
  // 服务的「高级设置」：兼容项、输出上限字段名、超时、失败重试、鉴权方式、Responses 接口、自定义请求头——都按服务算（一个服务的所有模型共用）。
  // 兼容项是覆盖：「自动」= 按上游定（官方 Anthropic 一套、其余一套）；自动时实际是开是关写在控件下面一行，不塞进分段里
  // （塞进去的长字会把控件撑宽、把左边的说明挤成一字一行）。保存 = POST /update（compat / retries 给 null = 恢复自动）。
  // 对这个服务的协议没意义的项默认收起（例如 OpenAI 协议的服务用不上 cache_control），改过的除外；底下一行可以展开看。
  // 连接面板里的名字 / 地址 / Key 不在这里，各存各的。
  import HsSheet from './HsSheet.svelte';
  import { getContext } from 'svelte';
  import HsSeg from './HsSeg.svelte';
  import Pick from '../../look/Pick.svelte';
  import { G, svg, svcAdvDraft, svcAdvPayload, svcAdvProblem } from './HsKit.js';
  import { hub, hubPost, AGENT_NAME, PROTO_NAME } from '../../lib/modelHub.svelte.js';
  import { hubConfirm } from './confirm.svelte.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { t, tr } from '../../lib/i18n.js';

  let { svc, narrow = false, onclosed, onsaved } = $props();
  const look = getContext('hub-look');   // 新设置外壳里打开的：下拉换成多孔桥那一种

  // svelte-ignore state_referenced_locally
  let draft = $state(svcAdvDraft(svc));
  // svelte-ignore state_referenced_locally
  const base = JSON.stringify(svcAdvPayload(svcAdvDraft(svc)));
  const payload = $derived(svcAdvPayload(draft));
  const dirty = $derived(JSON.stringify(payload) !== base);
  const problem = $derived(svcAdvProblem(draft));
  const auto = $derived(svc?.compatAuto || {});
  const proto = $derived(svc?.kind || 'openai');
  let saving = $state(false);
  let err = $state('');
  let sheet = $state();
  let showIdle = $state(false);

  const onOff = (v) => (v ? t('开') : t('关'));
  // 自动时实际的值；某个 agent 的自动值和 Claude 不同（compatAuto.agents）时分开写：「Claude 关 · dimensio 开」
  const autoText = (k, who) => {
    const diff = (who || []).filter((a) => a !== 'claude' && typeof auto.agents?.[a]?.[k] === 'boolean' && auto.agents[a][k] !== !!auto[k]);
    if (!diff.length) return onOff(auto[k]);
    // Antigravity 走 Claude 那一套，自动值跟 Claude 一样，写在同一段里
    const same = ['claude', 'agy'].filter((a) => who.includes(a) && !diff.includes(a)).map((a) => AGENT_NAME[a]).join(t('、'));
    return [(same ? same + ' ' : '') + onOff(auto[k]), ...diff.map((a) => (AGENT_NAME[a] || a) + ' ' + onOff(auto.agents[a][k]))].join(' · ');
  };
  const TRI = $derived([{ value: 'auto', label: t('自动') }, { value: 'on', label: t('开') }, { value: 'off', label: t('关') }]);
  // 每项：对谁生效、在什么协议下才有意义
  const COMPAT = $derived([
    { k: 'slimBody', name: t('精简请求'), code: '', who: ['claude'], only: '',
      hint: t('移除官方 API 专属字段，例如上下文管理、服务端工具、output_config；建议对第三方端点开启') },
    { k: 'stripThinkingHistory', name: t('移除历史思考块'), code: 'thinking', who: ['claude'], only: '',
      hint: t('发送至上游前移除历史轮次中的思考内容；切换过模型且上游不接受其他服务商的思考块时开启') },
    { k: 'replayReasoning', name: t('回传推理内容'), code: 'reasoning_content', who: ['claude', 'dimensio'], only: 'openai',
      hint: t('在工具调用的后续请求中回传上一轮的思考原文；DeepSeek、Kimi 等模型在思考模式下缺少此内容时将返回 400') },
    { k: 'promptCaching', name: t('提示缓存'), code: 'cache_control', who: ['claude', 'dimensio'], only: 'anthropic',
      hint: t('为请求添加缓存标记，重复前缀按缓存价格计费，首字响应更快；不支持该字段的第三方服务开启后可能返回 400') },
    { k: 'stripBetas', name: t('移除 beta 请求头'), code: 'anthropic-beta', who: ['claude'], only: 'anthropic',
      hint: t('多数第三方服务不支持官方 beta 功能，携带时将返回 400；同时移除仅在 beta 下可用的字段') },
  ]);
  // 协议用不上、也没改过的收起来；改过的照常显示（好改回来）
  const idle = (c) => !!c.only && c.only !== proto && draft.compat[c.k] === 'auto';
  const compatShown = $derived(COMPAT.filter((c) => showIdle || !idle(c)));
  const idleN = $derived(COMPAT.filter(idle).length + (proto !== 'openai' && draft.field === 'auto' ? 1 : 0));
  const fieldShown = $derived(proto === 'openai' || draft.field !== 'auto' || showIdle);
  const idleProtos = $derived([...new Set([...COMPAT.filter(idle).map((c) => c.only), ...(proto !== 'openai' && draft.field === 'auto' ? ['openai'] : [])])].map((p) => PROTO_NAME[p] || p).join(t('、')));

  const fieldOpts = $derived([
    { value: 'auto', label: t('自动') + ' · ' + (auto.maxTokensField || 'max_tokens') },
    { value: 'max_tokens', label: 'max_tokens' },
    { value: 'max_completion_tokens', label: 'max_completion_tokens' },
  ]);
  // 只有 OpenAI 协议的服务可能自带 Responses 接口；别的协议网关一律转换
  const respNative = $derived(proto === 'openai');
  const respName = (v) => (v === 'native' ? t('透传') : t('转换'));
  const respOpts = $derived([
    { value: 'auto', label: t('自动') },
    { value: 'native', label: t('透传'), disabled: !respNative, title: respNative ? '' : t('仅 OpenAI 协议的服务支持透传') },
    { value: 'translate', label: t('转换') },
  ]);
  const AUTH = $derived([
    { value: 'bearer', label: 'Bearer' }, { value: 'x-api-key', label: 'x-api-key' },
    { value: 'goog', label: 'x-goog-api-key' }, { value: 'none', label: t('无鉴权') },
  ]);
  const whoText = (list) => list.map((a) => AGENT_NAME[a] || a).join(' · ');
  // agy 的外接模型走 Claude 代理那一套改写与重试（modules/agy/server/byok/）：Claude 认的项它也认
  const withAgy = (who) => (hub.agyHub && who.includes('claude') ? [...who, 'agy'] : who);

  function addHeader() { if (draft.headers.length < 20) draft.headers = [...draft.headers, { name: '', value: '' }]; }
  function removeHeader(i) { draft.headers = draft.headers.filter((_, j) => j !== i); }
  function resetAll() {
    draft = { ...draft, compat: Object.fromEntries(Object.keys(draft.compat).map((k) => [k, 'auto'])), field: 'auto', retries: '', timeout: '',
      ...('responses' in draft ? { responses: 'auto' } : {}) };
  }
  async function save() {
    if (saving || !dirty || problem) return;
    saving = true; err = '';
    try {
      const r = await hubPost('update', { id: svc.id, patch: payload });
      onsaved?.(r.service || null, r.warnings || []);
      showToast(t('已保存'), 'ok');
      sheet?.dismiss();
    } catch (e) { err = tr(e.message); }
    finally { saving = false; }
  }
  async function onclose() {
    if (!dirty || saving) return !saving;
    return hubConfirm(t('放弃未保存的更改？'), { danger: true, okLabel: t('放弃') });
  }
  const num = (s) => { const x = String(s ?? '').trim(); if (!x) return ''; const n = Number(x); return Number.isFinite(n) ? Math.round(n) : x; };
</script>

<!-- 一行：左边名字 + 说明，右边定宽的控件（控件不随文字变宽，左栏才不会被挤）；under = 控件下面的小字（自动时的实际值） -->
{#snippet row(name, code, hint, who, ctl, under = '', dim = false)}
  <div class="row" class:dim>
    <div class="lab">
      <div class="nm"><span class="nt">{name}</span>{#if code}<code>{code}</code>{/if}</div>
      {#if hint}<p class="hint">{hint}</p>{/if}
      {#if who?.length}<p class="who">{t('用于 {list}', { list: whoText(who) })}</p>{/if}
    </div>
    <div class="ctl">
      {@render ctl()}
      {#if under}<span class="under">{under}</span>{/if}
    </div>
  </div>
{/snippet}

{#snippet foot()}
  <button type="button" class="lnk" onclick={resetAll} disabled={saving}>{t('全部恢复自动')}</button>
  <span class="spx"></span>
  {#if err || problem}<span class="ferr" role="alert" title={err || problem}>{err || problem}</span>{/if}
  <button type="button" class="btn" onclick={() => sheet?.dismiss()} disabled={saving}>{t('取消')}</button>
  <button type="button" class="btn primary" class:busy={saving} disabled={!dirty || !!problem || saving} onclick={save}>{t('保存')}</button>
{/snippet}

<HsSheet bind:this={sheet} title={t('{name} 的高级设置', { name: svc.name })} sub={`${svc.host || ''} · ${PROTO_NAME[proto] || proto}`} page={{ title: svc.name, sub: [t('高级设置'), svc.host, PROTO_NAME[proto] || proto].filter(Boolean).join(' · ') }} {narrow} {onclose} {onclosed} {foot} width={680}>
  <section class="grp">
    <h4 class="gt">{t('兼容性')}</h4>
    <div class="card">
      {#each compatShown as c (c.k)}
        {@const off = !!c.only && c.only !== proto}
        {#snippet seg()}<div class="segw"><HsSeg label={c.name} options={TRI} value={draft.compat[c.k]} onchange={(v) => (draft.compat[c.k] = v)} /></div>{/snippet}
        {@render row(c.name, c.code, off ? t('仅适用于 {p} 协议', { p: PROTO_NAME[c.only] }) : c.hint, withAgy(c.who), seg,
          draft.compat[c.k] === 'auto' ? t('自动：{v}', { v: autoText(c.k, withAgy(c.who)) }) : '', off)}
      {/each}
      {#if fieldShown}
        {#snippet fsel()}{#if look?.()}<Pick label={t('输出上限字段')} options={fieldOpts} value={draft.field} onchange={(v) => (draft.field = v)} />{:else}<select class="sel mono" bind:value={draft.field} aria-label={t('输出上限字段')}>
          {#each fieldOpts as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
        </select>{/if}{/snippet}
        {@render row(t('输出上限字段'), '', proto !== 'openai' ? t('仅适用于 {p} 协议', { p: PROTO_NAME.openai }) : t('OpenAI 官方推理模型仅支持 max_completion_tokens'),
          withAgy(['claude', 'dimensio']), fsel, '', proto !== 'openai')}
      {/if}
      {#if 'responses' in draft && hub.codexHub}
        {#snippet rseg()}<div class="segw"><HsSeg label={t('Responses 接口')} options={respOpts} value={draft.responses} onchange={(v) => (draft.responses = v)} /></div>{/snippet}
        {@render row(t('Responses 接口'), '/responses',
          '', ['codex'], rseg, draft.responses === 'auto' ? t('自动：{v}', { v: respName(respNative ? svc?.responsesAuto : 'translate') }) : '')}
      {/if}
      {#if idleN > 0}
        <button type="button" class="more" aria-expanded={showIdle} onclick={() => (showIdle = !showIdle)}>
          <span>{showIdle ? t('收起 {n} 个不适用项', { n: idleN }) : t('另有 {n} 项仅适用于 {p} 协议', { n: idleN, p: idleProtos })}</span>
          <span class="chev" class:up={showIdle} aria-hidden="true">{@html svg(G.chev, 1.8)}</span>
        </button>
      {/if}
    </div>
  </section>

  <section class="grp">
    <h4 class="gt">{t('请求')}</h4>
    <div class="card">
      {#snippet tmo()}<div class="numf"><input type="number" min="10" max="1800" placeholder="600" value={draft.timeout} oninput={(e) => (draft.timeout = num(e.currentTarget.value))} aria-label={t('超时')} /><span class="unit">{t('秒')}</span></div>{/snippet}
      {@render row(t('超时'), '', '', withAgy(['claude', 'dimensio']), tmo, draft.timeout === '' ? t('默认 600 秒') : '')}
      {#snippet rtr()}<div class="numf"><input type="number" min="0" max="5" placeholder="1" value={draft.retries} oninput={(e) => (draft.retries = num(e.currentTarget.value))} aria-label={t('失败重试')} /><span class="unit">{t('次')}</span></div>{/snippet}
      {@render row(t('失败重试'), '', '', withAgy(['claude']), rtr, draft.retries === '' ? t('自动：{v}', { v: 1 }) : '')}
      {#snippet ath()}{#if look?.()}<Pick label={t('鉴权方式')} options={AUTH} value={draft.authStyle} onchange={(v) => (draft.authStyle = v)} />{:else}<select class="sel" bind:value={draft.authStyle} aria-label={t('鉴权方式')}>
        {#each AUTH as a (a.value)}<option value={a.value}>{a.label}</option>{/each}
      </select>{/if}{/snippet}
      {@render row(t('鉴权方式'), '', '', withAgy(['claude', 'dimensio']), ath)}
    </div>
  </section>

  <section class="grp">
    <h4 class="gt">{t('自定义请求头')}</h4>
    <div class="card hcard">
      <p class="hint hlead">{t('随每个请求发送。鉴权头、Host 等由 Bridge 管理，不可自定义。')}</p>
      {#each draft.headers as h, i (i)}
        <div class="hr">
          <input class="in mono" placeholder="X-Header" spellcheck="false" autocomplete="off" bind:value={h.name} aria-label={t('请求头名')} />
          <input class="in mono" placeholder={t('值')} spellcheck="false" autocomplete="off" bind:value={h.value} aria-label={t('请求头值')} />
          <button type="button" class="ib" aria-label={t('移除')} title={t('移除')} onclick={() => removeHeader(i)}>{@html svg(G.trash)}</button>
        </div>
      {/each}
      {#if draft.headers.length < 20}<button type="button" class="add" onclick={addHeader}>{@html svg(G.plus)}{t('添加请求头')}</button>{/if}
    </div>
  </section>
  {#if narrow && (err || problem)}<p class="berr" role="alert">{err || problem}</p>{/if}
</HsSheet>

<style>
  .grp { margin-top: 22px; }
  .grp:first-child { margin-top: 14px; }
  .gt { margin: 0 0 8px 4px; font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--st-muted); }
  .card { border-radius: 14px; box-shadow: inset 0 0 0 1px var(--st-line); padding: 0 18px; }
  :global(.narrow) .card { background: var(--st-surface); box-shadow: none; border-radius: 16px; padding: 0 16px; }

  /* 一行 = 左栏（名字、说明）+ 右栏定宽控件；左栏至少 220 宽，再窄就上下排（见下面的 media） */
  .row { display: grid; grid-template-columns: minmax(220px, 1fr) var(--ctl-w, 212px); gap: 6px 28px; align-items: center; padding: 14px 0; }
  .row + .row { border-top: 1px solid var(--st-hair); }
  .row.dim .lab { opacity: .6; }
  .nm { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; }
  .nt { font-size: 14px; font-weight: 500; color: var(--text); }
  .nm code { font-family: ui-monospace, "Cascadia Code", "SF Mono", Consolas, monospace; font-size: 11.5px; color: var(--st-muted); }
  .hint { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--st-muted); text-wrap: pretty; }
  .who { margin: 3px 0 0; font-size: 11.5px; color: color-mix(in srgb, var(--st-muted) 80%, transparent); }
  .ctl { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-width: 0; }
  .segw { width: 100%; }
  .under { font-size: 11.5px; line-height: 1.4; color: var(--st-muted); text-align: right; font-variant-numeric: tabular-nums; }

  .numf { display: flex; align-items: center; height: 34px; border-radius: 9px; background: var(--st-field); box-shadow: inset 0 0 0 1px var(--st-line); overflow: hidden; }
  .numf:focus-within { box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--text) 55%, transparent); }
  .numf input { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; color: var(--text); font: inherit; font-size: 13.5px; padding: 0 10px; text-align: right; font-variant-numeric: tabular-nums; }
  .numf input::placeholder { color: var(--st-muted); }
  .unit { padding: 0 12px 0 2px; font-size: 12.5px; color: var(--st-muted); }
  .sel, .in { height: 34px; box-sizing: border-box; padding: 0 10px; border: 0; border-radius: 9px; background: var(--st-field); color: var(--text); box-shadow: inset 0 0 0 1px var(--st-line);
    font: inherit; font-size: 13.5px; outline: none; min-width: 0; width: 100%; }
  .sel.mono, .in.mono { font-family: ui-monospace, "Cascadia Code", "SF Mono", Consolas, monospace; font-size: 12.5px; }
  .sel:focus, .in:focus { box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--text) 55%, transparent); }

  .more { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: calc(100% + 36px); margin: 0 -18px; padding: 11px 18px; box-sizing: border-box;
    border: 0; border-top: 1px solid var(--st-hair); border-radius: 0 0 14px 14px; background: transparent; color: var(--st-muted); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
  @media (hover: hover) { .more:hover { color: var(--text); background: var(--st-hover); } }
  .chev { display: grid; place-items: center; width: 16px; height: 16px; transition: transform var(--mo-quick) var(--ea-std); }
  .chev :global(svg) { width: 14px; height: 14px; }
  .chev.up { transform: rotate(180deg); }

  .hcard { padding-top: 12px; padding-bottom: 12px; display: flex; flex-direction: column; gap: 8px; }
  .hlead { margin: 0 0 2px; }
  .hr { display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, 1.4fr) 34px; gap: 6px; align-items: center; }
  .ib { width: 34px; height: 34px; display: grid; place-items: center; border: 0; border-radius: 8px; background: transparent; color: var(--st-muted); cursor: pointer; }
  .ib :global(svg) { width: 16px; height: 16px; }
  @media (hover: hover) { .ib:hover { background: var(--st-hover); color: var(--text); } }
  .add { align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px 0 8px; margin-left: -8px; border: 0; border-radius: 8px; background: transparent;
    color: var(--st-text2); font: inherit; font-size: 13px; cursor: pointer; }
  .add :global(svg) { width: 15px; height: 15px; }
  @media (hover: hover) { .add:hover { background: var(--st-hover); color: var(--text); } }
  .berr { margin: 12px 0 0; font-size: 13px; color: var(--pm-red); }

  .spx { flex: 1; }
  .ferr { min-width: 0; max-width: 46%; font-size: 12.5px; color: var(--pm-red); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lnk { height: 32px; padding: 0 8px; margin-left: -8px; border: 0; border-radius: 8px; background: transparent; color: var(--st-muted); font: inherit; font-size: 13px; cursor: pointer; }
  @media (hover: hover) { .lnk:hover:not(:disabled) { background: var(--st-hover); color: var(--text); } }
  .btn { height: 34px; padding: 0 16px; border: 0; border-radius: 9px; background: var(--st-seg); color: var(--text); font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer;
    transition: background-color var(--mo-micro) var(--ea-fade), opacity var(--mo-micro) var(--ea-fade), transform var(--mo-tap) var(--ea-std); }
  @media (hover: hover) { .btn:hover:not(:disabled) { background: var(--st-sel); } }
  .btn:active:not(:disabled) { transform: scale(.96); }
  .btn:disabled { opacity: .45; cursor: default; }
  .btn.primary { background: var(--st-primary); color: var(--st-primary-ink); }
  .btn.busy { opacity: .7; }
  .btn:focus-visible, .lnk:focus-visible, .add:focus-visible, .ib:focus-visible, .more:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--text); }

  /* 窄：上下排，控件整行宽；自动时的实际值靠左 */
  @media (max-width: 699px) {
    .row { grid-template-columns: minmax(0, 1fr); gap: 10px; }
    .under { text-align: left; }
    .hr { grid-template-columns: minmax(0, 1fr) 44px; }
    .hr .in:nth-child(2) { grid-column: 1; grid-row: 2; }
    .hr .ib { grid-row: 1 / span 2; grid-column: 2; }
    .btn { height: 44px; padding: 0 18px; font-size: 15px; border-radius: 12px; }
    .numf, .sel, .in { height: 44px; border-radius: 12px; font-size: 15px; }
    .ferr { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .chev { transition: none; } }
</style>
