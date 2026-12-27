<script>
  // 一条线路点开后的详情：近 24 小时通断、实测、证书、反向代理检查，以及能做的改动。
  import { t, tc, tr } from '../../lib/i18n.js';
  import { fmtAgo, saToast, saConfirm } from '../../lib/serverAdmin.svelte.js';
  import { copyText } from '../../lib/clipboard.js';
  import { markOf } from '../../lib/adminUserChange.js';
  import { pl, checkLine, enableLine, loadLines, removeLine, shareLine } from '../../lib/publicLines.svelte.js';
  import { checkClean, checkSteps, newerCheck } from '../../lib/publicLinesView.js';
  import { reason, reportChange } from './lineReport.js';
  import SaLineCheck from './SaLineCheck.svelte';
  import SaLineHistory from './SaLineHistory.svelte';

  let { line, name, onrename } = $props();
  const managed = $derived(pl.data.managed);
  const readonly = $derived(!!managed.lines && !line.primary);
  const mark = $derived(markOf(pl.marks, line.origin));
  // 有一项正在保存：先等它有结果；这条线路上有没核实的：先核实再改
  const locked = $derived(!!mark || Object.keys(pl.marks).some((o) => markOf(pl.marks, o) === 'saving'));
  const stage = $derived(pl.stage[line.origin] || '');
  const check = $derived(newerCheck(line.check, pl.checks[line.origin]));
  const certDays = $derived(line.cert?.daysLeft);

  // 检查没通过：原因写在详情里，不再弹提示。正经由这条线路连着：服务器要求确认，确认了带上 confirm 再发一次
  async function run(fn, okMsg, ask) {
    const done = async (res) => {
      const body = res?.outcome === 'rejected' ? res.error?.body : null;
      if (body?.code === 'self-cut' && ask) { if (await ask(tr(body.error))) run((late) => fn(late, true), okMsg); }
      else if (body?.code && body.check) saToast(t('检查未通过，线路未启用'), true);
      else reportChange(res, okMsg);
    };
    done(await fn(done));
  }
  const CUT = $derived(t('当前正通过此线路连接。停用或删除后，设备将改用其他线路；入口不会随之关闭，反向代理关闭后，通过此地址打开的页面将断开。'));
  const recheck = async () => { try { await checkLine(line.origin); } catch (e) { saToast(t('检查失败：{reason}', { reason: reason(e) }), true); } };
  const enable = () => run((late) => enableLine(line.origin, true, late), t('已启用'));
  async function disable() {
    const ask = (text) => saConfirm(t('停用线路「{name}」？', { name }), text, { yes: t('停用'), danger: true });
    const sure = line.current;
    if (sure && !(await ask(CUT))) return;
    run((late, confirm = sure) => enableLine(line.origin, false, late, confirm),
      line.share ? t('已停用，分享链接改用主地址。入口未关闭，反向代理需自行关闭。') : t('已停用。入口未关闭，反向代理需自行关闭。'), ask);
  }
  const share = () => run((late) => shareLine(line.origin, late), t('已更改分享链接地址'));
  async function remove() {
    const ask = (text) => saConfirm(t('删除线路「{name}」？', { name }), text, { yes: t('删除'), danger: true });
    const sure = line.current;
    if (!(await ask(sure ? CUT : line.share
      ? t('删除后，设备将不再使用此线路，新的分享链接改用主地址。反向代理需自行关闭，已发出的分享链接仍指向原地址。')
      : t('删除后，设备将不再使用此线路。反向代理需自行关闭，已发出的分享链接仍指向原地址。')))) return;
    run((late, confirm = sure) => removeLine(line.origin, late, confirm), t('已删除'), ask);
  }
  const copy = () => copyText(line.origin).then((ok) => saToast(ok ? t('已复制地址') : t('复制失败'), !ok));
  const probeText = $derived(!line.probe ? t('尚未检查')
    : line.probe.ok ? t('可访问 · {ms} ms · {ago}', { ms: line.probe.ms, ago: fmtAgo(line.probe.at) })
    : line.state === 'down' ? t('无法访问：{error} · {ago}', { error: tr(line.probe.error) || '?', ago: fmtAgo(line.probe.at) })
    : t('服务器无法访问：{error} · {ago}', { error: tr(line.probe.error) || '?', ago: fmtAgo(line.probe.at) }));
</script>

<div class="det">
  <div class="kv">
    <span class="addr">{t('公网地址')}<small class="sa-mono">{line.origin}</small></span>
    <button type="button" class="sa-btn sm ghost" onclick={copy}>{t('复制')}</button>
  </div>
  {#if line.enabled}
    <SaLineHistory history={line.history} monitor={pl.data.monitor} />
    <div class="kv"><span class="k">{t('服务器实测')}</span><span class="v">{probeText}</span></div>
    {#if line.state === 'down' && line.probe?.detail}<div class="note"><span>{tr(line.probe.detail)}</span></div>{/if}
  {/if}
  {#if line.origin.startsWith('https:')}
    <div class="kv"><span class="k">{t('证书')}</span>
      <span class="v" class:warn={certDays < 14 && certDays >= 0} class:bad={certDays < 0}>{certDays == null ? t('尚未检查') : certDays < 0 ? t('已过期') : t('剩余 {n} 天', { n: certDays })}</span></div>
  {/if}
  <div class="kv" role="status">
    <span class="k">{t('线路检查')}</span>
    {#if stage}<span class="v">{stage === 'client' ? t('正在由当前设备检查…') : t('正在检查…')}</span>
    {:else if !check}<span class="v">{t('尚未检查')}</span>
    {:else if checkClean(check)}<span class="v">{t('通过 · {ago}', { ago: fmtAgo(check.at) })}</span>
    {:else if check.ok}<span class="v warn">{t('{n} 项需注意 · {ago}', { n: check.warnings.length, ago: fmtAgo(check.at) })}</span>
    {:else}<span class="v bad">{t('未通过 · {ago}', { ago: fmtAgo(check.at) })}</span>{/if}
    <button type="button" class="sa-btn sm ghost" disabled={!!stage || locked} onclick={recheck}>{check ? t('重新检查') : tc('线路', '检查')}</button>
  </div>
  {#if check && !stage && !checkClean(check) && (checkSteps(check, line.origin).length || check.text)}<div class="steps"><SaLineCheck {check} origin={line.origin} /></div>{/if}

  {#if mark === 'waiting' || mark === 'unverified'}
    <div class="note warn" role="status">
      <span>{mark === 'waiting' ? t('服务器尚未响应，仍在确认') : t('部分更改尚未核实，当前显示上次确认的设置。')}</span>
      <button type="button" class="sa-btn sm" disabled={pl.loading} onclick={() => loadLines()}>{pl.loading ? t('正在读取…') : t('重新核实')}</button>
    </div>
  {/if}

  <div class="acts">
    {#if !line.share && line.enabled && !managed.share}<button type="button" class="sa-btn sm" disabled={locked} onclick={share}>{t('用于分享链接')}</button>{/if}
    {#if !readonly}<button type="button" class="sa-btn sm" disabled={locked} onclick={onrename}>{t('重命名')}</button>{/if}
    {#if !readonly && !line.primary}
      <button type="button" class="sa-btn sm" disabled={locked} onclick={line.enabled ? disable : enable}>{line.enabled ? t('停用') : t('启用')}</button>
      <button type="button" class="sa-btn sm dgr" disabled={locked} onclick={remove}>{t('删除')}</button>
    {/if}
  </div>
</div>

<style>
  .det { margin: 0 0 14px; padding: 4px 14px 14px; border-radius: 14px; background: var(--sa-soft); box-shadow: inset 0 0 0 .5px var(--sa-hair); }
  .det :global(.h) { padding: 8px 0 4px; }
  .kv { display: flex; align-items: center; gap: 12px; min-height: 40px; font-size: 14px; line-height: 20px; }
  .k { flex: none; }
  .v { flex: 1; min-width: 0; text-align: right; color: var(--sa-tx2); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .addr { flex: 1; min-width: 0; padding: 6px 0; }
  .addr small { display: block; font-size: 12.5px; line-height: 18px; color: var(--sa-tx2); overflow-wrap: anywhere; }
  .kv .sa-btn { flex: none; margin: 0 -8px 0 -6px; }
  .warn { color: var(--sa-warn); }
  .bad { color: var(--sa-red); }
  .steps { padding: 0 0 6px; }
  .note { display: flex; align-items: center; gap: 10px; padding: 6px 0; font-size: 12.5px; line-height: 1.55; color: var(--sa-tx2); }
  .note.warn { color: var(--sa-warn); }
  .note span { flex: 1; min-width: 0; }
  .note .sa-btn { flex: none; }
  .acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding-top: 8px; }
</style>
