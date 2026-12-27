<script>
  // 一段会话：正文，底下是代发。对象写在输入框上面；草稿按对象和会话分开存，离开再回来还在。逻辑在 state/proxy-chat.svelte.js
  import { onDestroy, tick, untrack } from 'svelte';
  import { ui } from '../../lib/state.svelte.js';
  import { t, tr } from '../../lib/i18n.js';
  import { Act, Ask, Btn, Options, Row } from '../ui.js';
  import { allowed, nameOf, of, readArg, show } from '../adapters/activity.svelte.js';
  import { cx } from '../context.svelte.js';
  import { createChat } from '../state/proxy-chat.svelte.js';
  let { arg } = $props();
  const { id, sid } = untrack(() => readArg(arg)), self = id === 'admin', chat = createChat(id, sid);
  const can = $derived(allowed(id)), who = $derived(nameOf(id)), q = $derived(chat.question);
  const off = show(of('sessions', id));   // 页名要用它的标题
  onDestroy(() => { off(); chat.leave(); });

  let box = $state(/** @type {HTMLElement | null} */ (null)), stay = true;
  const scroller = () => box?.closest('.lk-scroll');
  const down = () => { const s = scroller(); if (s) s.scrollTop = s.scrollHeight; };
  // 往上翻着看的时候不拽回底下
  $effect(() => { const s = scroller(); if (!s) return; const f = () => { stay = s.scrollTop + s.clientHeight > s.scrollHeight - 80; }; s.addEventListener('scroll', f, { passive: true }); return () => s.removeEventListener('scroll', f); });
  $effect(() => { chat.msgs.length; chat.msgs.at(-1)?.text; q; if (untrack(() => stay)) tick().then(down); });

  // 名单、授权到了再读：没允许看内容的不去读，服务器会拒绝，还会多记一条
  const wait = $derived(!self && can.view === undefined && can.assist === undefined), blind = $derived(!self && !wait && !can.view);
  $effect(() => { if (!wait && !blind) return untrack(() => show(chat)); });
  // 停止接收以后服务器上那一轮照跑：跑完再读一次
  let was = false;
  $effect(() => { const on = chat.running; untrack(() => { if (was && !on && !chat.busy) { chat.over(); if (!blind) chat.read(true); } was = on; }); });

  let ask = $state.raw(/** @type {any} */ (null)), checking = $state(false);
  const ready = $derived(!!chat.text.trim() && !chat.busy && !checking && can.assist === true && !ui.offline && !(sid && !blind && chat.load === 'loading'));
  async function send() {
    if (!ready) return;
    checking = true;
    const live = await chat.checkRunning();
    checking = false;
    const go = () => { stay = true; chat.send(); };
    // 同一会话再发一条会顶掉正在跑的那一轮
    if (live) ask = { q: t('中止运行中的对话并发送？'), t: t('该会话有一轮正在运行。发送后该轮将中止，未完成的内容不会继续生成。'), yes: t('中止并发送'), red: true, fn: go }; else go();
  }
  const key = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !cx.touch) { e.preventDefault(); send(); } };
  const hint = $derived(self ? t('输入消息…') : wait ? '' : !can.assist ? t('该成员未允许代发消息，需由其本人在设置中开启') : chat.sid && !can.view ? t('仅可继续由你代发创建的会话') : t('代 {user} 发送消息…', { user: who }));
</script>

<div class="th" bind:this={box}>
  <div class="ms">
    {#if chat.load === 'failed'}<Row label={t('会话内容')} state="unread" onretry={() => chat.read(true)} />
    {:else if blind && sid && !chat.msgs.length}<p class="none">{t('该成员未允许查看对话内容，仅显示标题与时间。')}</p>
    {:else if chat.load === 'loading' || (sid && wait)}{#each { length: 4 } as _, i (i)}<Row loading />{/each}
    {:else if chat.why}<p class="none">{chat.why}</p>
    {:else if !chat.msgs.length}<p class="none">{sid ? t('暂无消息') : t('发送消息以新建会话')}</p>{/if}
    {#each chat.msgs as m, i (i)}
      <div class="m {m.role}"><p>{m.text}{#if chat.busy && !m.text && i === chat.msgs.length - 1}<span class="dim">{t('正在思考…')}</span>{/if}</p></div>
    {/each}
  </div>

  <div class="to">
    {#if q}
      <div class="q" role="group" aria-label={t('Claude 的提问')}>
        {#if q.offer}
          <h3 class="lk-akt">{t('新建会话处理此任务？')}</h3>{#if q.title}<p class="lk-akp">{q.title}</p>{/if}
          <div class="lk-fa"><Btn kind="quiet" busy={chat.answering} onclick={() => chat.answer(false, 'here')}>{t('在此处理')}</Btn><Btn kind="main" busy={chat.answering} onclick={() => chat.answer(false, 'new_session')}>{t('新会话')}</Btn></div>
        {:else}
          <h3 class="lk-akt">{t('Claude 的提问')}</h3>
          {#each q.questions as x, i (i)}<p class="lk-akp">{tr(x.question) || ''}</p><Options options={(x.options || []).map((o) => ({ value: o.label, label: tr(o.label), desc: o.description ? tr(o.description) : '' }))} value={q.picks[i]} label={tr(x.question) || ''} onchange={(v) => (q.picks[i] = v)} />{/each}
          <div class="lk-fa"><Btn kind="quiet" busy={chat.answering} onclick={() => chat.answer(true)}>{t('跳过')}</Btn><Btn kind="main" busy={chat.answering} busyText={t('正在提交…')} onclick={() => chat.answer(false)}>{t('提交')}</Btn></div>
        {/if}
      </div>
    {/if}
    {#if chat.running}<p class="say" role="status">{t('该会话正在运行，完成后将显示新内容')}</p>{/if}
    {#if chat.fail}<p class="say lk-err" role="alert">{chat.fail}</p>{/if}
    <Ask {ask} onclose={() => (ask = null)} />
    <p class="who" id="thread-to"><span>{t('发送对象')}</span><b>{self ? t('管理员本人') : who}</b>{#if !self}<span>{t('管理员代发')}</span>{/if}</p>
    <div class="in">
      <textarea class="lk-area" rows="1" placeholder={hint} aria-label={t('消息')} aria-describedby="thread-to" disabled={!can.assist} bind:value={chat.text} onkeydown={key}></textarea>
      {#if chat.busy}<Act onclick={() => chat.stop()}>{t('停止接收')}</Act>{:else}<Btn kind="main" disabled={!ready} onclick={send}>{self ? t('发送') : t('代发')}</Btn>{/if}
    </div>
  </div>
</div>

<style>
  /* 输入贴着底边：内容不满一屏时也落在最下面。112 是页头，手机 158 */
  .th { display: flex; flex-direction: column; min-height: calc(100dvh - 112px - var(--lk-top)); margin-bottom: calc(-72px - var(--lk-bottom)); }
  :global(.look.phone) .th { min-height: calc(100dvh - 158px - var(--lk-top)); margin-bottom: calc(-56px - var(--lk-bottom)); }
  .ms { flex: 1; padding-bottom: 28px; }
  .none { color: var(--lk-ink3); padding: 12px 0 !important; border-top: 1px solid var(--lk-line); }
  .m { display: flex; margin-top: 18px; }
  .m:first-child { margin-top: 0; }
  .m p { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; font-size: 15px; line-height: 24px; max-width: 720px; }
  .m.user { justify-content: flex-end; }
  .m.user p { max-width: 82%; padding: 8px 14px !important; border-radius: 18px; background: var(--lk-fill); }
  .dim { color: var(--lk-ink3); }
  .to { position: sticky; bottom: 0; z-index: 1; background: var(--lk-sky); padding: 0 0 calc(18px + var(--lk-bottom)); }
  .to::before { content: ''; position: absolute; left: 0; right: 0; bottom: 100%; height: 24px; background: linear-gradient(transparent, var(--lk-sky)); pointer-events: none; }
  .q { border-top: 1px solid var(--lk-line); padding: 12px 0 14px; max-height: 46dvh; overflow: auto; }
  .say { font-size: 13px; line-height: 18px; color: var(--lk-ink2); padding: 0 0 8px !important; }
  .say.lk-err { color: var(--lk-red); }
  .who { display: flex; gap: 10px; align-items: baseline; border-top: 1px solid var(--lk-line); padding: 10px 0 0 !important; font-size: 13px; line-height: 18px; color: var(--lk-ink3); }
  .who b { color: var(--lk-ink); }
  .in { display: flex; align-items: flex-end; gap: 14px; }
  .in .lk-area { flex: 1; min-width: 0; resize: none; min-height: 40px; max-height: 160px; padding: 10px 0; font-size: 15px; field-sizing: content; overflow: auto; }
  :global(.look.phone) .in .lk-area { font-size: 16px; }
</style>
