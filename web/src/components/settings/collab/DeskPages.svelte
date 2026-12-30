<script>
  // 设置 ›「协作」的桌面样子（桌面客户端的设置外壳 desktop/settings/SettingsDesktop.svelte，分区 'collab'）。
  // 子页走外壳的「分区#子页」：'collab'（列表）| 'collab#sp:<键>'（某个协作空间）| 'collab#hint:<agent>'（一家 agent 的擅长），
  // 返回头与工具栏的 ‹ › 历史归外壳（D.subUp / D.navigate）。内容同手机那一份（./TouchPages.svelte），控件换成桌面套件：
  // DGroup / DRow / DSwitch / DSelect / DButton，自定义行照 kit.css 的 .drow.cr；上限用下拉（选回默认值 = 这一项恢复默认）。
  // 12-13 改版：列表页只调协作的设置——全局上限、各 agent 擅长（一家一行）、协作空间（只列已设的，行上不放开关）；
  // 设为 / 取消协作空间在四个分页侧栏的文件夹菜单里做。状态与动作在 ./store.svelte.js，这里只画。
  import { useDesk } from '../../../desktop/settings/ctx.js';
  import DGroup from '../../../desktop/kit/DGroup.svelte';
  import DRow from '../../../desktop/kit/DRow.svelte';
  import DSwitch from '../../../desktop/kit/DSwitch.svelte';
  import DSelect from '../../../desktop/kit/DSelect.svelte';
  import DButton from '../../../desktop/kit/DButton.svelte';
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
    parseDeskSub, rowOf, baseName, limitKeys, effectiveLimits, limitChanged, anyLimitChanged, limitOptions,
    agentOn, lastAgent, memoryView, midPath, hintDirty, hintLen, hintRows, participants, spaceBadges, HINT_MAX,
  } from './core.js';

  const D = useDesk();
  const P = $derived(parseDeskSub(D.clSub));
  const R = $derived(collabRows());
  const row = $derived(P.page === 'space' ? rowOf(R, P.key) : null);
  const keys = $derived(limitKeys(C.defaults, C.range));
  const loading = $derived(!hub.ready && !R.on.length);
  const settled = $derived(hub.ready || C.spaces !== null);
  const hints = $derived(C.hints ? hintRows(C.hints) : null);
  const fl = (id) => (D.fl ? D.fl(id) : false);

  // 详情页露面（或换了一个空间）时问一次记忆状态；只跟路径这个字符串走
  const memPath = $derived(row && row.on ? row.path : '');
  $effect(() => { if (memPath) loadMemory(memPath); });

  let picking = $state(null);   // null | 那个协作空间的行
  async function pickMem(r) {
    if (hasNativePickDirectory()) {
      const p = await nativePickDirectory((r.entry && r.entry.memoryDir) || r.path || '');
      if (p) setMemoryDir(r, p);
      return;
    }
    picking = r;
  }
  async function off(r) { if (await turnOffSpace(r)) D.subUp(); }

  // 下拉的选项：空间里标出「跟随全局」的那一档，全局里标出内置默认那一档
  const limitSelect = (k) => limitOptions(k, C.defaults, C.range).map((o) => ({ value: o.value, label: o.isDefault ? t('{n}（全局）', { n: limitText(o.value) }) : limitText(o.value) }));
  const globalSelect = (k) => limitOptions(k, C.builtin, C.range).map((o) => ({ value: o.value, label: o.isDefault ? t('{n}（默认）', { n: limitText(o.value) }) : limitText(o.value) }));
  const gKeys = $derived(C.hasGlobal ? limitKeys(C.builtin, C.range) : []);

  let edits = $state({});
  const draftOf = (a) => (edits[a.id] !== undefined ? edits[a.id] : a.hint);
  async function save(a, text) { if (await saveHint(a.id, text)) delete edits[a.id]; }
</script>

{#snippet chev()}<svg class="dpr-chev" viewBox="0 0 6 10" width="6" height="10" aria-hidden="true"><path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>{/snippet}
{#snippet subhd(title)}
  <div class="subhd">
    <button class="sub-back" onclick={() => D.subUp()} title={t('返回（Esc）')}>
      <svg viewBox="0 0 10 16" width="7" height="12" aria-hidden="true"><path d="M8.5 1 2 8l6.5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <span>{t('协作')}</span>
    </button>
    <h2>{title}</h2>
  </div>
{/snippet}

<!-- ─────────── 协作设置（列表页） ─────────── -->
{#snippet pList()}
  {#if loading}
    <DGroup><DRow title={t('加载中…')} /></DGroup>
  {:else}
    {#if gKeys.length}
      {@const gz = globalBusy()}
      <DGroup label={t('全局上限')}>
        {#each gKeys as k (k)}
          {@const ek = 'g|lim:' + k}
          <div class="drow cr" class:hl={fl('collab-glim:' + k)}>
            <span class="cr-tx">
              <span class="cr-t">{limitName(k)}{#if limitChanged(C.global, k, C.builtin, C.range)}<i class="chg" title={t('已修改')}></i>{/if}</span>
              {#if C.err[ek]}<span class="cr-s bad">{C.err[ek]}</span>{/if}
            </span>
            <span class="cr-tr">{#key C.reset[ek] || 0}<DSelect options={globalSelect(k)} value={C.defaults[k]} disabled={gz}
              onchange={(v) => setGlobalLimit(k, Number(v))} width="120px" />{/key}</span>
          </div>
        {/each}
        {#if anyLimitChanged(C.global, C.builtin, C.range)}
          <div class="drow cr">
            <span class="cr-tx">{#if C.err['g|limits']}<span class="cr-s bad">{C.err['g|limits']}</span>{/if}</span>
            <span class="cr-tr"><DButton size="sm" disabled={gz} onclick={() => resetGlobalLimits()}>{t('恢复默认')}</DButton></span>
          </div>
        {/if}
      </DGroup>
    {/if}

    <!-- 四家共用的审批口径；值存在 Claude 的设置表里（src/config/claude-settings.mjs userOnlyCards）。关闭前先确认，{#key} 让取消后开关弹回原位 -->
    {#if cs.ok && visible('userOnlyCards')}
      <DGroup label={t('审批')} foot={errText() || t('包括插件标明须由本人批准的操作，以及删除会话、放宽权限。关闭后，助手可以代为批准。')}>
        <div class="drow cr" class:hl={fl('collab-own')}>
          <span class="cr-tx"><span class="cr-t">{csLabel('userOnlyCards')}</span></span>
          <span class="cr-tr">{#key D.clp.csAsk}<DSwitch checked={!!val('userOnlyCards')} onchange={(v) => D.clp.toggleCs('userOnlyCards', v)} />{/key}</span>
        </div>
      </DGroup>
    {/if}

    <!-- 各 agent 擅长：一家一行（标志 + 名字，副标题是此刻生效的那一句、放不下截断；改过默认的标一个点），点进去单独改 -->
    {#if hints === null}
      <DGroup label={t('各 agent 专长')}><DRow title={C.hintsErr || t('加载中…')} /></DGroup>
    {:else if hints.length}
      <DGroup label={t('各 agent 专长')}>
        {#each hints as a (a.id)}
          <button class="drow cr navr" class:hl={fl('collab-hint:' + a.id)} onclick={() => D.navigate('collab#hint:' + a.id)}>
            <span class="nico" aria-hidden="true"><AgentMark agent={a.id} dark={D.dark} size={15} /></span>
            <span class="cr-tx">
              <span class="cr-t">{agentName(a.id)}{#if a.hintBy === 'user'}<i class="chg" title={t('已修改')}></i>{/if}</span>
              <span class="cr-s one">{a.hint || t('未设置')}</span>
            </span>
            {@render chev()}
          </button>
        {/each}
      </DGroup>
    {/if}

    <!-- 协作空间：只列已设的。名字旁标出开着的设置，行尾画出参与的几家；进详情改，关闭也在详情里 -->
    {#if R.on.length}
      {@const ags = collabAgents()}
      <DGroup label={t('协作空间')}>
        {#each R.on as r (r.key)}
          {@const e = viewEntry(r)}
          {@const who = participants(e, ags)}
          {@const b = spaceBadges(e, C.defaults, C.range)}
          <button class="drow cr navr" class:hl={fl('collab-sp:' + r.key)} onclick={() => D.navigate('collab#sp:' + r.key)}>
            <span class="cr-tx">
              <span class="cr-t">
                <span class="nm">{r.name}</span>
                {#if b.ask}<span class="pill">{t('派发前确认')}</span>{/if}
                {#if b.debug}<span class="pill">{t('协作调试')}</span>{/if}
                {#if b.limits}<span class="pill">{t('单独上限')}</span>{/if}
              </span>
              <span class="cr-s one">{midPath(r.path, 64)}</span>
            </span>
            {#if who.length}
              <span class="marks" role="img" aria-label={who.map(agentName).join(' · ')} title={who.map(agentName).join(' · ')}>
                {#each who as id (id)}<AgentMark agent={id} dark={D.dark} size={14} />{/each}
              </span>
            {/if}
            {@render chev()}
          </button>
        {/each}
      </DGroup>
    {:else}
      <!-- 还没有协作空间：只留组名和一句去哪里设（不画空卡） -->
      <section class="grp">
        <h3 class="glabel">{t('协作空间')}</h3>
        <p class="efoot">{t('在任一分页侧栏中右键点击或长按文件夹，选择「设为协作空间」。')}</p>
      </section>
    {/if}
  {/if}
{/snippet}

<!-- ─────────── 一家 agent 的擅长 ─────────── -->
{#snippet pHint(id)}
  {@const a = hints && hints.find((x) => x.id === id)}
  {#if hints === null}
    {@render subhd(agentName(id))}
    <DGroup><DRow title={C.hintsErr || t('加载中…')} /></DGroup>
  {:else if !a}
    <!-- 这一家不在擅长表里（不再可用）：落回列表 -->
    {@render pList()}
  {:else}
    {@const k = 'hint:' + a.id}
    {@const draft = draftOf(a)}
    {@render subhd(agentName(a.id))}
    <DGroup label={t('适合的任务')}>
      <div class="drow cr hint">
        <textarea rows="4" maxlength={HINT_MAX} value={draft} aria-label={agentName(a.id)} disabled={!!C.busy[k]}
          oninput={(ev) => { edits[a.id] = ev.currentTarget.value; }}
          onkeydown={(ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && hintDirty(draft, a.hint)) { ev.preventDefault(); save(a, draft); } }}></textarea>
      </div>
      <div class="drow cr">
        <span class="cr-tx">{#if C.err[k]}<span class="cr-s bad">{C.err[k]}</span>{:else}<span class="cr-s num">{hintLen(draft)}/{HINT_MAX}</span>{/if}</span>
        <span class="cr-tr">
          {#if a.hintBy === 'user'}<DButton size="sm" variant="ghost" disabled={!!C.busy[k]} onclick={() => save(a, '')}>{t('恢复默认')}</DButton>{/if}
          {#if hintDirty(draft, a.hint)}<DButton size="sm" variant="primary" disabled={!!C.busy[k]} onclick={() => save(a, draft)}>{C.busy[k] ? t('保存中…') : t('保存')}</DButton>{/if}
        </span>
      </div>
    </DGroup>
  {/if}
{/snippet}

<!-- ─────────── 直达了一个已经不是协作空间的文件夹（首页卡、搜索结果、旧链接） ─────────── -->
{#snippet pGone(r, key)}
  {@render subhd(r ? r.name : baseName(key))}
  <DGroup foot={t('如需重新设置，请在任一分页侧栏中右键点击或长按该文件夹，选择「设为协作空间」。')}>
    <div class="drow cr">
      <span class="cr-tx">
        <span class="cr-t">{t('此文件夹已不再是协作空间')}</span>
        {#if r}<span class="cr-s path sel-text">{r.path}</span>{/if}
      </span>
    </div>
  </DGroup>
{/snippet}

<!-- ─────────── 某个协作空间 ─────────── -->
{#snippet pSpace(r)}
  <!-- e = 已落定的登记叠上排队中的改动；请求体由写队列按落定值另算 -->
  {@const e = viewEntry(r)}
  {@const ags = collabAgents()}
  {@const eff = effectiveLimits(e ? e.limits : null, C.defaults, C.range)}
  {@const z = closing(r)}
  {@render subhd(r.name)}
  <DGroup>
    <!-- 整条路径折行显示，看得到最后一段 -->
    <div class="drow cr"><span class="cr-tx"><span class="cr-t">{t('文件夹')}</span><span class="cr-s path sel-text">{r.path}</span></span></div>
    <!-- 主页上只显示有工作组在活动的协作空间：新建目标从这里开（表单在主页上，见 components/collab/goalRequest.svelte.js） -->
    <div class="drow cr">
      <span class="cr-tx"><span class="cr-t">{t('新建目标')}</span></span>
      <span class="cr-tr"><DButton size="sm" disabled={z || !collabOn()} onclick={() => requestGoal(r.key)}>{t('新建')}</DButton></span>
    </div>
  </DGroup>

  {#if ags.length}
    <DGroup label={t('参与的 agent')}>
      {#each ags as id (id)}
        {@const k = rk(r.key, 'agent:' + id)}
        <div class="drow cr" class:hl={fl('collab-agents:' + r.key)}>
          <span class="nico" aria-hidden="true"><AgentMark agent={id} dark={D.dark} size={15} /></span>
          <span class="cr-tx"><span class="cr-t">{agentName(id)}</span>{#if C.err[k]}<span class="cr-s bad">{C.err[k]}</span>{/if}</span>
          <span class="cr-tr">{#key C.reset[k] || 0}<DSwitch checked={agentOn(e ? e.agents : null, id)} disabled={!e || z || !!C.busy[k] || lastAgent(e ? e.agents : null, ags, id)}
            onchange={(v) => setAgent(r, id, v)} />{/key}</span>
        </div>
      {/each}
    </DGroup>
  {/if}

  <DGroup>
    <div class="drow cr" class:hl={fl('collab-ask:' + r.key)}>
      <span class="cr-tx"><span class="cr-t">{t('派发前确认')}</span>{#if C.err[rk(r.key, 'ask')]}<span class="cr-s bad">{C.err[rk(r.key, 'ask')]}</span>{/if}</span>
      <span class="cr-tr">{#key C.reset[rk(r.key, 'ask')] || 0}<DSwitch checked={!!(e && e.askFirst)} disabled={!e || z || !!C.busy[rk(r.key, 'ask')]} onchange={(v) => setAskFirst(r, v)} />{/key}</span>
    </div>
    <div class="drow cr" class:hl={fl('collab-debug:' + r.key)}>
      <span class="cr-tx"><span class="cr-t">{t('协作调试')}</span>{#if C.err[rk(r.key, 'debug')]}<span class="cr-s bad">{C.err[rk(r.key, 'debug')]}</span>{/if}</span>
      <span class="cr-tr">{#key C.reset[rk(r.key, 'debug')] || 0}<DSwitch checked={!!(e && e.debug)} disabled={!e || z || !!C.busy[rk(r.key, 'debug')]} onchange={(v) => setDebug(r, v)} />{/key}</span>
    </div>
  </DGroup>

  {#if e && keys.length}
    <DGroup label={t('上限')}>
      {#each keys as k (k)}
        {@const ek = rk(r.key, 'lim:' + k)}
        <div class="drow cr" class:hl={fl('collab-lim:' + k + ':' + r.key)}>
          <span class="cr-tx">
            <span class="cr-t">{limitName(k)}{#if limitChanged(e.limits, k, C.defaults, C.range)}<i class="chg" title={t('已单独设置')}></i>{/if}</span>
            {#if C.err[ek]}<span class="cr-s bad">{C.err[ek]}</span>{/if}
          </span>
          <span class="cr-tr">{#key C.reset[ek] || 0}<DSelect options={limitSelect(k)} value={eff[k]} disabled={z || !!C.busy[ek] || !!C.busy[rk(r.key, 'limits')]}
            onchange={(v) => setLimit(r, k, Number(v))} width="120px" />{/key}</span>
        </div>
      {/each}
      {#if anyLimitChanged(e.limits, C.defaults, C.range)}
        <div class="drow cr">
          <span class="cr-tx">{#if C.err[rk(r.key, 'limits')]}<span class="cr-s bad">{C.err[rk(r.key, 'limits')]}</span>{/if}</span>
          <span class="cr-tr"><DButton size="sm" disabled={z || !!C.busy[rk(r.key, 'limits')]} onclick={() => resetLimits(r)}>{C.hasGlobal ? t('全部跟随全局') : t('恢复默认')}</DButton></span>
        </div>
      {/if}
    </DGroup>
  {/if}

  {#if e}
    {@const mv = memoryView(e, memOf(r.path))}
    {@const me = C.err[rk(r.key, 'mem')]}
    <DGroup label={t('记忆目录')}>
      <div class="drow cr" class:hl={fl('collab-mem:' + r.key)}>
        <span class="cr-tx">
          {#if mv.state === 'ok' || (mv.state === 'boundary' && mv.dir)}<span class="cr-t mono sel-text">{mv.dir}</span>
          {:else if mv.state === 'conflict'}<span class="cr-t">{t('无法自动确定')}</span>
          {:else}<span class="cr-t">{t('待确定')}</span>{/if}
          {#if me}<span class="cr-s bad">{me}</span>
          {:else if mv.state === 'ok'}<span class="cr-s">{memorySourceName(mv.source)}</span>
          {:else if mv.state === 'conflict'}<span class="cr-s bad">{t('默认位置已被其他文件占用，或项目设置指向协作空间以外的目录。请选择文件夹。')}</span>
          {:else if mv.state === 'boundary'}<span class="cr-s bad">{t('该目录的实际位置在你的工作空间之外。请选择工作空间内的文件夹。')}</span>{/if}
        </span>
        <span class="cr-tr">
          {#if mv.pinned}<DButton size="sm" variant="ghost" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => setMemoryDir(r, '')}>{t('恢复自动判定')}</DButton>{/if}
          <DButton size="sm" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => pickMem(r)}>{t('选择文件夹…')}</DButton>
        </span>
      </div>
    </DGroup>
  {:else if C.loadErr}
    <p class="note bad">{C.loadErr}</p>
  {/if}

  <DGroup>
    <div class="drow cr">
      <span class="cr-tx">{#if C.err[rk(r.key, 'off')]}<span class="cr-s bad">{C.err[rk(r.key, 'off')]}</span>{/if}</span>
      <span class="cr-tr"><DButton size="sm" variant="danger" disabled={!!C.busy[rk(r.key, 'off')]} onclick={() => off(r)}>{t('关闭协作')}</DButton></span>
    </div>
  </DGroup>
{/snippet}

{#if P.page === 'hint'}{@render pHint(P.key)}
{:else if P.page === 'space' && row && row.on}{@render pSpace(row)}
{:else if P.page === 'space' && settled}{@render pGone(row, P.key)}
{:else}{@render pList()}{/if}

{#if picking}
  {@const pr = picking}
  <ProjectPicker title={t('选择记忆目录')}
    preferPath={(pr.entry && pr.entry.memoryDir) || pr.path || ''}
    onPick={(p) => { picking = null; if (p) setMemoryDir(pr, p); }} onClose={() => { picking = null; }} />
{/if}

<style>
  @import '../../../desktop/settings/kit.css';
  .cr-t.mono { font-family: var(--font-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 12px; overflow-wrap: anywhere; }
  .cr-t .chg { margin-left: 2px; }
  .cr-s.path { font-family: var(--font-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 12px; overflow-wrap: anywhere; }
  .note.bad { color: var(--dsk-crit); }
  /* 列表里点进去的行：整行一个按钮（同 DRow 的可点行：悬停 / 按下 / 焦点的底色） */
  .navr { cursor: pointer; text-align: left; transition: background var(--dsk-t-fast) var(--dsk-ease); }
  .navr:hover { background: var(--dsk-hover); }
  .navr:active { background: var(--dsk-active); }
  .navr:focus-visible { outline: none; box-shadow: inset var(--dsk-focus); }
  .cr-s.one { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nm { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cr-t .pill { flex: none; }
  /* 参与的几家：原色标志一排，挨着行尾箭头 */
  .marks { flex: none; display: inline-flex; align-items: center; gap: 5px; }
  /* 没有协作空间时组名下面那一句（同 DGroup 的组脚注，只是没有卡） */
  .glabel { margin: 0 var(--dsk-s3) var(--dsk-s2); font-size: var(--dsk-fs-sm); font-weight: 600; color: var(--dsk-ink-2); }
  .efoot { margin: 0 var(--dsk-s3); font-size: var(--dsk-fs-sm); line-height: 1.5; color: var(--dsk-ink-3); }
  /* 擅长的输入框：同 Antigravity 分区「系统提示追加」那一块的画法 */
  .hint textarea { display: block; width: 100%; box-sizing: border-box; min-height: 76px; max-height: 200px; resize: vertical; padding: 8px 10px;
    border: none; border-radius: var(--dsk-r-sm); background: var(--dsk-panel); box-shadow: 0 0 0 1px var(--dsk-line);
    font-family: var(--dsk-font); font-size: var(--dsk-fs-ui); line-height: 1.5; color: var(--dsk-ink); }
  .hint textarea:focus { outline: none; box-shadow: var(--dsk-focus); background: var(--dsk-panel-strong); }
  .hint textarea:disabled { opacity: .55; }
</style>
