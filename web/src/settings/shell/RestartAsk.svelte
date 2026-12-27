<script>
  // 重新启动的确认，全站只有这一份内容：几轮对话在进行、断开多久、地址会不会变。哪里叫的就在哪里展开（手机从底部升起），不跳页。
  // 发出去以后可以收起，继续在后台等：服务器两分钟没回来时，人不能被挡在这里什么都做不了
  import { lang, t } from '../../lib/i18n.js';
  import { Btn, Foot, Options } from '../ui.js';
  import { closeDialog, dialog as d, doRestart, refreshDialog } from '../restart.svelte.js';
  let how = $state('idle');
  // 有对话在进行时才有两种做法；由服务器自己重启的才等得了
  const both = $derived(d.way === 'service' && d.live > 0 && !d.waiting);
  const away = $derived(d.going === 'now'), ready = $derived(d.load === 'ready' && !!d.way && !away);
  const text = $derived(away ? t('正在重新启动。可以关闭此窗口，恢复后将显示提示。') : d.load === 'loading' ? t('正在核对运行中的对话…') : d.load === 'failed' ? t('读取失败') : !d.way ? t('此处无法重新启动服务器，请在服务器本机上操作。')
    : [d.more ? t('运行中的对话已增加，请重新确认。') : '',
      d.waiting ? t('已安排在对话结束后重新启动。') : '',
      both ? '' : d.live ? t('{n} 轮对话正在运行。立即重新启动会中断这些对话，记录将保留，之后可继续。', { n: d.live }) : t('当前没有运行中的对话。'),
      t('所有用户将断开数秒，页面会自动重新连接。'),
      d.tempUrl ? t('当前使用临时地址，服务器重启后将更换新地址，需同步更新手机 App 与已分享的链接。') : ''].filter(Boolean).join(lang() === 'zh' ? '' : ' '));
  const go = () => doRestart(both && how === 'idle' ? 'idle' : 'now');
</script>

<div class="rs" class:err={d.load === 'failed'}>
  <h3 class="lk-akt">{t('重新启动服务器？')}</h3>
  <p class="lk-akp">{text}</p>
  {#if ready && both}<Options value={how} disabled={!!d.going} label={t('重新启动服务器？')} onchange={(v) => (how = v)} options={[
    { value: 'idle', label: t('对话结束后'), desc: t('等待进行中的 {n} 轮对话', { n: d.live }) }, { value: 'now', label: t('立即'), desc: t('中断 {n} 轮对话，记录保留，之后可继续', { n: d.live }) }]} />{/if}
  <Foot why={d.error}>
    <Btn kind="quiet" onclick={closeDialog}>{away || (d.load === 'ready' && !d.way) ? t('关闭') : t('取消')}</Btn>
    {#if d.load === 'failed' && !away}<Btn kind="main" onclick={refreshDialog}>{t('重试')}</Btn>{/if}
    {#if ready && d.waiting}<Btn busy={d.going === 'cancel'} disabled={!!d.going} onclick={() => doRestart('cancel')}>{t('取消等待')}</Btn>{/if}
    {#if away}<Btn kind="main" busy>{t('正在重启…')}</Btn>
    {:else if ready}<Btn kind="main" busy={!!d.going && d.going !== 'cancel'} busyText={t('正在核对…')} disabled={d.going === 'cancel'} onclick={go}>{d.waiting ? t('立即重新启动') : t('重新启动')}</Btn>{/if}
  </Foot>
</div>
