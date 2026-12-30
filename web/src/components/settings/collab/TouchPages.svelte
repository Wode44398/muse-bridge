<script>
  // 设置 ›「协作」的手机 / 网页样子（iOS 外壳 components/Settings.svelte 的推入页；宽屏双栏时在右栏）。一页一个 pid：
  //   'collab'                       协作设置：全局上限、各 agent 擅长（一家一行）、协作空间（只列已设的，进详情）
  //   'collab:hint:<agent>'          一家 agent 的擅长（改那一句）
  //   'collab:sp:<键>'               某个协作空间：文件夹、参与的 agent、派发前确认、协作调试、上限、记忆目录、新建目标、关闭协作
  //   'collab:lim:<上限>:<键>'       上限的选择页（宽屏不推这一页，从行尾的值长出选择菜单）；键为 '*' = 全局上限（列表页顶上那一组）
  // 12-13 改版：设为 / 取消协作空间在四个分页侧栏的文件夹菜单里做，这一页只调协作的设置——不再列普通工作空间、不放「其他文件夹」，
  // 列表行上也没有开关（关闭只在详情页最后一行）。直达了一个已经不是协作空间的文件夹时，写明这一点和去哪里重新设。
  // 只用设置页现成的东西：kit.css 的分组卡与行、Toggle、推入选择页 / PickMenu、选文件夹的 ProjectPicker（电脑客户端连本机时用系统的选择框）。
  // 状态与动作在 ./store.svelte.js，这里只画。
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
  import { cs } from '../../../lib/claudeSettings.svelte.js';
  import { errText, label as csLabel, val, visible } from '../../../lib/claudeSettingsView.js';
  import {
    collabSet as C, rk, limitName, limitText, memorySourceName, collabRows, collabAgents, memOf, loadMemory, viewEntry, closing,
    setAgent, setAskFirst, setDebug, setLimit, resetLimits, setMemoryDir, turnOffSpace, saveHint,
    setGlobalLimit, resetGlobalLimits, globalBusy,
  } from './store.svelte.js';
  import {
    parsePid, pidSpace, pidHint, pidLimit, GLOBAL_KEY, rowOf, limitKeys, effectiveLimits, limitChanged, anyLimitChanged, limitOptions,
    agentOn, lastAgent, memoryView, midPath, hintDirty, hintLen, hintRows, participants, spaceBadges, HINT_MAX,
  } from './core.js';

  let { pid = 'collab' } = $props();
  const S = useSettings();
  const { nav } = S;

  const P = $derived(parsePid(pid) || { page: 'list', key: '', limit: '' });
  const R = $derived(collabRows());
  const row = $derived(P.key && P.key !== GLOBAL_KEY ? rowOf(R, P.key) : null);
  const keys = $derived(limitKeys(C.defaults, C.range));
  const gKeys = $derived(C.hasGlobal ? limitKeys(C.builtin, C.range) : []);
  const loading = $derived(!hub.ready && !R.on.length);
  // 「这个文件夹不是协作空间」要等有一份能信的名单再说：总览到了，或登记拿到了
  const settled = $derived(hub.ready || C.spaces !== null);
  const hints = $derived(C.hints ? hintRows(C.hints) : null);

  // 详情页露面（或换了一个空间）时问一次记忆状态：越界（boundary）只有它说得出来
  // （只跟路径这个字符串走：登记每次重拉都换一份新对象，跟着 row 走会每写一次就多问一遍）
  const memPath = $derived(row && row.on && P.page === 'space' ? row.path : '');
  $effect(() => { if (memPath) loadMemory(memPath); });

  // 上限：手机上推入选择页；宽屏从行尾的当前值长出选择菜单（外壳的 PickMenu）
  // 空间里标出「跟随全局」的那一档；全局里标出内置默认那一档
  function openLimit(el, r, k, cur) {
    if (!nav.split) { nav.push(pidLimit(k, r.key)); return; }
    S.menu.open(el, {
      title: limitName(k), value: cur,
      options: limitOptions(k, C.defaults, C.range).map((o) => ({ value: o.value, label: limitText(o.value), desc: o.isDefault ? t('全局') : '' })),
      onpick: (v) => setLimit(r, k, Number(v)),
    });
  }
  function openGlobal(el, k) {
    if (!nav.split) { nav.push(pidLimit(k, GLOBAL_KEY)); return; }
    S.menu.open(el, {
      title: limitName(k), value: C.defaults[k],
      options: limitOptions(k, C.builtin, C.range).map((o) => ({ value: o.value, label: limitText(o.value), desc: o.isDefault ? t('默认') : '' })),
      onpick: (v) => setGlobalLimit(k, Number(v)),
    });
  }

  // 选记忆目录：电脑客户端连本机用系统的选择框，其余用工作空间选择器（长按文件夹拖进底栏）
  let picking = $state(null);   // null | 那个协作空间的行
  async function pickMem(r) {
    if (hasNativePickDirectory()) {
      const p = await nativePickDirectory((r.entry && r.entry.memoryDir) || r.path || '');
      if (p) setMemoryDir(r, p);
      return;
    }
    picking = r;
  }

  async function off(r) { if (await turnOffSpace(r)) nav.pop(); }

  // 擅长：输入框里改过的（没改过就跟着服务端那一句走，不在 effect 里抄一份）
  let edits = $state({});
  const draftOf = (a) => (edits[a.id] !== undefined ? edits[a.id] : a.hint);
  async function save(a, text) { if (await saveHint(a.id, text)) delete edits[a.id]; }
</script>

{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
{#snippet sub(text, bad = false)}{#if text}<span class="r-sub" class:err={bad}>{text}</span>{/if}{/snippet}
{#snippet wait(text = '', bad = false)}
  <div class="ig"><div class="r"><span class="r-main"><span class="r-tx r-sub" class:err={bad}>{text || t('加载中…')}</span></span></div></div>
{/snippet}

<!-- ─────────── 协作设置（列表页） ─────────── -->
{#snippet pList()}
  {#if loading}
    {@render wait()}
  {:else}
    {#if gKeys.length}
      {@const gz = globalBusy()}
      <h2 class="ghead">{t('全局上限')}</h2>
      <div class="ig">
        {#each gKeys as k (k)}
          <button class="r" type="button" data-k={'glim:' + k} disabled={gz} onclick={(ev) => openGlobal(ev.currentTarget, k)}>
            <span class="r-main">
              <span class="r-tx">{limitName(k)}{@render sub(C.err['g|lim:' + k], true)}</span>
              <span class="r-d num">{#if limitChanged(C.global, k, C.builtin, C.range)}<i class="chg" aria-label={t('已修改')}></i>{/if}{limitText(C.defaults[k])}</span>
              {@render chev()}
            </span>
          </button>
        {/each}
        {#if anyLimitChanged(C.global, C.builtin, C.range)}
          <button class="r" type="button" disabled={gz} onclick={() => resetGlobalLimits()}>
            <span class="r-main center"><span class="r-tx accent">{t('恢复默认')}{@render sub(C.err['g|limits'], true)}</span></span>
          </button>
        {/if}
      </div>
    {/if}

    <!-- 四家共用的审批口径；值存在 Claude 的设置表里（src/config/claude-settings.mjs userOnlyCards） -->
    {#if cs.ok && visible('userOnlyCards')}
      <h2 class="ghead">{t('审批')}</h2>
      <div class="ig">
        <div class="r" data-k="own">
          <span class="r-main"><span class="r-tx">{csLabel('userOnlyCards')}</span>
            <Toggle checked={!!val('userOnlyCards')} onchange={() => S.cl.toggleCs('userOnlyCards')} label={csLabel('userOnlyCards')} /></span>
        </div>
      </div>
      {#if errText()}<p class="gfoot err">{errText()}</p>{:else}<p class="gfoot">{t('包括插件标明须由本人批准的操作，以及删除会话、放宽权限。关闭后，助手可以代为批准。')}</p>{/if}
    {/if}

    <!-- 各 agent 擅长：一家一行，副标题是此刻生效的那一句（放不下截断）；改过默认的标一个点。点进去单独改 -->
    <h2 class="ghead">{t('各 agent 专长')}</h2>
    {#if hints === null}
      {@render wait(C.hintsErr, !!C.hintsErr)}
    {:else if hints.length}
      <div class="ig">
        {#each hints as a (a.id)}
          <button class="r" type="button" data-k={'hint:' + a.id} onclick={() => nav.push(pidHint(a.id))}>
            <span class="ri brand" aria-hidden="true"><AgentMark agent={a.id} dark={S.dark} size={18} /></span>
            <span class="r-main">
              <span class="r-tx">
                <span class="nm">{agentName(a.id)}{#if a.hintBy === 'user'}<i class="chg" aria-label={t('已修改')}></i>{/if}</span>
                <span class="r-sub one">{a.hint || t('未设置')}</span>
              </span>
              {@render chev()}
            </span>
          </button>
        {/each}
      </div>
    {/if}

    <!-- 协作空间：只列已设的。行上画出参与的几家，开着的设置用短标签标出；进详情改，关闭也在详情里 -->
    <h2 class="ghead">{t('协作空间')}</h2>
    {#if R.on.length}
      {@const ags = collabAgents()}
      <div class="ig">
        {#each R.on as r (r.key)}
          {@const e = viewEntry(r)}
          {@const who = participants(e, ags)}
          {@const b = spaceBadges(e, C.defaults, C.range)}
          <button class="r sp" type="button" data-k={'ws:' + r.key} onclick={() => nav.push(pidSpace(r.key))}>
            <span class="r-main">
              <span class="r-tx">
                <span class="nm">{r.name}</span>
                <span class="r-sub one">{midPath(r.path, 40)}</span>
                {#if who.length || b.ask || b.debug || b.limits}
                  <span class="meta">
                    {#if who.length}
                      <span class="marks" role="img" aria-label={who.map(agentName).join(' · ')}>
                        {#each who as id (id)}<AgentMark agent={id} dark={S.dark} size={15} />{/each}
                      </span>
                    {/if}
                    {#if b.ask}<span class="tag">{t('派发前确认')}</span>{/if}
                    {#if b.debug}<span class="tag">{t('协作调试')}</span>{/if}
                    {#if b.limits}<span class="tag">{t('单独上限')}</span>{/if}
                  </span>
                {/if}
              </span>
              {@render chev()}
            </span>
          </button>
        {/each}
      </div>
    {:else}
      <p class="gfoot">{t('在任一分页侧栏中右键点击或长按文件夹，选择「设为协作空间」。')}</p>
    {/if}
  {/if}
{/snippet}

<!-- ─────────── 一家 agent 的擅长 ─────────── -->
{#snippet pHint(id)}
  {@const a = hints && hints.find((x) => x.id === id)}
  {#if hints === null}
    {@render wait(C.hintsErr, !!C.hintsErr)}
  {:else if !a}
    <!-- 这一家不在擅长表里（不再可用）：落回列表 -->
    {@render pList()}
  {:else}
    {@const k = 'hint:' + a.id}
    {@const draft = draftOf(a)}
    <h2 class="ghead">{t('适合的任务')}</h2>
    <div class="ig hint-card" data-k={k}>
      <div class="hint-box">
        <textarea class="hint-area" rows="4" maxlength={HINT_MAX} value={draft} aria-label={agentName(a.id)} disabled={!!C.busy[k]}
          oninput={(ev) => { edits[a.id] = ev.currentTarget.value; }}></textarea>
        <span class="hint-n num">{hintLen(draft)}/{HINT_MAX}</span>
      </div>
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
    {#if C.err[k]}<p class="gfoot err">{C.err[k]}</p>{/if}
  {/if}
{/snippet}

<!-- ─────────── 直达了一个已经不是协作空间的文件夹（首页卡、搜索结果、旧链接） ─────────── -->
{#snippet pGone(r)}
  <div class="ig">
    <div class="r">
      <span class="r-main">
        <span class="r-tx">{t('此文件夹已不再是协作空间')}{#if r}<span class="r-sub dm-path sel-text">{r.path}</span>{/if}</span>
      </span>
    </div>
  </div>
  <p class="gfoot">{t('如需重新设置，请在任一分页侧栏中右键点击或长按该文件夹，选择「设为协作空间」。')}</p>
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
  <button class="r" type="button" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => pickMem(r)}>
    <span class="r-main center"><span class="r-tx accent">{t('选择文件夹…')}</span></span>
  </button>
  {#if mv.pinned}
    <button class="r" type="button" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => setMemoryDir(r, '')}>
      <span class="r-main center"><span class="r-tx accent">{t('恢复自动判定')}</span></span>
    </button>
  {/if}
{/snippet}

{#snippet pSpace(r)}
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
        <span class="r-tx">{t('协作调试')}{@render sub(C.err[rk(r.key, 'debug')], true)}</span>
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
            <span class="r-d num">{#if limitChanged(e.limits, k, C.defaults, C.range)}<i class="chg" aria-label={t('已单独设置')}></i>{/if}{limitText(eff[k])}</span>
            {@render chev()}
          </span>
        </button>
      {/each}
      {#if anyLimitChanged(e.limits, C.defaults, C.range)}
        <button class="r" type="button" disabled={z || !!C.busy[rk(r.key, 'limits')]} onclick={() => resetLimits(r)}>
          <span class="r-main center"><span class="r-tx accent">{C.hasGlobal ? t('全部跟随全局') : t('恢复默认')}{@render sub(C.err[rk(r.key, 'limits')], true)}</span></span>
        </button>
      {/if}
    </div>
  {/if}

  {#if e}
    <h2 class="ghead">{t('记忆目录')}</h2>
    <div class="ig">{@render memRow(r)}</div>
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
        <span class="r-main"><span class="r-tx num">{limitText(o.value)}{#if o.isDefault}<span class="r-sub">{t('全局')}</span>{/if}</span>{#if cur === o.value}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>
  {#if e && limitChanged(e.limits, k, C.defaults, C.range)}
    <div class="ig"><button class="r" type="button" disabled={z || !!C.busy[ek]} onclick={() => setLimit(r, k, null)}><span class="r-main center"><span class="r-tx accent">{C.hasGlobal ? t('跟随全局') : t('恢复默认')}</span></span></button></div>
  {/if}
  {#if C.err[ek]}<p class="gfoot err">{C.err[ek]}</p>{/if}
{/snippet}

<!-- 全局上限的选择页（手机宽度推入；宽屏从行尾的值长出选择菜单） -->
{#snippet pGlobalLimit(k)}
  {@const cur = C.defaults[k]}
  {@const ek = 'g|lim:' + k}
  {@const gz = globalBusy()}
  <div class="ig">
    {#each limitOptions(k, C.builtin, C.range) as o (o.value)}
      <button class="r" type="button" disabled={gz} onclick={() => { if (o.value !== cur) setGlobalLimit(k, o.value); }}>
        <span class="r-main"><span class="r-tx num">{limitText(o.value)}{#if o.isDefault}<span class="r-sub">{t('默认')}</span>{/if}</span>{#if cur === o.value}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>
  {#if C.err[ek]}<p class="gfoot err">{C.err[ek]}</p>{/if}
{/snippet}

{#if P.page === 'list'}{@render pList()}
{:else if P.page === 'hint'}{@render pHint(P.key)}
{:else if P.page === 'limit' && P.key === GLOBAL_KEY}{#if gKeys.includes(P.limit)}{@render pGlobalLimit(P.limit)}{:else}{@render pList()}{/if}
{:else if row && row.on && P.page === 'limit'}{@render pLimit(row, P.limit)}
{:else if row && row.on}{@render pSpace(row)}
{:else if !settled}{@render wait()}
{:else}{@render pGone(row)}{/if}

{#if picking}
  {@const pr = picking}
  <ProjectPicker title={t('选择记忆目录')}
    preferPath={(pr.entry && pr.entry.memoryDir) || pr.path || ''}
    onPick={(p) => { picking = null; if (p) setMemoryDir(pr, p); }} onClose={() => { picking = null; }} />
{/if}

<style>
  @import '../ios/kit.css';
  .r-d .chg { margin-right: 2px; }
  /* 列表行：名字一行、路径 / 那一句各一行放不下就截断 */
  .nm { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .r-sub.one { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 协作空间行的第三行：参与的几家（原色标志）+ 开着的设置（中性小签），手机宽度放不下就折行 */
  .r.sp .r-main { padding: 11px 0 12px; }
  .meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
  .marks { display: inline-flex; align-items: center; gap: 4px; margin-right: 2px; }
  .meta .tag { color: var(--i-label2); }   /* kit 的「这台设备」小签偏淡，这里是要读的状态，提一档 */
  /* 擅长：一张卡里上面是输入框（右下角字数），下面是「保存 / 恢复默认」行（行之间的分隔线照 .r + .r，输入框与第一行之间补一条） */
  .hint-box { position: relative; padding: 12px 16px 26px; }
  .hint-area { display: block; width: 100%; box-sizing: border-box; border: 0; background: transparent; color: var(--i-label);
    font: inherit; font-size: 15px; line-height: 1.5; resize: none; outline: none; }
  .hint-area:disabled { opacity: .55; }
  .hint-n { position: absolute; right: 16px; bottom: 8px; font-size: 12px; line-height: 16px; color: var(--i-label3); }
  .hint-box + .r .r-main::before { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 1px; background: var(--i-sep); }
</style>
