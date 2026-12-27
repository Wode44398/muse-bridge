<script>
  // 清单里的一行 → 画面。搜索结果用的也是它，多给一个 path。所有写操作走 write()，结果画在行上；要先问的就在这一行下面问。
  import { copyText } from '../../lib/clipboard.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { hasNativePickDirectory, nativePickDirectory } from '../../lib/nativeDesktop.js';
  import { Act, ActionRow, ChoiceRow, Meter, NumberRow, Row, Switch, TextRow, ToggleRow } from '../ui.js';
  import { adapterOf, reloadAdapter, splitRef } from '../adapters/index.js';
  import { askOf, closeAsk, hostAsk } from '../ask.svelte.js';
  import { cx } from '../context.svelte.js';
  import { formatLoc, parseLoc } from '../core/loc.js';
  import { text } from '../core/resolve.js';
  import { numberCheck, readNumber, steppable } from './number.js';
  import { draftBad, draftOf, setDraft } from '../draft.svelte.js';
  import { askRestart, closeDialog, dialog, restartWord } from '../restart.svelte.js';
  import { act, acting, blocked, broke, keyOf, recheck, reset, retry, viewCell, waitsRestart, write } from '../write.svelte.js';
  import { listed } from '../core/options.js';
  import { unread } from '../core/unread.js';
  import { useShell } from './ctx.js';
  import { keep } from './keep.svelte.js';
  import ListRows from './ListRows.svelte';
  import PanelHost from './PanelHost.svelte';
  import RestartAsk from './RestartAsk.svelte';

  /** owner：这一页各行多半归谁，归属不同的行才标出来；find：搜索词，标签里加粗 */
  let { row, arg = undefined, path = '', onpath = null, owner = '', find = '' } = $props();
  const { nav, page: scope } = useShell(), uid = $props.id();

  const at = $derived(arg ? { arg } : undefined);
  const ref = $derived('bind' in row ? row.bind : '');
  const cell = $derived(ref ? viewCell(ref, at) : null);
  const blank = $derived(unread(cell));

  // 整表保存的行只写进草稿
  const form = $derived(row.save === 'form');
  const page = $derived.by(() => { const l = parseLoc(row.loc); return l ? formatLoc({ page: l.page, arg: l.arg }) : ''; });
  const draft = $derived(form && ref ? draftOf(page, ref, at) : undefined);
  const going = $derived(!form && (cell?.state === 'saving' || cell?.state === 'waiting'));
  const value = $derived(draft ? draft.value : going ? cell.next : cell?.value);
  const why = $derived(ref && !['status', 'link', 'action'].includes(row.type) ? blocked(ref, at) : '');
  const off = $derived(!!why);
  const hold = $derived(why === 'stale' && !form);   // 断线时写了一半的字先留着
  keep(() => hold);

  const how = $derived({ danger: row.danger, restart: row.restart, confirm: spell(row.confirm) });
  /** 固定的确认文案可以写成函数，点的时候才算 */
  function spell(c) { return !c || c === 'ask' ? c : { on: c.on, title: text(c.title, cx, at), body: text(c.body, cx, at), yes: text(c.yes, cx, at) }; }

  async function set(next, bad = '') {
    if (form) { setDraft(page, ref, at, next, how, bad); return; }
    await write(ref, next, at, how);
    // 选中即试听、试振。手机铃声要先在系统的选择器里挑，这时值还没变，不试
    if (row.preview && viewCell(ref, at)?.value === next) act(row.preview, at);
  }
  // 重新启动的确认全站只有一份，在 restart.svelte.js；从这一行叫的就画在这一行下面
  const run = (a) => (a.act === 'restart.ask' ? (booting ? closeDialog() : askRestart(uid)) : nav.follow({ act: a.act }, at, { how: { danger: a.danger, confirm: spell(a.confirm), inline: true } }));
  const doing = (a) => (a.act === 'restart.ask' ? dialog.going === 'now' : acting(a.act, at));
  const verb = (a, word) => (a.act === 'restart.ask' ? restartWord() : word);

  /* —— 行下的确认 —— */

  const host = { live: () => scope?.active ?? true };
  const asked = $derived([ref, row.act, ...(row.acts || []).map((a) => a.act)].filter(Boolean).map((r) => keyOf(r, at)).join('\n'));
  $effect(() => { const offs = (asked ? asked.split('\n') : []).map((k) => hostAsk(k, host)); return () => offs.forEach((f) => f()); });
  const booting = $derived(dialog.open && dialog.at === uid), BOOT = { q: t('重新启动服务器？') };
  $effect(() => () => { if (dialog.at === uid) closeDialog(); });
  const ask = $derived(booting ? BOOT : askOf(host));
  let boot = $state(false);   // 收起的那一段还要接着画原来的内容
  $effect.pre(() => { if (ask) boot = booting; });

  /* —— 字 —— */

  const options = $derived((row.options || cell?.options || []).map((o) => ({ ...o, label: text(o.label, cx, at), desc: text(o.desc, cx, at), off: text(o.off, cx, at) })));
  // 选不了的在下拉、分段里不列：那里没地方写原因；触屏的选择页照列并写明
  const pickable = $derived(listed(options.filter((o) => !o.off || o.value === value), value, words(cell) || row.empty || ''));
  const onOff = (v) => (v ? t('已开启') : t('已关闭'));   // 写状态：英文里「开启」「关闭」是动作，旁边再有「前往」就像两颗按钮
  /** 一项的值写成字 */
  function words(c) {
    if (!c || c.value === undefined || c.value === null) return '';
    if (c.text !== undefined) return c.text;
    if (typeof c.value === 'boolean') return onOff(c.value);
    const o = (row.options || c.options)?.find((x) => x.value === c.value);
    return o ? text(o.label, cx, at) : String(c.value);
  }
  const TONE = { ok: 'ok', warn: 'warn', bad: 'err' };
  const trailing = $derived(row.value ? words(viewCell(row.value, at)) : '');
  const sub = $derived(typeof row.sub === 'object' && row.sub ? words(viewCell(row.sub.ref, at)) : row.sub || '');

  /* —— 状态：写得怎么样、读得怎么样 —— */

  const acts = $derived([...(row.type === 'action' ? [row] : []), ...(row.acts || [])]);
  const failed = $derived(acts.map((a) => ({ a, why: broke(a.act, at) })).find((x) => x.why));
  const again = () => reloadAdapter(splitRef(ref)[0]);
  const said = $derived.by(() => {
    if (failed) return { state: 'broken', error: failed.why, onretry: () => run(failed.a) };
    if (form) return {};
    // 页里由页顶的提示统一说；搜索结果不在哪一页里，写在行上。断线时重读没有用，连上以后自己会读
    if (blank === 'failed') return path ? { state: 'unread', onretry: again } : {};
    if (!cell || blank) return {};
    if (cell.state === 'failed') return { state: 'rejected', error: cell.error, onretry: () => retry(ref, at) };
    if (cell.state === 'saving' || cell.state === 'waiting') return { state: cell.state };
    if (cell.state === 'unverified') return { state: 'unverified', onrecheck: () => recheck(ref, at) };
    if (path && why === 'stale') return { state: 'outdated', onrecheck: ui.offline ? null : again };
    return waitsRestart(ref, at) ? { state: 'restart' } : {};
  });
  const resets = $derived(cell?.changed && !form && !path && !why && cell.state === 'ok' && adapterOf(ref)?.reset ? () => reset(ref, at, how) : null);
  const common = $derived({
    id: row.id, label: row.label, icon: row.icon || '', dep: !!row.indent && !path, sub, path, onpath, find, danger: !!row.danger && ['action', 'link'].includes(row.type), tag: owner && row.owner !== owner && row.owner === 'device' ? t('仅此设备') : '',
    loading: blank === 'loading', stale: why === 'stale' || cell?.load === 'stale' || blank === 'failed', onreset: resets, ask, onask: booting ? closeDialog : closeAsk, askBody: boot ? restartBody : null, ...said,
  });

  // 拖动时设置页退开、露出底下的壁纸：只有写了 live 的行才有，松手才存
  let dragging = $state(false);
  const live = $derived(row.live ? {
    onstart: () => { ui.settingsPreview = true; dragging = true; },
    onlive: (v) => { adapterOf(ref)?.live?.(splitRef(ref)[1], v, at); },
    onend: () => { ui.settingsPreview = false; dragging = false; },
  } : {});
  $effect(() => () => { if (dragging) ui.settingsPreview = false; });
  // 起点取整到档位上：注册表的下限常是 1，不取整一档一档就是 1、6、11，还到不了头
  const low = $derived(Math.ceil((row.min ?? 0) / (row.step || 1) - 1e-9) * (row.step || 1));

  let copying = $state(false);
  async function copy() { copying = true; const ok = await copyText(words(cell)); copying = false; if (!ok) showToast(t('复制失败'), 'err'); }
  // 选文件夹：适配层自己会选的（服务器上的、限定在工作空间里的）用它的，其余只有桌面客户端连着本机时有系统的选择框。回 null 是没选
  const picks = $derived(row.picker === 'folder' ? adapterOf(ref)?.pick || (hasNativePickDirectory() ? async (_, v) => (await nativePickDirectory(v)) || null : null) : null);
  async function browse() { const p = await picks?.(splitRef(ref)[1], String(value || '')); if (p !== null && p !== undefined) set(p); }
</script>

{#snippet restartBody()}<RestartAsk />{/snippet}
{#snippet one(a, word)}<Act busy={doing(a)} busyText={a.busy || (a.act === 'restart.ask' ? restartWord() : t('处理中…'))} done={failed ? '' : a.done || ''} onclick={() => run(a)}>{verb(a, word)}</Act>{/snippet}
{#snippet extra()}
  {#if row.note}<p class="lk-hint">{row.note}</p>{/if}
  <!-- 触屏没有悬停：滑块和数字拖不回「没设过」，给一个明写的 -->
  {#if resets && cx.touch && row.type === 'number'}<p class="rst"><Act onclick={resets}>{t('恢复默认')}</Act></p>{/if}
{/snippet}

{#if blank === 'failed'}
  <Row {...common} value="—" />
{:else if cell?.lock}
  <!-- 由别处接管：只有值，写明归谁管，给出去哪里改；不摆灰控件 -->
  <Row {...common} value={words(cell)} lock={text(cell.lock.by, cx, at)} trail={cell.lock.go ? away : null} />
  {#snippet away()}<Act onclick={() => nav.follow(cell.lock.go, at)}>{t('前往')}</Act>{/snippet}
{:else if row.type === 'toggle' && (row.go || row.acts?.length)}
  <Row {...common} onclick={row.go ? () => nav.follow(row.go, at) : null}>{#snippet trail()}{#each row.acts || [] as a (a.id)}{@render one(a, a.label)}{/each}<Switch on={!!value !== !!row.invert} state={common.state} disabled={off} label={row.label} onchange={(v) => set(row.invert ? !v : v)} />{/snippet}</Row>
{:else if row.type === 'toggle'}
  <ToggleRow {...common} on={!!value !== !!row.invert} disabled={off} onchange={(v) => set(row.invert ? !v : v)} />
{:else if row.type === 'choice' && row.search}
  <!-- 选项多到要搜的（时区）：鼠标也推入选择页，搜索框在那里。整表保存的写出原来是哪一个 -->
  <Row {...common} who={draft ? t('原为 {v}', { v: words(cell) }) : ''} value={words({ ...cell, value, text: undefined })} chev="go" disabled={off} onclick={() => nav.pick(row, at)} />
{:else if row.type === 'choice'}
  <ChoiceRow {...common} options={cx.touch && !row.as ? listed(options, value, words(cell) || row.empty || '') : row.as === 'segment' || row.as === 'cards' ? options.filter((o) => !o.off || o.value === value) : pickable} {value} as={row.as || ''} text={cell?.text ?? (value === null || value === undefined ? row.empty || '' : undefined)} disabled={off} onchange={set} onpick={cx.touch ? () => nav.pick(row, at) : null} />
{:else if row.type === 'number' && row.slider}
  <NumberRow {...common} slider {value} min={low} max={row.max ?? 100} step={row.step || 1} unit={row.unit || ''} empty={row.empty || ''} disabled={off} live={!!row.live && dragging} onchange={set} {...live} />
{:else if row.type === 'number' && steppable(row)}
  <NumberRow {...common} {value} min={row.min} max={row.max} step={row.step || 1} unit={row.unit || ''} disabled={off} onchange={set} />
{:else if row.type === 'number'}
  <TextRow {...common} value={value ?? ''} mode={Number.isInteger(row.step ?? 1) ? 'numeric' : 'decimal'} width={76} unit={value == null && !draft ? '' : row.unit || ''} placeholder={row.empty || ''} check={(s) => numberCheck(row, s)} disabled={off} {hold}
    {form} was={form && draft ? cell?.value ?? '' : null} bad={form ? draftBad(page, ref, at) : ''} onchange={(s) => { const bad = numberCheck(row, s); set(bad ? s : readNumber(s), bad); }} />
{:else if row.type === 'text'}
  <TextRow {...common} value={value ?? ''} placeholder={row.placeholder || ''} lines={row.lines || 1} max={row.max} secret={row.secret} width={cx.wide ? 220 : 168} disabled={off} {hold} {form} was={form && draft ? cell?.value ?? '' : null} onchange={(s) => set(s)} after={picks || row.clear ? more : null} />
  {#snippet more()}
    {#if picks}<Act disabled={off} onclick={browse}>{t('选择')}</Act>{/if}
    {#if row.clear && value}<Act disabled={off} onclick={() => set('')}>{t('清除')}</Act>{/if}
  {/snippet}
{:else if row.type === 'action' && row.verb}
  <ActionRow {...common} value={trailing} acts={[{ text: verb(row, row.verb), busy: doing(row), busyText: row.busy || t('处理中…'), done: failed ? '' : row.done || '', onclick: () => run(row) }]} />
{:else if row.type === 'action'}
  <Row {...common} value={doing(row) ? row.busy || t('处理中…') : trailing} disabled={doing(row)} onclick={() => run(row)} />
{:else if row.type === 'link'}
  <Row {...common} value={trailing} chev={row.icon === 'plus' ? '' : 'go'} onclick={() => nav.follow(row.go, at)} />
{:else if row.type === 'status'}
  <Row {...common} value={words(cell)} tone={TONE[cell?.tone] || ''} off={cell?.tone === 'off'} trail={row.acts?.length || (row.copy && words(cell)) ? does : null} below={cell?.progress == null ? null : bar} />
  {#snippet does()}{#each row.acts || [] as a (a.id)}{@render one(a, a.label)}{/each}{#if row.copy && words(cell)}<Act busy={copying} done={t('已复制')} onclick={copy}>{t('复制')}</Act>{/if}{/snippet}
  {#snippet bar()}<div class="bar" role="progressbar" aria-label={row.label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(cell.progress * 100)}><Meter p={cell.progress} on /></div>{/snippet}
{:else if row.type === 'list'}
  <ListRows {row} {at} />
{:else if row.type === 'panel'}
  <div data-row={row.id}><PanelHost name={row.panel} {arg} props={row.props} /></div>
{/if}
{@render extra()}

<style>
  .bar { padding: 0 0 12px; margin-top: -4px; }
  .rst { display: flex; justify-content: flex-end; padding: 0 0 10px !important; }
</style>
