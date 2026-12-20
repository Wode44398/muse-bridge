<script>
  import { onMount, untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { codex, errText, resumeAll, refreshSessions } from '../../../lib/codex/store.svelte.js';
  import { codexApi } from '../../../lib/codex/api.js';
  import { nameOf, inboxRows, dateText, visit, seen, activeProject } from '../../../lib/codex/journal.svelte.js';
  import Icon from '../Icon.svelte';
  import Artifacts from './Artifacts.svelte';
  import TimelineRow from './TimelineRow.svelte';
  import Repository from './Repository.svelte';
  import './journal.css';

  let { view } = $props();
  const timeline = $derived(view === 'timeline'), search = $derived(view === 'search');
  let project = $state(untrack(() => view === 'timeline' ? activeProject() : ''));
  let kind = $state(''), sid = $state(''), q = $state(''), model = $state(''), days = $state(0);
  let refresh = $state(0), input = $state(null), filters = $state(false);
  let rows = $state.raw([]), models = $state.raw([]), total = $state(0), partial = $state(0);
  let repo = $state.raw(null), error = $state(''), gitError = $state(''), loading = $state(false);
  let request;
  const inbox = $derived(view === 'inbox' ? inboxRows().filter(r => !project || r.projectId === project) : []);
  const headings = $derived([t('待审批'), t('待回复'), t('异常与中断'), t('子会话汇报'), t('未读回复')]);
  const icons = ['shield','msg','warn','collab','check'];
  const fileView = $derived(search && (kind === 'file' || (!kind && !q.trim())));
  const kinds = $derived(search
    ? [['',t('全部')],['chat',t('对话')],['code',t('代码')],['tool',t('工具')],['file',t('产物')]]
    : [['',t('全部')],['code',t('文件变更')],['commit',t('提交')],['test',t('测试')],['file',t('产物')]]);
  const types = $derived({ title:t('线程'),user:t('提问'),assistant:t('回复'),code:t('代码'),tool:t('工具'),file:t('产物') });
  const query = $derived({ mode:view, project, kind, sid, q:q.trim(), model, since:days ? Date.now() - days*86400000 : 0 });
  const scope = $derived(codex.sessions.filter(s => s.projectId === project));
  const commits = $derived(timeline && !sid && (!kind || kind === 'commit') ? repo?.commits || [] : []);
  // 两种来源分别翻页；在较新的分页边界处截断，避免先显示很老的提交再向中间插入问答。
  const boundary = $derived(Math.max(rows.length < total ? rows.at(-1)?.at || 0 : 0, repo?.more && commits.length ? commits.at(-1).at : 0));
  const list = $derived(timeline ? [...rows,...commits].filter(r => r.at >= boundary).sort((a,b) => b.at-a.at) : rows);
  const complete = $derived(rows.length >= total && (!repo?.more || !!sid || !!kind && kind !== 'commit'));
  const currentName = (r) => r.projectId === 'projectless' ? t('无项目') : codex.projects.find(p => p.id === r.projectId)?.name || r.project;
  const dayOf = (at) => new Date(at).toLocaleDateString(undefined, { year:'numeric',month:'long',day:'numeric' });
  const timeOf = (at) => new Date(at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',hour12:false});

  onMount(() => {
    if (view === 'inbox') { resumeAll(); refreshSessions(); }
    if (search && matchMedia('(pointer:fine)').matches) input?.focus();
    return () => request?.abort();
  });
  function reload() {
    if (view === 'inbox') { resumeAll(); refreshSessions(); }
    else refresh++;
  }

  async function fetchPage(filter, append) {
    request?.abort();
    const abort = request = new AbortController();
    const offset = append ? rows.length : 0;
    loading = true; error = '';
    const tasks = [];
    if (filter.kind !== 'commit' && (!append || offset < total)) tasks.push(
      codexApi.history({ ...filter, offset }, abort.signal).then(data => {
        if (abort.signal.aborted) return;
        rows = append ? [...rows, ...data.rows] : data.rows;
        total = data.total; partial = data.partial; models = data.models;
      }).catch(e => { if (!abort.signal.aborted) error = errText(e); })
    );
    if (timeline && project && project !== 'projectless' && (!append || repo?.more)) {
      const prior = append ? repo.commits : [];
      tasks.push(codexApi.git(filter.project,'overview',{ offset:prior.length }).then(data => {
        if (!abort.signal.aborted) repo = { ...data, commits:[...prior,...data.commits] };
      }).catch(e => { if (!abort.signal.aborted) gitError = errText(e); }));
    }
    await Promise.all(tasks);
    if (!abort.signal.aborted) loading = false;
  }

  $effect(() => {
    if (view === 'inbox') return;
    if (timeline && project !== 'projectless' && codex.projects.length && !codex.projects.some(p => p.id === project)) { project = codex.projects[0].id; sid = ''; return; }
    const filter = query;
    if (timeline && !codex.projects.length && project !== 'projectless') return;
    void refresh;
    request?.abort();
    rows = []; repo = null; error = ''; gitError = ''; total = 0; partial = 0;
    if ((timeline && !project) || (search && !filter.q && filter.kind && filter.kind !== 'file')) { loading = false; return; }
    loading = true;
    const timer = setTimeout(() => fetchPage(filter,false), search && filter.q ? 230 : 0);
    return () => clearTimeout(timer);
  });
</script>

<div class="pg-in j-page">
  <div class="pg-hd">
    <div class="t"><h2>{nameOf(view)}</h2></div>
    <button class="ibtn" title={t('刷新')} aria-label={t('刷新')} onclick={reload}><Icon name="retry" /></button>
  </div>
  {#if search}
    <div class="j-query">
      <Icon name="search" />
      <input bind:this={input} bind:value={q} maxlength="160" aria-label={t('全局搜索')} placeholder={t('搜索对话、代码、工具记录和产物')} onkeydown={e => { if (e.key === 'Escape') q = ''; }} />
      {#if q}<button class="ibtn" aria-label={t('清除搜索')} onclick={() => { q = ''; input?.focus(); }}><Icon name="x" /></button>{/if}
      <button class="ibtn" class:active={filters || project || days || model} aria-label={t('筛选')} aria-expanded={filters} onclick={() => filters = !filters}><Icon name="sliders" /></button>
    </div>
  {/if}
  {#if !search || filters || project || days || model}
    <div class="j-filters">
      <select aria-label={t('项目')} value={project} onchange={e => { project = e.currentTarget.value; sid=''; model=''; }}>
        {#if !timeline}<option value="">{t('全部项目')}</option>{/if}
        {#if codex.sessions.some(s => s.projectId === 'projectless')}<option value="projectless">{t('无项目')}</option>{/if}
        {#each codex.projects as p}<option value={p.id}>{p.name}</option>{/each}
      </select>
      {#if timeline && kind !== 'commit'}
        <select aria-label={t('线程')} bind:value={sid}>
          <option value="">{t('全部线程')}</option>
          {#each scope as s}<option value={s.id}>{s.title}</option>{/each}
        </select>
      {:else if search}
        <select aria-label={t('时间范围')} bind:value={days}>
          <option value={0}>{t('全部时间')}</option><option value={1}>{t('最近 24 小时')}</option>
          <option value={7}>{t('最近 7 天')}</option><option value={30}>{t('最近 30 天')}</option>
        </select>
        <select aria-label={t('模型')} bind:value={model}>
          <option value="">{t('全部模型')}</option>
          {#each models as m}<option value={m}>{m}</option>{/each}
        </select>
      {:else if inbox.some(r => r.session)}
        <button class="j-link" onclick={() => inbox.forEach(r => seen(r.session))}>{t('全部标为已读')}</button>
      {/if}
    </div>
  {/if}
  {#if view === 'inbox'}
    {#each inbox as r,i}
      {#if inbox[i-1]?.priority !== r.priority}<h3>{headings[r.priority]}</h3>{/if}
      <button class="j-result" onclick={() => visit(r)}>
        <span class="j-glyph" class:negative={r.priority === 2}><Icon name={icons[r.priority]} /></span>
        <span class="j-copy"><b>{r.title || t('新线程')}</b><span>{r.text}</span>
          <small>{currentName(r) || ''}　{dateText(r.at)}</small></span>
        <Icon name="fwd" />
      </button>
    {:else}
      <div class="j-empty"><Icon name="check" />{codex.listError || t('暂无待处理事项')}</div>
    {/each}
  {:else}
    <div class="j-tabs">
      {#each kinds as pair}
        <button aria-pressed={kind === pair[0]} onclick={() => { kind = pair[0]; if (kind === 'commit') sid=''; }}>{pair[1]}</button>
      {/each}
    </div>
    {#if timeline && !sid && (!kind || kind === 'code') && repo?.repo}
      {#key repo}<Repository {project} {repo} {reload} />{/key}
    {/if}
    {#if gitError}<p class="j-error">{gitError}</p>{/if}
    {#if timeline}
      {#each list as row,i (row.rev || row.sid + '-' + row.index)}
        {#if !i || dayOf(row.at) !== dayOf(list[i-1].at)}<h3>{dayOf(row.at)}</h3>{/if}
        <div class="j-event">
          <time>{row.approximate ? '≈' : ''}{timeOf(row.at)}</time>
          <span class="j-marker"><Icon name={row.rev ? 'branch' : row.changes.length ? 'edit' : 'msg'} /></span>
          {#if row.rev}<Repository {project} commit={row} {reload} />
          {:else}<TimelineRow {row} />{/if}
        </div>
      {/each}
    {:else if fileView && rows.length}
      <h3>{q.trim() ? t('产物') : t('最近产物')}</h3>
      <Artifacts files={rows} gallery />
    {:else}
      {#if total}<h3>{t('{n} 条结果',{n:total})}</h3>{/if}
      {#each rows as r}
        {@const idx = r.text.toLowerCase().indexOf(q.trim().toLowerCase())}
        <button class="j-result" onclick={() => visit(r)}>
          <span class="j-copy"><b>{r.title}</b><span class="j-snippet">{#if idx >= 0}{r.text.slice(0,idx)}<mark>{r.text.slice(idx,idx+q.trim().length)}</mark>{r.text.slice(idx+q.trim().length)}{:else}{r.text}{/if}</span>
            <small>{types[r.kind]}　{currentName(r) || ''}　{r.model}　{r.approximate ? '≈' : ''}{dateText(r.at)}</small></span>
          <Icon name="fwd" />
        </button>
      {/each}
    {/if}
    {#if error}<p class="j-error">{error} <button class="j-link" onclick={reload}>{t('重试')}</button></p>
    {:else if loading}<div class="j-empty"><svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg>{t('正在读取记录…')}</div>
    {:else if !list.length && !(timeline && repo?.files?.length && !sid && (!kind || kind === 'code'))}
      <div class="j-empty">{timeline && !project ? t('请先添加项目') : search && !q.trim() && !fileView ? t('请输入搜索内容') : fileView ? t('暂无产物') : kind === 'commit' && repo && !repo.repo ? t('当前项目未使用 Git') : t('没有匹配的记录')}</div>
    {:else if !complete}<button class="tbtn j-more" onclick={() => fetchPage(query,true)}>{t('加载更多')}</button>{/if}
    {#if partial}<p class="j-foot">{t('部分线程缺少完整的工具记录。≈ 表示线程更新时间。')}</p>{/if}
  {/if}
</div>
