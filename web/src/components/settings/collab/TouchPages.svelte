<script>
  // 设置 ›「协作」的手机 / 网页样子（iOS 外壳 components/Settings.svelte 的推入页；宽屏双栏时在右栏）。一页一个 pid：
  //   'collab'                       协作空间（已开的：进详情 + 开关）、其余工作空间（开关）、其他文件夹、各 agent 适合的任务
  //   'collab:sp:<键>'               某个协作空间：文件夹、参与的 agent、派发前确认、上限、记忆目录、关闭协作
  //   'collab:lim:<上限>:<键>'       上限的选择页（宽屏不推这一页，从行尾的值长出选择菜单）
  //   'collab:hints'                 各 agent 适合的任务
  // 只用设置页现成的东西：kit.css 的分组卡与行、Toggle、调用策略入口那种「行 + 开关」的组合行、推入选择页 / PickMenu、
  // 选文件夹的 ProjectPicker（电脑客户端连本机时用系统的选择框）。状态与动作在 ./store.svelte.js，这里只画。
  import { useSettings } from '../ios/ctx.js';
  import Sym from '../../ios27/Sym.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import ProjectPicker from '../../ProjectPicker.svelte';
  import AgentMark from './AgentMark.svelte';
  import { hasNativePickDirectory, nativePickDirectory } from '../../../lib/nativeDesktop.js';
  import { hub, collabOn } from '../../../lib/collab/hub.svelte.js';
  import { requestGoal } from '../../collab/goalRequest.svelte.js';
  import { agentName } from '../../../lib/collab/agents.js';
  import { t } from '../../../lib/i18n.js';
  import {
    collabSet as C, rk, limitName, memorySourceName, collabRows, collabAgents, memOf, loadMemory, viewEntry, closing,
    toggleSpace, addSpace, setAgent, setAskFirst, setDebug, setLimit, resetLimits, setMemoryDir, turnOffSpace, saveHint,
  } from './store.svelte.js';
  import {
    parsePid, pidSpace, pidLimit, PID_HINTS, rowOf, limitKeys, effectiveLimits, limitChanged, anyLimitChanged, limitOptions,
    agentOn, lastAgent, memoryView, midPath, hintDirty, HINT_MAX,
  } from './core.js';

  let { pid = 'collab' } = $props();
  const S = useSettings();
  const { nav } = S;

  const P = $derived(parsePid(pid) || { page: 'list', key: '', limit: '' });
  const R = $derived(collabRows());
  const row = $derived(P.key ? rowOf(R, P.key) : null);
  const keys = $derived(limitKeys(C.defaults, C.range));
  const loading = $derived(!hub.ready && !R.on.length && !R.off.length);

  // 详情页露面（或换了一个空间）时问一次记忆状态：越界（boundary）只有它说得出来
  // （只跟路径这个字符串走：登记每次重拉都换一份新对象，跟着 row 走会每写一次就多问一遍）
  const memPath = $derived(row && row.on && P.page === 'space' ? row.path : '');
  $effect(() => { if (memPath) loadMemory(memPath); });

  // 上限：手机上推入选择页；宽屏从行尾的当前值长出选择菜单（外壳的 PickMenu）
  function openLimit(el, r, k, cur) {
    if (!nav.split) { nav.push(pidLimit(k, r.key)); return; }
    S.menu.open(el, {
      title: limitName(k), value: cur,
      options: limitOptions(k, C.defaults, C.range).map((o) => ({ value: o.value, label: String(o.value), desc: o.isDefault ? t('默认') : '' })),
      onpick: (v) => setLimit(r, k, Number(v)),
    });
  }

  // 选文件夹：电脑客户端连本机用系统的选择框，其余用工作空间选择器（长按文件夹拖进底栏）
  let picking = $state(null);   // null | { kind: 'mem' | 'add', row }
  async function pick(kind, r = null) {
    if (hasNativePickDirectory()) {
      const p = await nativePickDirectory(kind === 'mem' ? (r && r.entry && r.entry.memoryDir) || (r && r.path) || '' : '');
      if (p) picked(kind, r, p);
      return;
    }
    picking = { kind, row: r };
  }
  function picked(kind, r, p) {
    if (kind === 'mem' && r) setMemoryDir(r, p);
    else if (kind === 'add') addSpace(p);
  }

  async function off(r) { if (await turnOffSpace(r)) nav.pop(); }

  // 擅长表：输入框里改过的（没改过就跟着服务端那一句走，不在 effect 里抄一份）
  let edits = $state({});
  const draftOf = (a) => (edits[a.id] !== undefined ? edits[a.id] : a.hint);
  async function save(a, text) { if (await saveHint(a.id, text)) delete edits[a.id]; }
</script>

{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
{#snippet sub(text, bad = false)}{#if text}<span class="r-sub" class:err={bad}>{text}</span>{/if}{/snippet}

<!-- ─────────── 协作空间列表 ─────────── -->
{#snippet pList()}
  {#if loading}
    <div class="ig"><div class="r"><span class="r-main"><span class="r-tx r-sub">{t('加载中…')}</span></span></div></div>
  {:else}
    {#if R.on.length}
      <h2 class="ghead">{t('协作空间')}</h2>
      <div class="ig">
        {#each R.on as r (r.key)}
          {@const e = C.err['ws:' + r.key]}
          <!-- 一行两块命中区（同 Claude 页「子 agent 调用策略」那一行）：行按钮铺满整行、点了进详情；开关压在上面 -->
          <div class="r dpr" role="group" aria-label={r.name} data-k={'ws:' + r.key}>
            <span class="r-main">
              <button class="dpr-go" type="button" onclick={() => nav.push(pidSpace(r.key))}>
                <span class="r-tx">{r.name}{@render sub(e || midPath(r.path, 40), !!e)}</span>
              </button>
              <span class="dpr-sw"><Toggle checked={true} disabled={!!C.busy['ws:' + r.key]} onchange={() => toggleSpace(r)} label={t('协作')} /></span>
              {@render chev()}
            </span>
          </div>
        {/each}
      </div>
    {/if}
    <h2 class="ghead">{t('工作空间')}</h2>
    <div class="ig">
      {#each R.off as r (r.key)}
        {@const e = C.err['ws:' + r.key]}
        <div class="r" data-k={'ws:' + r.key}>
          <span class="r-main">
            <span class="r-tx">{r.name}{@render sub(e || midPath(r.path, 40), !!e)}</span>
            <Toggle checked={false} disabled={!!C.busy['ws:' + r.key]} onchange={() => toggleSpace(r)} label={t('协作')} />
          </span>
        </div>
      {/each}
      <button class="r" type="button" data-k="add" disabled={!!C.busy.add} onclick={() => pick('add')}>
        <span class="r-main"><span class="r-tx">{t('其他文件夹…')}{@render sub(C.err.add, true)}</span>{@render chev()}</span>
      </button>
    </div>
    <div class="ig">
      <button class="r" type="button" data-k="hints" onclick={() => nav.push(PID_HINTS)}>
        <span class="r-main"><span class="r-tx">{t('各 agent 适合的任务')}</span>{@render chev()}</span>
      </button>
    </div>
  {/if}
{/snippet}

<!-- ─────────── 某个协作空间 ─────────── -->
{#snippet memRow(r)}
  {@const mv = memoryView(r.entry, memOf(r.path))}
  {@const e = C.err[rk(r.key, 'mem')]}
  {@const z = closing(r)}
  <div class="r" data-k="memory">
    <span class="r-main">
      <span class="r-tx">
        {#if mv.state === 'ok' || (mv.state === 'boundary' && mv.dir)}<span class="dm-path">{mv.dir}</span>
        {:else if mv.state === 'conflict'}{t('无法自动确定')}
        {:else}{t('待确定')}{/if}
        {#if e}{@render sub(e, true)}
        {:else if mv.state === 'ok'}{@render sub(memorySourceName(mv.source))}
        {:else if mv.state === 'conflict'}{@render sub(t('默认位置已被其他文件占用，或项目设置指向协作空间以外的目录。请选择文件夹。'), true)}
        {:else if mv.state === 'boundary'}{@render sub(t('该目录的实际位置在你的工作空间之外。请选择工作空间内的文件夹。'), true)}{/if}
      </span>
    </span>
  </div>
  <button class="r" type="button" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => pick('mem', r)}>
    <span class="r-main center"><span class="r-tx accent">{t('选择文件夹…')}</span></span>
  </button>
  {#if mv.pinned}
    <button class="r" type="button" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => setMemoryDir(r, '')}>
      <span class="r-main center"><span class="r-tx accent">{t('恢复自动判定')}</span></span>
    </button>
  {/if}
{/snippet}

{#snippet pSpace(r)}
  {#if !r.on}
    <!-- 直达了一个还没开协作的文件夹（通览菜单、搜索结果过期）：只给开启的开关 -->
    <div class="ig">
      <div class="r" data-k={'ws:' + r.key}>
        <span class="r-main">
          <span class="r-tx">{t('开启协作')}{@render sub(C.err['ws:' + r.key] || midPath(r.path, 40), !!C.err['ws:' + r.key])}</span>
          <Toggle checked={false} disabled={!!C.busy['ws:' + r.key]} onchange={() => toggleSpace(r)} label={t('开启协作')} />
        </span>
      </div>
    </div>
  {:else}
    <!-- e = 已落定的登记叠上排队中的改动（点下去当场是新状态）；请求体由写队列按落定值另算 -->
    {@const e = viewEntry(r)}
    {@const ags = collabAgents()}
    {@const eff = effectiveLimits(e ? e.limits : null, C.defaults, C.range)}
    {@const z = closing(r)}
    <div class="ig">
      <!-- 整条路径折行显示（同 dimensio「工作空间」那一行），手机宽度也看得到最后一段 -->
      <div class="r"><span class="r-main"><span class="r-tx">{t('文件夹')}<span class="r-sub dm-path sel-text">{r.path}</span></span></span></div>
    </div>

    {#if ags.length}
      <h2 class="ghead">{t('参与的 agent')}</h2>
      <div class="ig">
        {#each ags as id, i (id)}
          {@const k = rk(r.key, 'agent:' + id)}
          <div class="r" data-k={i === 0 ? 'agents' : null}>
            <span class="ri brand" aria-hidden="true"><AgentMark agent={id} dark={S.dark} size={18} /></span>
            <span class="r-main">
              <span class="r-tx">{agentName(id)}{@render sub(C.err[k], true)}</span>
              <Toggle checked={agentOn(e ? e.agents : null, id)} disabled={!e || z || !!C.busy[k] || lastAgent(e ? e.agents : null, ags, id)}
                onchange={() => setAgent(r, id, !agentOn(e ? e.agents : null, id))} label={agentName(id)} />
            </span>
          </div>
        {/each}
      </div>
    {/if}

    <div class="ig">
      <div class="r" data-k="askFirst">
        <span class="r-main">
          <span class="r-tx">{t('派发前确认')}{@render sub(C.err[rk(r.key, 'ask')], true)}</span>
          <Toggle checked={!!(e && e.askFirst)} disabled={!e || z || !!C.busy[rk(r.key, 'ask')]} onchange={() => setAskFirst(r, !(e && e.askFirst))} label={t('派发前确认')} />
        </span>
      </div>
      <div class="r" data-k="debug">
        <span class="r-main">
          <span class="r-tx">{t('协作调试')}{@render sub(C.err[rk(r.key, 'debug')] || t('会话把协作中遇到的问题记入反馈文件夹'), !!C.err[rk(r.key, 'debug')])}</span>
          <Toggle checked={!!(e && e.debug)} disabled={!e || z || !!C.busy[rk(r.key, 'debug')]} onchange={() => setDebug(r, !(e && e.debug))} label={t('协作调试')} />
        </span>
      </div>
    </div>

    {#if e && keys.length}
      <h2 class="ghead">{t('上限')}</h2>
      <div class="ig">
        {#each keys as k (k)}
          {@const ek = rk(r.key, 'lim:' + k)}
          <button class="r" type="button" data-k={'lim:' + k} disabled={z || !!C.busy[ek] || !!C.busy[rk(r.key, 'limits')]} onclick={(ev) => openLimit(ev.currentTarget, r, k, eff[k])}>
            <span class="r-main">
              <span class="r-tx">{limitName(k)}{@render sub(C.err[ek], true)}</span>
              <span class="r-d num">{#if limitChanged(e.limits, k, C.defaults, C.range)}<i class="chg" aria-label={t('已改过默认值')}></i>{/if}{eff[k]}</span>
              {@render chev()}
            </span>
          </button>
        {/each}
        {#if anyLimitChanged(e.limits, C.defaults, C.range)}
          <button class="r" type="button" disabled={z || !!C.busy[rk(r.key, 'limits')]} onclick={() => resetLimits(r)}>
            <span class="r-main center"><span class="r-tx accent">{t('恢复默认')}{@render sub(C.err[rk(r.key, 'limits')], true)}</span></span>
          </button>
        {/if}
      </div>
    {/if}

    {#if e}
      <h2 class="ghead">{t('记忆目录')}</h2>
      <div class="ig">{@render memRow(r)}</div>
      <p class="gfoot">{t('协作空间内的各 agent 共用这个目录中的记忆。')}</p>
    {:else if C.loadErr}
      <p class="gfoot err">{C.loadErr}</p>
    {/if}

    <!-- 主页上只显示有工作组在活动的协作空间：新建目标从这里开（表单在主页上，见 components/collab/goalRequest.svelte.js） -->
    <div class="ig">
      <button class="r" type="button" disabled={z || !collabOn()} onclick={() => requestGoal(r.key)}>
        <span class="r-main center"><span class="r-tx accent">{t('新建目标')}</span></span>
      </button>
    </div>

    <div class="ig">
      <button class="r" type="button" disabled={!!C.busy[rk(r.key, 'off')]} onclick={() => off(r)}>
        <span class="r-main center"><span class="r-tx red">{t('关闭协作')}{@render sub(C.err[rk(r.key, 'off')], true)}</span></span>
      </button>
    </div>
  {/if}
{/snippet}

<!-- ─────────── 上限的选择页 ─────────── -->
{#snippet pLimit(r, k)}
  {@const e = viewEntry(r)}
  {@const cur = effectiveLimits(e ? e.limits : null, C.defaults, C.range)[k]}
  {@const ek = rk(r.key, 'lim:' + k)}
  {@const z = closing(r)}
  <div class="ig">
    {#each limitOptions(k, C.defaults, C.range) as o (o.value)}
      <button class="r" type="button" disabled={!e || z || !!C.busy[ek]} onclick={() => { if (o.value !== cur) setLimit(r, k, o.value); }}>
        <span class="r-main"><span class="r-tx num">{o.value}{#if o.isDefault}<span class="r-sub">{t('默认')}</span>{/if}</span>{#if cur === o.value}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>
  {#if e && limitChanged(e.limits, k, C.defaults, C.range)}
    <div class="ig"><button class="r" type="button" disabled={z || !!C.busy[ek]} onclick={() => setLimit(r, k, null)}><span class="r-main center"><span class="r-tx accent">{t('恢复默认')}</span></span></button></div>
  {/if}
  {#if C.err[ek]}<p class="gfoot err">{C.err[ek]}</p>{/if}
{/snippet}

<!-- ─────────── 各 agent 适合的任务 ─────────── -->
{#snippet pHints()}
  {#if C.hints === null}
    <div class="ig"><div class="r"><span class="r-main"><span class="r-tx r-sub" class:err={!!C.hintsErr}>{C.hintsErr || t('加载中…')}</span></span></div></div>
  {:else}
    {#each C.hints as a (a.id)}
      {@const k = 'hint:' + a.id}
      {@const draft = draftOf(a)}
      <h2 class="ghead">{agentName(a.id)}</h2>
      <div class="ig hint-card" data-k={'hint:' + a.id}>
        <div class="hint-box">
          <textarea class="hint-area" rows="3" maxlength={HINT_MAX} value={draft} aria-label={agentName(a.id)} disabled={!!C.busy[k]}
            oninput={(ev) => { edits[a.id] = ev.currentTarget.value; }}></textarea>
        </div>
        {#if C.err[k]}<div class="r"><span class="r-main"><span class="r-tx">{@render sub(C.err[k], true)}</span></span></div>{/if}
        {#if hintDirty(draft, a.hint)}
          <button class="r" type="button" disabled={!!C.busy[k]} onclick={() => save(a, draft)}>
            <span class="r-main center"><span class="r-tx accent">{C.busy[k] ? t('保存中…') : t('保存')}</span></span>
          </button>
        {/if}
        {#if a.hintBy === 'user'}
          <button class="r" type="button" disabled={!!C.busy[k]} onclick={() => save(a, '')}>
            <span class="r-main center"><span class="r-tx accent">{t('恢复默认')}</span></span>
          </button>
        {/if}
      </div>
    {/each}
  {/if}
{/snippet}

{#if P.page === 'hints'}{@render pHints()}
{:else if P.page === 'list'}{@render pList()}
{:else if row && P.page === 'limit'}{@render pLimit(row, P.limit)}
{:else if row}{@render pSpace(row)}
{:else if loading}{@render pList()}
{:else}
  <!-- 直达的键对不上任何工作空间（已经不在了）：落回列表 -->
  {@render pList()}
{/if}

{#if picking}
  {@const pk = picking}
  <ProjectPicker title={pk.kind === 'mem' ? t('选择记忆目录') : t('选择文件夹')}
    hint={pk.kind === 'mem' ? t('把文件夹拖进底栏，设为这个协作空间的记忆目录') : t('把文件夹拖进底栏，将它设为协作空间')}
    preferPath={pk.kind === 'mem' ? (pk.row && pk.row.entry && pk.row.entry.memoryDir) || (pk.row && pk.row.path) || '' : ''}
    onPick={(p) => { picking = null; if (p) picked(pk.kind, pk.row, p); }} onClose={() => { picking = null; }} />
{/if}

<style>
  @import '../ios/kit.css';
  /* 擅长表：一张卡里上面是输入框，下面是「保存 / 恢复默认」行（行之间的分隔线照 .r + .r，输入框与第一行之间补一条） */
  .hint-box { padding: 12px 16px; }
  .hint-area { display: block; width: 100%; box-sizing: border-box; border: 0; background: transparent; color: var(--i-label);
    font: inherit; font-size: 15px; line-height: 1.5; resize: none; outline: none; }
  .hint-area:disabled { opacity: .55; }
  .hint-box + .r .r-main::before { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 1px; background: var(--i-sep); }
  .r-d .chg { margin-right: 2px; }
</style>
