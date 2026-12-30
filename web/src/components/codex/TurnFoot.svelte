<script>
  import VideoThumb from './VideoThumb.svelte';
  // 一轮收尾之后挂在回答下面的：出错提醒（重试 / 查看原文 / 账号用不了时换号继续）、计划模式出的计划（「是的，执行此计划」）、
  // 改动卡（点了进右侧「审阅」）、这一轮做出来的文件。提醒一律同一种平铺浅底（.note），不加彩条彩点。
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { t, tr } from '../../lib/i18n.js';
  import { renderMarkdown, renderStreamingMarkdown } from '../../lib/md.js';
  import { codexArtifactUrl, openPreview, kindOf } from '../../lib/preview.svelte.js';
  import { openCodexDock } from '../../lib/dock.svelte.js';
  import { codex, send, continueTurn, isAdmin, errText } from '../../lib/codex/store.svelte.js';
  import { codexApi } from '../../lib/codex/api.js';
  import { accLabel, whoseLabel } from '../../lib/codex/settings-logic.js';
  import { turnSummary } from '../../lib/codex/turns.js';
  import { splitPath, bar5 } from '../../lib/codex/thread/diff.js';
  import { fmtUntil, pickAccount, firstLine, isMultiline, fmtSize, inlinePaths, answerShows, pathKey } from '../../lib/codex/thread/words.js';
  import { codexImages, codexMdClick, openCodexFile } from '../../lib/codex/thread/links.js';
  import { rise } from '../../lib/codex/thread/fx.js';

  let { turn, sid = '', last = false, running = false } = $props();

  // 在你眼前跑完的这一轮：卡片从下面淡上来；打开旧线程时直接摆好
  const wasLive = untrack(() => turn.live);
  const enter = (node) => { if (wasLive) rise(node); };

  /* ---------------- 出错 ---------------- */

  const err = $derived(turn.status === 'error' ? turn.error : null);
  const limit = $derived(err?.limit && !err.limit.switched ? err.limit : null);
  // 重开线程时从 Codex 的历史里认出来的（past）不一定记着是哪个号：最后一轮就是线程此刻所在的号
  const stuckAt = $derived(limit ? limit.accountId || (last && codex.threads[sid]?.accountId) || '' : '');
  const hub = $derived(stuckAt === 'hub');
  const target = $derived(limit && !hub ? pickAccount(codex.pool, stuckAt, Date.now(), { quota: !limit.kind }) : null);
  const limitTitle = $derived(!limit ? '' : limit.kind ? (limit.past ? t('此账号的登录已失效') : tr(err.message).replace(/[。.]$/, '')) : hub ? t('模型中心额度已用尽') : t('此账号额度已用尽'));
  const accOf = (id) => (codex.pool?.accounts || []).find((x) => x.id === id);
  const accName = (id) => { const a = accOf(id); return a ? [whoseLabel(codex.pool, a), accLabel(a)].filter(Boolean).join(' · ') : ''; };
  // 换号：管理员在号池里换；进沙箱的成员在服务器给他的和他自己的之间换，要换到另一边时按钮上写明
  const canSwitch = $derived(isAdmin() || !!codex.pool?.boxed);
  const switchLabel = $derived(!codex.pool?.boxed || !target || !!target.own === !!accOf(stuckAt)?.own ? t('切换账号继续') : target.own ? t('改用自己的账号继续') : t('改用服务器账号继续'));
  const spoken = $derived(!!(turn.user?.text || turn.user?.attachments?.length));
  // 开跑过的（有编号）：原话已经在 Codex 的历史里，从断的地方接着做，不重发；没真正开跑的才照原话再发一次
  const begun = $derived(!!turn.id && (spoken || !!turn.relay || !!turn.root));
  const canRetry = $derived(last && !running && !turn.live && (begun || spoken));

  let rawOpen = $state(false);
  let busy = $state('');
  let opErr = $state('');

  const again = () => (begun ? continueTurn(turn) : send(turn.user.text, { attachments: turn.user.attachments || [] }));
  function retry() { if (canRetry) again(); }

  async function switchAndGo() {
    if (!target || busy || !sid) return;
    busy = 'switch';
    opErr = '';
    try {
      await codexApi.op('migrate', sid, { toAccount: target.id });
      busy = '';
      again();
    } catch (e) {
      busy = '';
      opErr = errText(e, t('切换失败，请重试'));
    }
  }

  /* ---------------- 计划模式 ---------------- */

  const canRunPlan = $derived(last && !turn.live && !running && turn.status === 'done' && !!turn.planText.trim());
  function runPlan() {
    if (!canRunPlan) return;
    codex.plan = false;
    send(t('是的，执行此计划'));
  }

  /* ---------------- 改动卡 ---------------- */

  const MAX_FILES = 8;
  const sum = $derived(turn.live ? null : turnSummary(turn));
  const files = $derived(sum?.files?.filter((f) => f.a || f.d) || []);
  const review = () => openCodexDock('review');

  /* ---------------- 做出来的文件 ---------------- */

  // 正文里已经就地摆出来的（Codex 生的图等）不再在这里列第二遍
  const inline = $derived(inlinePaths(turn.rows));
  const shown = $derived(answerShows(turn.answer, (turn.attachments || []).filter((a) => a?.path && kindOf(a.name || a.path, a.mime) === 'image').map((a) => a.path)));
  const outs = $derived((turn.live ? [] : turn.attachments || []).filter((a) => a?.path && !inline.has(pathKey(a.path)) && !shown.has(pathKey(a.path))).map((a) => {
    const name = String(a.name || splitPath(a.path).name);
    const k = kindOf(name, a.mime);
    return { ...a, name, kind: k === 'other' ? a.kind || 'other' : k };
  }));
  const imgs = $derived(outs.filter((a) => a.kind === 'image'));
  const docs = $derived(outs.filter((a) => a.kind !== 'image'));
  // 回答里链接出来的文件和正文那条链接去同一处（右侧工作区）；生成的图片整组进查看器，可以左右翻
  function openOut(a) {
    const view = () => openPreview(outs.map((x) => ({ origin: 'codex', id: sid, path: x.path, name: x.name, kind: x.kind, size: x.size, mime: x.mime })), Math.max(0, outs.indexOf(a)));
    if (a.kind === 'image' && a.source !== 'assistant_link') view();
    else openCodexFile(sid, a.path, view);
  }
</script>

{#if turn.planText}
  <div class="cx-planres sq" use:enter>
    <div class="pr-hd"><Icon name="plan" class="mi-ico" /><b>{t('计划')}</b></div>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="md pr-md sel-text" use:codexImages={sid} onclick={(e) => codexMdClick(e, sid)}>{@html turn.live ? renderStreamingMarkdown(turn.planText) : renderMarkdown(turn.planText)}</div>
    {#if canRunPlan}
      <div class="pr-ft"><button class="tbtn pri" onclick={runPlan}>{t('是的，执行此计划')}</button></div>
    {/if}
  </div>
{/if}

{#if err}
  <div class="note sq" class:raw-open={rawOpen} use:enter>
    {#if limit}
      <span class="n-ico"><Icon name="pause" /></span>
      <div class="n-txt sel-text">
        <b>{limitTitle}</b>{#if fmtUntil(limit.until)}{t('，将于 {time} 恢复', { time: fmtUntil(limit.until) })}{/if}
        <div class="n-sub">
          {#if opErr}{opErr}
          {:else if limit.reason === 'migrate-failed' && limit.error}{t('自动切换账号失败：{msg}', { msg: tr(limit.error) })}
          {:else if stuckAt && !hub}{[accName(stuckAt), canSwitch && !target ? (isAdmin() ? t('账号池中无可用账号') : t('没有其他可用账号')) : ''].filter(Boolean).join(' · ')}{/if}
        </div>
      </div>
      <div class="n-act">
        {#if canSwitch && target && last}
          <button class="tbtn pri" onclick={switchAndGo} disabled={!!busy || running} title={begun ? t('切换到 {name}，从中断处继续', { name: accLabel(target) }) : t('切换到 {name} 并重新发送此消息', { name: accLabel(target) })}>
            {#if busy === 'switch'}<svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg>{/if}<span class:ghost={busy === 'switch'}>{switchLabel}</span>
          </button>
        {/if}
        {#if canRetry}<button class="tbtn" onclick={retry}>{t('重试')}</button>{/if}
      </div>
    {:else}
      {@const msg = tr(err.message || '') || t('本轮未完成')}
      <span class="n-ico"><Icon name="warn" /></span>
      <div class="n-txt sel-text">
        <b>{t('本轮失败')}</b>
        <div class="n-sub">{firstLine(msg)}</div>
        {#if isMultiline(msg)}<div class="raw">{msg}</div>{/if}
      </div>
      <div class="n-act">
        {#if canRetry}<button class="tbtn" onclick={retry}>{begun ? t('继续') : t('重试')}</button>{/if}
        {#if isMultiline(msg)}<button class="tbtn" onclick={() => { rawOpen = !rawOpen; }}>{rawOpen ? t('收起') : t('查看原文')}</button>{/if}
      </div>
    {/if}
  </div>
{/if}

{#if files.length}
  <div class="changes sq" use:enter>
    <div class="hd">
      <Icon name="branch" class="mi-ico" />
      <b>{t('已编辑的文件')}</b>
      <span class="st">{t('{n} 个文件已更改', { n: files.length })} · <span class="a">+{sum.a}</span> <span class="d">−{sum.d}</span></span>
      <span class="grow"></span>
      <button class="tbtn" onclick={review}>{t('查看更改')}</button>
    </div>
    {#each files.slice(0, MAX_FILES) as f}
      {@const sp = splitPath(f.path)}
      <button class="cf" onclick={review} title={f.path}>
        <span class="p"><span>{sp.dir}</span>{sp.name}</span>
        <span class="s"><span class="a">+{f.a}</span> <span class="d">−{f.d}</span></span>
        <span class="bar5">{#each bar5(f.a, f.d) as c}<i class={c}></i>{/each}</span>
      </button>
    {/each}
    {#if files.length > MAX_FILES}
      <button class="cf more" onclick={review}><span class="p">{t('另有 {n} 个文件', { n: files.length - MAX_FILES })}</span></button>
    {/if}
  </div>
{/if}

{#if outs.length}
  <div class="outs" use:enter>
    {#if imgs.length}
      <div class="o-imgs">
        {#each imgs as a}
          <button class="o-img sq" onclick={() => openOut(a)} title={a.name}><img src={codexArtifactUrl(sid, a.path, { thumb: 'grid' })} alt={a.name} loading="lazy" /></button>
        {/each}
      </div>
    {/if}
    {#each docs as a}
      <button class="o-file sq" onclick={() => openOut(a)} title={a.path}>
        <span class="th sq">
          {#if a.kind === 'video'}<VideoThumb {sid} file={a} size="small" />
          {:else}<Icon name="file" />{/if}
        </span>
        <span class="tx"><b>{a.name}</b><span>{[a.name.includes('.') ? a.name.split('.').pop().toUpperCase() : '', fmtSize(a.size)].filter(Boolean).join(' · ')}</span></span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .note .n-act .tbtn { position: relative; }
  .note .n-act .tbtn:disabled { opacity: .5; cursor: default; }
  .note .n-act .spin { position: absolute; left: 50%; top: 50%; margin: -7px 0 0 -7px; }
  .note .n-act .ghost { visibility: hidden; }

  .changes .cf.more .p { color: var(--fg3); font-family: var(--font); }

  .cx-planres { --r: 16px; border: 1px solid var(--line2); padding: 10px 14px 12px; }
  .pr-hd { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 12.5px; color: var(--fg2); }
  .pr-hd b { font-weight: 500; color: var(--fg); }
  .pr-md { font-size: 14px; }
  .pr-ft { display: flex; justify-content: flex-end; margin-top: 10px; }

  .outs { display: flex; flex-direction: column; gap: 6px; }
  .o-imgs { display: flex; flex-wrap: wrap; gap: 6px; }
  .o-img { --r: 12px; overflow: hidden; border: 1px solid var(--line2); background: var(--fill1); }
  .o-img img { display: block; height: 140px; max-width: 260px; object-fit: cover; }
  .o-file { align-self: flex-start; max-width: min(100%, 420px); display: flex; align-items: center; gap: 10px; padding: 6px 14px 6px 6px; --r: 12px; background: var(--fill2); font-size: 12.5px; transition: background-color var(--d-2); }
  .o-file:hover { background: var(--fill3); }
  .o-file .th { width: 32px; height: 32px; --r: 8px; display: grid; place-items: center; background: var(--fill3); color: var(--fg2); flex: none; }
  .o-file .th :global(svg) { width: 18px; height: 18px; }
  .o-file .tx { min-width: 0; display: flex; flex-direction: column; }
  .o-file .tx b { font-weight: 500; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .o-file .tx span { color: var(--fg3); font-size: 11.5px; }

  @container cx (max-width: 640px) {
    .changes .hd .st { display: none; }
    .o-img img { height: 110px; max-width: 200px; }
  }
</style>
