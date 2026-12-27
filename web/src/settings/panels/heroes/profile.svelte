<script>
  // 账户页的头：头像（点了更换）、名字、身份与所在的服务器；平台托管的实例多一行回成员门户
  import { me, ui } from '../../../lib/state.svelte.js';
  import { t } from '../../../lib/i18n.js';
  import { currentServer } from '../../../lib/accountServer.js';
  import { fleetPortal } from '../../../lib/fleetPortal.js';
  import { shownName } from '../../../lib/profile.svelte.js';
  import { roleLabelOf } from '../../../lib/settings/common.js';
  import Avatar from '../../../components/account/Avatar.svelte';
  import AvatarCrop from '../../../components/account/AvatarCrop.svelte';
  import { Ic, Row, fadeOverflow } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { avatar } from '../../state/avatar.svelte.js';
  import { act } from '../../write.svelte.js';
  const name = $derived(shownName()), dark = $derived(ui.theme !== 'light'), server = currentServer();
  $effect(() => avatar.host());
</script>

<div class="me" class:phone={!cx.wide}>
  <button type="button" class="lk-pic" aria-label={t('更换头像')} title={t('更换头像')} disabled={ui.offline} onclick={() => avatar.pick()}><Avatar {name} src={me.avatar} size={64} {dark} /><i class="cam"><Ic n="edit" s={13} w={1.8} /></i></button>
  <div class="who"><p class="nm" aria-hidden="true" use:fadeOverflow>{name}</p><p class="rl"><span>{roleLabelOf(me)}</span>{#if server.name}<span>{server.name}</span>{/if}</p></div>
</div>
{#if fleetPortal()}<div class="back"><Row id="account.portal" label={t('返回成员门户')} chev="go" onclick={() => act('account.portal')} /></div>{/if}
{#if avatar.file}<AvatarCrop file={avatar.file} {dark} busy={avatar.busy} error={avatar.why} onDone={avatar.use} onCancel={avatar.cancel} />{/if}

<style>
  .me { display: flex; align-items: center; gap: 18px; padding: calc(28px + var(--lk-top)) var(--lk-pad) 22px; }
  .me.phone { gap: 16px; padding: calc(74px + var(--lk-top)) 20px 22px; }
  .lk-pic { position: relative; flex: none; border-radius: 50%; }
  .cam { position: absolute; right: -3px; bottom: -3px; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; background: var(--lk-raise); color: var(--lk-ink); box-shadow: var(--lk-shadow); }
  .who { min-width: 0; flex: 1; }
  .nm { font: 600 32px/40px var(--lk-serif); overflow: hidden; white-space: nowrap; }
  .rl { display: flex; gap: 16px; margin-top: 2px; font-size: 14px; line-height: 20px; color: var(--lk-ink2); white-space: nowrap; }
  .rl span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .back { padding: 0 var(--lk-pad) 18px; }
</style>
