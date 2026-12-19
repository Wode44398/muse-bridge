<script>
  // 稍后发送的消息：叠在输入栏上沿。点字可以改（回车存、Esc 放弃），× 删，跑着时「现在插话」，
  // 按住左边的「稍后发送」拖动排序（指针事件，触屏同样能拖）。轮到哪条，哪条往上滑进对话。
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import VideoThumb from './VideoThumb.svelte';
  import { kindOf, openPreview } from '../../lib/preview.svelte.js';
  import Icon from './Icon.svelte';
  import { current, updateQueued, removeQueued, reorderQueue, loadQueue, deliverQueued, errText } from '../../lib/codex/store.svelte.js';
  import { dropIndex } from '../../lib/codex/composer/logic.js';
  import { riseIn, cardOut } from '../../lib/codex/composer/fx.js';
  import { reduced } from '../../lib/codex/motion.js';
  import { haptic } from '../../lib/codex/feedback.js';

  let { busy = false, onrecall = null, onerror = null } = $props();

  const thread = $derived(current());
  const queue = $derived(thread.queue || []);

  // 退场去向：你删的往右让开、现在插话往上一小段，其余（服务端把它发出去了）滑进对话
  const leaving = new Map();
  const howOf = (id, owner) => () => (current().id !== owner ? 'none' : leaving.get(id) || 'up');

  let editing = $state('');
  let editText = $state('');
  let box = $state(null);

  function startEdit(q) {
    if (drag) return;
    editing = q.id;
    editText = q.text;
  }
  async function commitEdit(q) {
    if (editing !== q.id) return;
    const next = editText.trim();
    editing = '';
    if (!next || next === q.text) return;
    const was = q.text;
    q.text = next;
    try { await updateQueued(q.id, next, q.attachments); } catch (e) { q.text = was; onerror?.(errText(e, t('更新失败'))); }
  }
  function editKey(e, q) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); commitEdit(q); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing = ''; }
  }
  function focusOnMount(node) {
    node.focus({ preventScroll: true });
    node.select?.();
  }

  let acting = $state('');
  async function act(q, action) {
    if (!q || acting || !queue.some(x => x.id === q.id)) return;
    const owner = thread;
    acting = q.id;
    const sending = action === 'steer' || action === 'interrupt';
    leaving.set(q.id, sending ? 'steer' : 'right');
    try {
      if (sending) await deliverQueued(q.id, action);
      else {
        const restored = await removeQueued(q.id, action === 'recall');
        if (action === 'recall') {
          if (current() === owner) onrecall?.(restored || q);
          else owner.recalled = restored || q;
        }
      }
      haptic('tick');
    } catch (e) {
      leaving.delete(q.id);
      if (current() === owner) onerror?.(errText(e, sending ? t('插话失败') : t('撤回失败')));
    } finally { acting = ''; }
  }
  export function recallLast() { return act(queue.at(-1), 'recall'); }
  export function forceLast() { return act(queue.at(-1), 'interrupt'); }

  /* ---------------- 拖动排序 ---------------- */
  let drag = $state(null);       // { id, from, to, startY, dy, h, mids, els, pid }
  const GAP = 6;

  function cards() { return box ? [...box.querySelectorAll('.q-card')] : []; }

  function onGripDown(e, i) {
    if (queue.length < 2 || e.button > 0 || editing) return;
    e.preventDefault();
    const els = cards();
    const el = els[i];
    if (!el) return;
    const mids = els.map((c) => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; });
    drag = { id: queue[i].id, from: i, to: i, startY: e.clientY, dy: 0, h: el.offsetHeight + GAP, mids, els, pid: e.pointerId, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  }
  function onGripMove(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    drag.dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(drag.dy) < 4) return;
    if (!drag.moved) { drag.moved = true; haptic('tick'); }
    const to = dropIndex(drag.mids, drag.from, drag.mids[drag.from] + drag.dy);
    if (to !== drag.to) { drag.to = to; haptic('tick'); }
    paint();
  }
  // 其余卡让位：落点和原位之间的那几张各挪一格
  function paint() {
    const { from, to, dy, h, els } = drag;
    els.forEach((c, k) => {
      if (k === from) { c.style.transition = 'none'; c.style.transform = `translateY(${dy}px) scale(1.02)`; c.style.zIndex = '2'; return; }
      let s = 0;
      if (from < to && k > from && k <= to) s = -h;
      if (from > to && k >= to && k < from) s = h;
      c.style.transition = reduced() ? 'none' : 'transform var(--d-3) var(--ease-out)';
      c.style.transform = s ? `translateY(${s}px)` : '';
    });
  }
  function onGripUp(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    const d = drag;
    if (!d.moved) { drag = null; return; }
    const el = d.els[d.from];
    // 先把拖着的那张落到它的新位置，落稳了再一次性交换真实顺序（位置刚好重合，不会跳）
    const settle = () => {
      d.els.forEach((c) => { c.style.transition = 'none'; c.style.transform = ''; c.style.zIndex = ''; });
      drag = null;
      if (d.to !== d.from) {
        const ids = queue.map((q) => q.id);
        const [x] = ids.splice(d.from, 1);
        ids.splice(d.to, 0, x);
        reorderQueue(ids).catch((err) => onerror?.(errText(err, t('排队失败'))));
      }
      requestAnimationFrame(() => d.els.forEach((c) => { c.style.transition = ''; }));
    };
    const target = (d.to - d.from) * d.h;
    if (reduced() || !el) { settle(); return; }
    el.style.transition = 'transform var(--d-3) var(--ease-out)';
    el.style.transform = `translateY(${target}px)`;
    let done = false;
    const fin = () => { if (done) return; done = true; settle(); };
    el.addEventListener('transitionend', fin, { once: true });
    setTimeout(fin, 320);
  }

  // 换了线程：手上的编辑和拖动作废
  $effect(() => {
    const th = thread;
    const id = th.id;
    untrack(() => {
      editing = ''; drag = null;
      if (id) loadQueue(th);
      if (th.recalled) { onrecall?.(th.recalled); delete th.recalled; }
    });
  });
</script>

<div class="q-stack" bind:this={box}>
  {#each queue as q, i (q.id)}
    <div class="q-card sq" class:dragging={drag?.id === q.id && drag.moved} in:riseIn out:cardOut={{ how: howOf(q.id, thread.id) }}>
      <span
        class="qn"
        class:grip={queue.length > 1}
        onpointerdown={(e) => onGripDown(e, i)}
        onpointermove={onGripMove}
        onpointerup={onGripUp}
        onpointercancel={onGripUp}
        role="presentation"
      ><Icon name="clock" />{q.delivery === 'step' ? t('择机插入') : t('完成后发送')}</span>
      {#if editing === q.id}
        <input
          class="qt qe"
          bind:value={editText}
          use:focusOnMount
          onkeydown={(e) => editKey(e, q)}
          onblur={() => commitEdit(q)}
          aria-label={t('编辑待发送消息')}
        />
      {:else}
        {@const videos = (q.attachments || []).filter(a => a.path && (a.kind === 'video' || kindOf(a.name, a.mime) === 'video'))}
        <div class="qt summary">
          {#if videos.length}
            <button type="button" class="cover" aria-label={t('预览 {name}', { name: videos[0].name })}
              onclick={() => openPreview(videos.map(a => ({ ...a, origin: 'codex', id: thread.id, kind: 'video' })), 0)}>
              <VideoThumb file={videos[0]} sid={thread.id} size="small" />
            </button>
          {/if}
          <button type="button" class="edit" onclick={() => startEdit(q)}>{[q.text, ...(q.attachments || []).map(a => a.name)].filter(Boolean).join(' · ')}</button>
        </div>
      {/if}
      {#if busy}
        {#if q.delivery === 'step'}
          <button type="button" class="tbtn" disabled={!!acting} onclick={() => act(q, 'interrupt')}>{t('立即中断')}</button>
        {:else}
          <button type="button" class="tbtn" disabled={!!acting} onclick={() => act(q, 'steer')}>{t('立即插话')}</button>
        {/if}
      {/if}
      <button type="button" class="tbtn" disabled={!!acting} onclick={() => act(q, 'recall')}>{t('撤回')}</button>
      <button type="button" class="ibtn sm" disabled={!!acting} title={t('删除')} aria-label={t('删除')} onclick={() => act(q, 'delete')}><Icon name="x" /></button>
    </div>
  {/each}
</div>

<style>
  .q-stack { display: flex; flex-direction: column; gap: 6px; }
  .q-stack { max-height: min(28dvh, 280px); overflow-y: auto; overscroll-behavior: contain; }
  .q-stack .q-card { flex: none; }
  .q-stack .tbtn { flex: none; white-space: nowrap; min-height: 32px; }
  @container comp (max-width: 460px) {
    .q-stack .q-card { display: grid; grid-template-columns: 1fr auto auto auto; gap: 0 4px; padding: 6px 8px 2px 12px; }
    .q-stack .q-card .qt { grid-column: 1 / -1; grid-row: 1; min-height: 26px; }
    .q-stack .q-card .tbtn { padding: 0 5px; }
  }
  .q-stack:empty { display: none; }
  .q-card { position: relative; will-change: transform; }
  .q-card.dragging { box-shadow: var(--shadow-pop); }
  .qn.grip { cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
  .q-card.dragging .qn.grip { cursor: grabbing; }
  .summary { display: flex; align-items: center; gap: 6px; }
  .cover { flex: none; }
  .edit { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: left; padding: 0; cursor: text; }
  .qe { height: 24px; border: 0; outline: 0; background: var(--fill2); border-radius: 6px; padding: 0 6px; font: inherit; color: var(--fg); }
</style>
