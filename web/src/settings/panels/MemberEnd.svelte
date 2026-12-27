<script>
  // 停用、删除一位成员，并在一个确认里选：先选数据保留、随时能恢复的那种。删除的两种做法都明写数据怎么处理
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { Row } from '../ui.js';
  import { member } from '../adapters/members.svelte.js';
  import { act, acting, blocked, broke, write } from '../write.svelte.js';
  let { arg } = $props();
  const u = $derived(member(arg)), at = $derived({ arg });
  let open = $state(false);
  const busy = $derived(acting('members.archive', at) || acting('members.purge', at)), why = $derived(broke('members.archive', at) || broke('members.purge', at));
  function go(what) {
    open = false;
    if (what === 'disable') { write('members.u.enabled', false, at); return; }
    act(`members.${what}`, at, { inline: true });   // 人没了，外壳自己退回名单，这里再退就多退了一层
  }
  const ways = $derived([...(u?.disabled ? [] : [['disable', { t: t('停用'), d: t('数据保留，可随时启用'), yes: t('停用') }]]),
    ['archive', { t: t('删除并归档数据'), d: t('数据移至服务器的 _archive 文件夹，仅管理员可访问'), yes: t('删除并归档'), red: true }],
    ['purge', { t: t('删除并清除数据'), d: t('对话、文件与媒体一并删除，不可恢复'), yes: t('永久删除'), red: true }]]);
  const ask = $derived(!open || !u ? null : { q: u.disabled ? t('删除「{name}」？', { name: u.name }) : t('停用或删除「{name}」？', { name: u.name }), t: t('该成员将立即退出登录，运行中的对话将中止。删除时，其设备、端口转发、已用邀请记录与用量一并清除。'), opts: ways.map(([, o]) => o), fn: (/** @type {number} */ i) => go(ways[i][0]) });
</script>

{#if u}<Row danger label={u.disabled ? t('删除账号') : t('停用或删除账号')} value={busy ? t('正在删除…') : ''} disabled={busy || ui.offline} stale={blocked('members.u.name', at) === 'stale'} state={why ? 'broken' : ''} error={why} onretry={() => (open = true)} onclick={() => (open = !open)} {ask} onask={() => (open = false)} />{/if}
