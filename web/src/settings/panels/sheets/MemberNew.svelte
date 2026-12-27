<script>
  // 新建账号。没开多用户时只能建服务账号：普通账号建了也登录不了
  import { sa } from '../../../lib/serverAdmin.svelte.js';
  import { me } from '../../../lib/state.svelte.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { t } from '../../../lib/i18n.js';
  import { Act, Agents, Btn, Check, Field, Foot, Seg, ToggleRow } from '../../ui.js';
  import { boxed, createMember } from '../../adapters/members.svelte.js';
  import { cx } from '../../context.svelte.js';
  import { givenPages, grantable } from '../../state/membersView.js';
  import { reasonOf } from '../../state/reason.js';
  let { onclose } = $props();
  const multi = $derived(!!me.features?.multiUser), TIERS = [{ value: 'user', label: t('普通') }, { value: 'pro', label: t('完全信任') }];
  let name = $state(''), password = $state(''), show = $state(false), tier = $state('user'), sure = $state(false), service = $state(false), busy = $state(false), why = $state(''), bad = $state('');
  // 默认名单由服务器定，界面照它先勾上；没动过就不发，服务器按自己的默认来
  let picked = $state(null);
  const agents = $derived(picked || givenPages(sa.agentStatus, service || !multi));
  const can = $derived(sa.agentStatus.filter((a) => grantable(a, { tier })).map((a) => a.id));
  const clear = () => { why = ''; bad = ''; };
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!name.trim()) { bad = 'name'; why = t('用户名不能为空'); return; }
    if (password.length < 8) { bad = 'password'; why = t('密码至少 8 位'); return; }
    if (tier === 'pro' && !sure) { why = t('请先确认授予完全信任'); return; }
    busy = true;
    try { await createMember({ name, password, tier, service, agents: picked && can.length ? picked.filter((a) => can.includes(a)) : null }); onclose?.(); showToast(t('已创建账号 {name}', { name: name.trim() })); }
    catch (err) { why = reasonOf(err); }
    finally { busy = false; }
  }
</script>

{#snippet eye()}<Act onclick={() => (show = !show)}>{show ? t('隐藏') : t('显示')}</Act>{/snippet}
<form onsubmit={save}>
  <Field label={t('用户名')} bind:value={name} placeholder={t('字母、数字、下划线或连字符')} bad={bad === 'name' ? why : ''} oninput={clear} focus={!cx.touch} />
  <Field label={t('密码')} type={show ? 'text' : 'password'} auto="new-password" bind:value={password} placeholder={t('至少 8 位')} bad={bad === 'password' ? why : ''} oninput={clear} trail={eye} />
  <div class="lk-fr far"><span>{t('权限')}</span><Seg options={TIERS} value={tier} label={t('权限')} onchange={(v) => { tier = v; sure = false; clear(); }} /></div>
  {#if tier === 'pro'}
    <label class="sure"><Check on={sure} label={t('确认授予完全信任')} onchange={(v) => { sure = v; clear(); }} /><span>{boxed() ? t('可使用命令行；相关进程在其独立沙箱中运行，无法访问其他成员的数据和服务器凭据') : t('可使用命令行，能读取服务器上所有成员的数据与全部凭据，权限等同管理员')}</span></label>
  {/if}
  {#if multi}<ToggleRow label={t('服务账号')} sub={t('供程序使用，不受默认额度限制')} on={service} onchange={(v) => (service = v)} />{/if}
  {#if can.length}
    <div class="pages"><p>{t('可用分页')}</p><Agents ids={sa.agentStatus.map((a) => a.id)} value={agents.filter((a) => can.includes(a))} off={sa.agentStatus.filter((a) => !can.includes(a.id)).map((a) => a.id)} least={0} label={t('可用分页')} onchange={(v) => (picked = v)} /></div>
  {/if}
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在创建…')}>{t('创建账号')}</Btn></Foot>
</form>

<style>
  .far { justify-content: space-between; }
  .sure { display: flex; align-items: flex-start; gap: 4px; border-top: 1px solid var(--lk-line); padding: 10px 0; font-size: 13px; line-height: 19px; color: var(--lk-ink2); }
  .sure :global(.lk-chk) { margin: -12px 0 -12px -4px; }
  .pages { border-top: 1px solid var(--lk-line); padding-top: 14px; }
  .pages p { color: var(--lk-ink2); padding-bottom: 14px; }
  .pages :global(.lk-agt) { border-top: 0; padding-top: 0; }
</style>
