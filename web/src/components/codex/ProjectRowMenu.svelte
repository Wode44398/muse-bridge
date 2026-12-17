<script>
  // 侧栏项目行的菜单（右键 / 键盘菜单键 / 手指长按原地松手；openPop('projrow', 行, data)）：
  //   新线程、重命名、复制路径 ｜ 设为 / 取消 / 加入协作空间 ｜ 归档全部线程、移除项目
  // data = { key, id, name, path, known, ids /* 这一组里的线程 id */, onrename /* 侧栏里就地改名 */ }
  // 认不出来的那几组（known 为假：项目被移除了、别的号建的）没有项目可操作，只出「归档全部线程」。
  // 写法同线程菜单：结果写在被点的那一项上（「已复制」、失败原因），不弹提示条；过了确认框之后菜单已经收了的，
  // 结果才走全站那条轻提示。协作空间那一项的判断四个分页共用（lib/collab/spaceSwitch.svelte.js），样子是这一页自己的。
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { uiConfirm } from '../../lib/dialogs.js';
  import { codex, leadOf, newThread, removeProject, archiveThreads, errText } from '../../lib/codex/store.svelte.js';
  import { cxPop, closePop, openPop } from '../../lib/codex/ui.svelte.js';
  import { copyText } from '../../lib/codex/chrome/terminal.js';
  import { spaceSwitch, runSpaceSwitch } from '../../lib/collab/spaceSwitch.svelte.js';
  import { dropToast } from '../../lib/dragdrop.svelte.js';
  import Popover from './Popover.svelte';
  import Icon from './Icon.svelte';

  const open = $derived(cxPop.id === 'projrow');
  const target = $derived(open && cxPop.data ? cxPop.data : { key: '', id: '', name: '', path: '', known: false, ids: [] });
  const ids = $derived(Array.isArray(target.ids) ? target.ids : []);
  // 协作空间那一项此刻是哪一种（跟着总览变）；这套功能没开、这一组没有目录时为 null，不出这一项
  const sw = $derived(open && target.known ? spaceSwitch('codex', { id: target.id, path: target.path, name: target.name }) : null);

  let busy = $state('');        // collab | archive | remove
  let copied = $state(false);
  let err = $state('');
  let keep = false;             // 过了确认框之后带着原因重新打开时，别把原因清掉

  $effect(() => {
    if (!open) return;
    untrack(() => {
      if (keep) { keep = false; return; }
      busy = ''; copied = false; err = '';
    });
  });

  const later = (ms, fn) => setTimeout(fn, ms);
  const running = (id) => { const l = leadOf(id); return l === 'think' || l === 'exec' || l === 'ask' || l === 'write'; };

  function fresh() {
    const id = target.id;
    closePop();
    codex.drawer = false;
    newThread({ projectId: id });
  }

  function rename() {
    const fn = target.onrename;
    closePop();
    fn?.();
  }

  async function copyPath() {
    const p = target.path;
    if (await copyText(p)) { copied = true; later(700, () => closePop('projrow')); }
    else err = t('未能写入剪贴板：{text}', { text: p });
  }

  // 确认框那一下会把菜单收掉：失败时带着原因在原来那一行上重新打开
  function reopen(anchor, data, why) {
    err = why;
    if (anchor?.isConnected) { keep = true; openPop('projrow', anchor, data); }
    else dropToast(why);
  }

  async function collab() {
    if (busy || !sw || sw.busy) return;
    const anchor = cxPop.anchor, data = cxPop.data;
    busy = 'collab'; err = '';
    const r = await runSpaceSwitch('codex', { id: target.id, path: target.path, name: target.name });
    busy = '';
    if (r.ok) { closePop('projrow'); return; }
    if (r.cancelled) return;
    if (cxPop.id === 'projrow') err = r.error || t('操作失败');
    else reopen(anchor, data, r.error || t('操作失败'));
  }

  async function archiveAll() {
    if (busy || !ids.length) return;
    const name = target.name, list = [...ids];
    const ok = await uiConfirm(t('归档「{name}」里的全部线程？', { name }), {
      detail: t('正在运行的线程不受影响。已归档的线程可在「设置 › Codex」中恢复。'), okLabel: t('全部归档'),
    });
    if (!ok) return;
    busy = 'archive';
    closePop('projrow');
    const r = await archiveThreads(list, running);
    busy = '';
    if (r.failed) dropToast(t('{n} 条线程未能归档', { n: r.failed }));
    else if (r.skipped) dropToast(t('{n} 条线程正在运行，未归档', { n: r.skipped }));
  }

  async function remove() {
    if (busy) return;
    const anchor = cxPop.anchor, data = cxPop.data;
    const id = target.id, name = target.name;
    const ok = await uiConfirm(t('从侧栏移除「{name}」？', { name }), {
      detail: ids.length
        ? t('文件夹与线程记录将保留，此项目的 {n} 条线程仍显示在侧栏中，可继续对话。重新添加该文件夹后，线程将重新归入此项目。', { n: ids.length })
        : t('文件夹将保留，之后可重新添加。'),
      okLabel: t('移除'), danger: true,
    });
    if (!ok) return;
    busy = 'remove';
    try { await removeProject(id); closePop('projrow'); }
    catch (e) { reopen(anchor, data, errText(e, t('移除项目失败'))); }
    finally { busy = ''; }
  }

  // 协作空间那一项的字与图标：设为 / 取消 / 加入
  const swLabel = $derived(!sw ? '' : sw.state === 'on' ? t('取消协作空间') : sw.state === 'out' ? t('加入协作空间') : t('设为协作空间'));
</script>

<Popover id="projrow" side="bottom" align="start" width={252} label={target.known ? t('项目操作') : t('历史线程')}>
  {#if target.known}
    <div class="pop-sec">
      <button class="mi" role="menuitem" onclick={fresh}>
        <Icon name="compose" class="mi-ico" /><span class="lb">{t('新线程')}</span>
      </button>
      <button class="mi" role="menuitem" onclick={rename}>
        <Icon name="edit" class="mi-ico" /><span class="lb">{t('重命名')}</span>
      </button>
      <button class="mi" role="menuitem" title={target.path} onclick={copyPath}>
        <Icon name="copy" class="mi-ico" /><span class="lb">{copied ? t('已复制') : t('复制路径')}</span>
        {#if copied}<Icon name="check" class="done-ck" />{/if}
      </button>
    </div>
    {#if sw}
      <div class="pop-sep"></div>
      <div class="pop-sec">
        <button class="mi" role="menuitem" disabled={sw.busy || (!!busy && busy !== 'collab')} aria-busy={busy === 'collab' || sw.busy} onclick={collab}>
          <Icon name={sw.state === 'on' ? 'collab-off' : 'collab'} class="mi-ico" /><span class="lb">{swLabel}</span>
          <!-- 取消的是上级目录那个协作空间时，把它的名字写在右边（确认框里也会写明） -->
          {#if sw.state !== 'off' && !sw.own}<span class="sub pm-of">{sw.name}</span>{/if}
        </button>
      </div>
    {/if}
    <div class="pop-sep"></div>
  {:else}
    <p class="past-note">{t('此分组仅包含历史线程。全部归档后，分组将从侧栏消失。')}</p>
    <div class="pop-sep"></div>
  {/if}
  <div class="pop-sec">
    <button class="mi" role="menuitem" disabled={!ids.length || !!busy} onclick={archiveAll}>
      <Icon name="archive" class="mi-ico" /><span class="lb">{t('归档全部线程')}</span>
      {#if ids.length}<span class="sub mono">{ids.length}</span>{/if}
    </button>
    {#if target.known}
      <button class="mi warn" role="menuitem" disabled={!!busy && busy !== 'remove'} aria-busy={busy === 'remove'} onclick={remove}>
        <Icon name="trash" class="mi-ico" /><span class="lb"><span>{t('移除项目')}</span></span>
      </button>
    {/if}
  </div>
  {#if err}<p class="pm-err" role="alert"><Icon name="warn" />{err}</p>{/if}
</Popover>

<style>
  .past-note { margin: 6px 11px 8px; font-size: 12px; color: var(--fg2); line-height: 1.6; }
  .pm-of { max-width: 8.5em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pm-err { display: flex; gap: 7px; align-items: flex-start; margin: 0; padding: 2px 16px 12px; color: var(--fg2); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
  .pm-err :global(svg) { width: 14px; height: 14px; margin-top: 1px; flex: none; color: var(--warn); }
</style>
