<script>
  // 设置 ›「协作」的桌面样子（桌面客户端的设置外壳 desktop/settings/SettingsDesktop.svelte，分区 'collab'）。
  // 子页走外壳的「分区#子页」：'collab'（列表）| 'collab#sp:<键>'（某个协作空间）| 'collab#hints'（各 agent 适合的任务），
  // 返回头与工具栏的 ‹ › 历史归外壳（D.subUp / D.navigate）。内容同手机那一份（./TouchPages.svelte），控件换成桌面套件：
  // DGroup / DRow / DSwitch / DSelect / DButton，自定义行照 kit.css 的 .drow.cr；上限用下拉（选回默认值 = 这一项恢复默认）。
  // 状态与动作在 ./store.svelte.js，这里只画。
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
  import {
    collabSet as C, rk, limitName, memorySourceName, collabRows, collabAgents, memOf, loadMemory, viewEntry, closing,
    toggleSpace, addSpace, setAgent, setAskFirst, setDebug, setLimit, resetLimits, setMemoryDir, turnOffSpace, saveHint,
  } from './store.svelte.js';
  import {
    parseDeskSub, rowOf, limitKeys, effectiveLimits, limitChanged, anyLimitChanged, limitOptions,
    agentOn, lastAgent, memoryView, midPath, hintDirty, HINT_MAX,
  } from './core.js';

  const D = useDesk();
  const P = $derived(parseDeskSub(D.clSub));
  const R = $derived(collabRows());
  const row = $derived(P.page === 'space' ? rowOf(R, P.key) : null);
  const keys = $derived(limitKeys(C.defaults, C.range));
  const loading = $derived(!hub.ready && !R.on.length && !R.off.length);
  const fl = (id) => (D.fl ? D.fl(id) : false);

  // 详情页露面（或换了一个空间）时问一次记忆状态；只跟路径这个字符串走
  const memPath = $derived(row && row.on ? row.path : '');
  $effect(() => { if (memPath) loadMemory(memPath); });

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
  async function off(r) { if (await turnOffSpace(r)) D.subUp(); }

  const limitSelect = (k) => limitOptions(k, C.defaults, C.range).map((o) => ({ value: o.value, label: o.isDefault ? t('{n}（默认）', { n: o.value }) : String(o.value) }));

  let edits = $state({});
  const draftOf = (a) => (edits[a.id] !== undefined ? edits[a.id] : a.hint);
  async function save(a, text) { if (await saveHint(a.id, text)) delete edits[a.id]; }
</script>

{#snippet chev()}<svg class="dpr-chev" viewBox="0 0 6 10" width="6" height="10" aria-hidden="true"><path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>{/snippet}
{#snippet subhd(title)}
  <div class="subhd">
    <button class="sub-back" onclick={() => D.subUp()} title={t('返回 (Esc)')}>
      <svg viewBox="0 0 10 16" width="7" height="12" aria-hidden="true"><path d="M8.5 1 2 8l6.5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <span>{t('协作')}</span>
    </button>
    <h2>{title}</h2>
  </div>
{/snippet}

<!-- ─────────── 协作空间列表 ─────────── -->
{#snippet pList()}
  {#if loading}
    <DGroup><DRow title={t('加载中…')} /></DGroup>
  {:else}
    {#if R.on.length}
      <DGroup label={t('协作空间')}>
        {#each R.on as r (r.key)}
          {@const e = C.err['ws:' + r.key]}
          <!-- 一行两块命中区（同 Claude 分区「子 agent 调用策略」那一行）：行按钮铺满整行、点了进详情；开关压在上面 -->
          <div class="drow cr dpr" class:hl={fl('collab-sp:' + r.key)} role="group" aria-label={r.name}>
            <button class="dpr-go" onclick={() => D.navigate('collab#sp:' + r.key)}>
              <span class="cr-t">{r.name}</span>
              <span class="cr-s" class:bad={!!e}>{e || midPath(r.path, 64)}</span>
            </button>
            <span class="dpr-sw">{#key C.reset['ws:' + r.key] || 0}<DSwitch checked={true} disabled={!!C.busy['ws:' + r.key]} onchange={() => toggleSpace(r)} />{/key}</span>
            {@render chev()}
          </div>
        {/each}
      </DGroup>
    {/if}
    <DGroup label={t('工作空间')}>
      {#each R.off as r (r.key)}
        {@const e = C.err['ws:' + r.key]}
        <div class="drow cr">
          <span class="cr-tx"><span class="cr-t">{r.name}</span><span class="cr-s" class:bad={!!e}>{e || midPath(r.path, 64)}</span></span>
          <span class="cr-tr">{#key C.reset['ws:' + r.key] || 0}<DSwitch checked={false} disabled={!!C.busy['ws:' + r.key]} onchange={() => toggleSpace(r)} />{/key}</span>
        </div>
      {/each}
      <div class="drow cr">
        <span class="cr-tx"><span class="cr-t">{t('其他文件夹')}</span>{#if C.err.add}<span class="cr-s bad">{C.err.add}</span>{/if}</span>
        <span class="cr-tr"><DButton size="sm" disabled={!!C.busy.add} onclick={() => pick('add')}>{t('选择文件夹…')}</DButton></span>
      </div>
    </DGroup>
    <DGroup>
      <DRow title={t('各 agent 适合的任务')} highlight={fl('collab-hints')} onclick={() => D.navigate('collab#hints')} />
    </DGroup>
  {/if}
{/snippet}

<!-- ─────────── 某个协作空间 ─────────── -->
{#snippet pSpace(r)}
  {@render subhd(r.name)}
  {#if !r.on}
    <DGroup>
      <div class="drow cr">
        <span class="cr-tx"><span class="cr-t">{t('开启协作')}</span><span class="cr-s" class:bad={!!C.err['ws:' + r.key]}>{C.err['ws:' + r.key] || midPath(r.path, 64)}</span></span>
        <span class="cr-tr">{#key C.reset['ws:' + r.key] || 0}<DSwitch checked={false} disabled={!!C.busy['ws:' + r.key]} onchange={() => toggleSpace(r)} />{/key}</span>
      </div>
    </DGroup>
  {:else}
    <!-- e = 已落定的登记叠上排队中的改动；请求体由写队列按落定值另算 -->
    {@const e = viewEntry(r)}
    {@const ags = collabAgents()}
    {@const eff = effectiveLimits(e ? e.limits : null, C.defaults, C.range)}
    {@const z = closing(r)}
    <DGroup>
      <!-- 整条路径折行显示，看得到最后一段 -->
      <div class="drow cr"><span class="cr-tx"><span class="cr-t">{t('文件夹')}</span><span class="cr-s path sel-text">{r.path}</span></span></div>
      <!-- 主页上只显示有工作组在活动的协作空间：新建目标从这里开（表单在主页上，见 components/collab/goalRequest.svelte.js） -->
      <div class="drow cr">
        <span class="cr-tx"><span class="cr-t">{t('新建目标')}</span><span class="cr-s">{t('在主页打开新建目标的表单')}</span></span>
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
        <span class="cr-tx"><span class="cr-t">{t('协作调试')}</span><span class="cr-s" class:bad={!!C.err[rk(r.key, 'debug')]}>{C.err[rk(r.key, 'debug')] || t('会话把协作中遇到的问题记入反馈文件夹')}</span></span>
        <span class="cr-tr">{#key C.reset[rk(r.key, 'debug')] || 0}<DSwitch checked={!!(e && e.debug)} disabled={!e || z || !!C.busy[rk(r.key, 'debug')]} onchange={(v) => setDebug(r, v)} />{/key}</span>
      </div>
    </DGroup>

    {#if e && keys.length}
      <DGroup label={t('上限')}>
        {#each keys as k (k)}
          {@const ek = rk(r.key, 'lim:' + k)}
          <div class="drow cr" class:hl={fl('collab-lim:' + k + ':' + r.key)}>
            <span class="cr-tx">
              <span class="cr-t">{limitName(k)}{#if limitChanged(e.limits, k, C.defaults, C.range)}<i class="chg" title={t('已改过默认值')}></i>{/if}</span>
              {#if C.err[ek]}<span class="cr-s bad">{C.err[ek]}</span>{/if}
            </span>
            <span class="cr-tr">{#key C.reset[ek] || 0}<DSelect options={limitSelect(k)} value={eff[k]} disabled={z || !!C.busy[ek] || !!C.busy[rk(r.key, 'limits')]}
              onchange={(v) => setLimit(r, k, Number(v))} width="120px" />{/key}</span>
          </div>
        {/each}
        {#if anyLimitChanged(e.limits, C.defaults, C.range)}
          <div class="drow cr">
            <span class="cr-tx">{#if C.err[rk(r.key, 'limits')]}<span class="cr-s bad">{C.err[rk(r.key, 'limits')]}</span>{/if}</span>
            <span class="cr-tr"><DButton size="sm" disabled={z || !!C.busy[rk(r.key, 'limits')]} onclick={() => resetLimits(r)}>{t('恢复默认')}</DButton></span>
          </div>
        {/if}
      </DGroup>
    {/if}

    {#if e}
      {@const mv = memoryView(e, memOf(r.path))}
      {@const me = C.err[rk(r.key, 'mem')]}
      <DGroup label={t('记忆目录')} foot={t('协作空间内的各 agent 共用这个目录中的记忆。')}>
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
            <DButton size="sm" disabled={z || !!C.busy[rk(r.key, 'mem')]} onclick={() => pick('mem', r)}>{t('选择文件夹…')}</DButton>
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
  {/if}
{/snippet}

<!-- ─────────── 各 agent 适合的任务 ─────────── -->
{#snippet pHints()}
  {@render subhd(t('各 agent 适合的任务'))}
  {#if C.hints === null}
    <DGroup><DRow title={C.hintsErr || t('加载中…')} /></DGroup>
  {:else}
    {#each C.hints as a (a.id)}
      {@const k = 'hint:' + a.id}
      {@const draft = draftOf(a)}
      <DGroup label={agentName(a.id)}>
        <div class="drow cr hint">
          <textarea rows="3" maxlength={HINT_MAX} value={draft} aria-label={agentName(a.id)} disabled={!!C.busy[k]}
            oninput={(ev) => { edits[a.id] = ev.currentTarget.value; }}
            onkeydown={(ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && hintDirty(draft, a.hint)) { ev.preventDefault(); save(a, draft); } }}></textarea>
        </div>
        {#if C.err[k] || hintDirty(draft, a.hint) || a.hintBy === 'user'}
          <div class="drow cr">
            <span class="cr-tx">{#if C.err[k]}<span class="cr-s bad">{C.err[k]}</span>{/if}</span>
            <span class="cr-tr">
              {#if a.hintBy === 'user'}<DButton size="sm" variant="ghost" disabled={!!C.busy[k]} onclick={() => save(a, '')}>{t('恢复默认')}</DButton>{/if}
              {#if hintDirty(draft, a.hint)}<DButton size="sm" variant="primary" disabled={!!C.busy[k]} onclick={() => save(a, draft)}>{C.busy[k] ? t('保存中…') : t('保存')}</DButton>{/if}
            </span>
          </div>
        {/if}
      </DGroup>
    {/each}
  {/if}
{/snippet}

{#if P.page === 'hints'}{@render pHints()}
{:else if row}{@render pSpace(row)}
{:else}{@render pList()}{/if}

{#if picking}
  {@const pk = picking}
  <ProjectPicker title={pk.kind === 'mem' ? t('选择记忆目录') : t('选择文件夹')}
    hint={pk.kind === 'mem' ? t('把文件夹拖进底栏，设为这个协作空间的记忆目录') : t('把文件夹拖进底栏，将它设为协作空间')}
    preferPath={pk.kind === 'mem' ? (pk.row && pk.row.entry && pk.row.entry.memoryDir) || (pk.row && pk.row.path) || '' : ''}
    onPick={(p) => { picking = null; if (p) picked(pk.kind, pk.row, p); }} onClose={() => { picking = null; }} />
{/if}

<style>
  @import '../../../desktop/settings/kit.css';
  .cr-t.mono { font-family: var(--font-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 12px; overflow-wrap: anywhere; }
  .cr-t .chg { margin-left: 2px; }
  .cr-s.path { font-family: var(--font-mono, ui-monospace, Menlo, Consolas, monospace); font-size: 12px; overflow-wrap: anywhere; }
  .note.bad { color: var(--dsk-crit); }
  /* 擅长表的输入框：同 Antigravity 分区「系统提示追加」那一块的画法 */
  .hint textarea { display: block; width: 100%; box-sizing: border-box; min-height: 64px; max-height: 200px; resize: vertical; padding: 8px 10px;
    border: none; border-radius: var(--dsk-r-sm); background: var(--dsk-panel); box-shadow: 0 0 0 1px var(--dsk-line);
    font-family: var(--dsk-font); font-size: var(--dsk-fs-ui); line-height: 1.5; color: var(--dsk-ink); }
  .hint textarea:focus { outline: none; box-shadow: var(--dsk-focus); background: var(--dsk-panel-strong); }
  .hint textarea:disabled { opacity: .55; }
</style>
