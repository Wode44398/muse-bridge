<script>
  // 设置页（iOS 外壳）的弹层：警告框与表单页（服务器地址、退出登录、改密码、Claude 账号、关最后一个 agent、绕过权限、分支前缀、
  // dimensio 的输入框与选文件夹、额度数字、反馈）。外壳在原来的位置（舞台与长按菜单之后）挂它，次序与原来一致。
  import { useSettings } from './ctx.js';
  import Alert from '../../ios27/Alert.svelte';
  import ProjectPicker from '../../ProjectPicker.svelte';
  import Segmented from '../../ios27/Segmented.svelte';
  import Sheet from '../../ios27/Sheet.svelte';
  import Sym from '../../ios27/Sym.svelte';
  import TextField from '../../ios27/TextField.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import { PLAN_CHOICES, accLabel } from '../../../lib/agentSettings.svelte.js';
  import { ds, setWorkspace } from '../../../lib/dimensioSettings.svelte.js';
  import { t, tc } from '../../../lib/i18n.js';
  import { me } from '../../../lib/state.svelte.js';
  const { about, acc, ag, cl, dm, fb, pol, pool, srv, ov, prof } = useSettings();
</script>

{#if about.addrOpen}
  <Alert title={t('更换服务器地址')} error={about.addr.addrErr}
    onclose={() => { if (!about.addr.addrBusy) about.addrOpen = false; }}
    actions={[{ label: about.addr.addrBusy ? t('正在连接…') : t('连接'), role: 'default', disabled: about.addr.addrBusy, onclick: about.addr.connectAddr }, { label: t('取消'), role: 'cancel', onclick: () => (about.addrOpen = false) }]}>
    <TextField bind:value={about.addr.addrInput} placeholder="https://xxxx.trycloudflare.com" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" autofocus />
  </Alert>
{/if}

{#if acc.acctAsk}
  <Alert title={t('退出登录？')}
    message={t('仅退出此设备，其他设备的登录不受影响。')}
    onclose={() => { if (!acc.acctBusy) acc.acctAsk = null; }}
    actions={[{ label: acc.acctBusy ? t('请稍候…') : t('退出登录'), role: 'destructive', disabled: acc.acctBusy, onclick: acc.acctConfirm },
      { label: t('取消'), role: 'cancel', onclick: () => { if (!acc.acctBusy) acc.acctAsk = null; } }]} />
{/if}

{#if prof.nameForm}
  <Sheet title={t('名称')} closeLabel={t('取消')} confirmLabel={t('保存')} confirmDisabled={prof.nameForm.busy} onclose={() => { if (!prof.nameForm.busy) prof.cancelName(); }} onconfirm={prof.saveName}>
    <div class="pw-form">
      <TextField bind:value={prof.nameForm.value} placeholder={me.user || 'Admin'} maxlength="32" autocomplete="nickname" autofocus />
      {#if prof.nameForm.err}<p class="fb-err">{prof.nameForm.err}</p>{/if}
    </div>
  </Sheet>
{/if}

{#if acc.pw}
  <Sheet title={t('修改密码')} closeLabel={t('取消')} confirmLabel={t('保存')} confirmDisabled={acc.pw.busy} onclose={() => { if (!acc.pw.busy) acc.pw = null; }} onconfirm={acc.savePw}>
    <div class="pw-form">
      <TextField bind:value={acc.pw.old} type="password" placeholder={t('原密码')} autocomplete="current-password" autofocus />
      <TextField bind:value={acc.pw.next} type="password" placeholder={t('新密码（至少 8 位）')} autocomplete="new-password" />
      <TextField bind:value={acc.pw.again} type="password" placeholder={t('确认新密码')} autocomplete="new-password" />
      {#if acc.pw.err}<p class="fb-err">{acc.pw.err}</p>{/if}
      <p class="fb-intro">{t('修改后，其他设备需重新登录。')}</p>
    </div>
  </Sheet>
{/if}

{#if pool.acctForm}
  <Sheet title={pool.acctForm.isNew ? t('添加 Claude 账号') : t('编辑账号')} closeLabel={t('取消')} confirmLabel={pool.acctForm.isNew ? t('添加') : t('保存')}
    confirmDisabled={pool.acctForm.busy} onclose={() => { if (!pool.acctForm.busy) pool.acctForm = null; }} onconfirm={pool.saveAcctForm}>
    <div class="pw-form">
      <TextField bind:value={pool.acctForm.label} placeholder={t('例如：主账号')} autocapitalize="off" autocorrect="off" spellcheck="false" />
      <TextField bind:value={pool.acctForm.token} type="password" autocomplete="off" autocapitalize="off" spellcheck="false"
        placeholder={pool.acctForm.isNew ? 'sk-ant-oat…' : (pool.acctForm.hasToken ? t('留空则保持不变（当前 …{tail}）', { tail: pool.acctForm.tokenTail || '' }) : t('留空则使用本机登录凭证'))} />
      <Segmented options={PLAN_CHOICES()} value={pool.acctForm.plan} onchange={(v) => { pool.acctForm.plan = v; }} size="small" label={t('套餐')} />
      {#if pool.acctForm.err}<p class="fb-err">{pool.acctForm.err}</p>{/if}
      <p class="fb-intro">{t('在目标账号已登录的状态下运行 claude setup-token，然后粘贴返回的长期 token。')}</p>
    </div>
  </Sheet>
{/if}

{#if pool.acctDel}
  <Alert title={t('删除账号「{name}」？', { name: accLabel(pool.acctDel.label) })} message={t('仅从切换列表中移除；如删除的是当前账号，将自动切换到其他账号。')}
    onclose={() => (pool.acctDel = null)}
    actions={[{ label: t('删除'), role: 'destructive', onclick: pool.confirmAcctDel }, { label: t('取消'), role: 'cancel', onclick: () => (pool.acctDel = null) }]} />
{/if}

{#if ag.agLast}
  <Alert title={t('停用 {name}？', { name: ag.agLast.label })} message={t('这是最后一个已启用的 agent。关闭后，所有客户端都将没有可用的分页。')}
    onclose={() => (ag.agLast = false)}
    actions={[{ label: tc('开关', '关闭'), role: 'destructive', onclick: ag.confirmAgLast }, { label: t('取消'), role: 'cancel', onclick: () => (ag.agLast = false) }]} />
{/if}

{#if cl.bypassAsk}
  <!-- 官方「Allow bypass permissions mode」的确认语义；页面上不写解释，全在这里 -->
  <Alert title={t('允许绕过权限模式？')} message={t('跳过所有权限检查，使 Claude 不间断地工作，适用于修复 lint 错误、生成样板代码等任务。允许 Claude 执行任意命令存在风险，可能导致数据丢失、系统损坏或数据泄露（例如提示注入攻击）。')}
    onclose={() => (cl.bypassAsk = false)}
    actions={[{ label: t('允许'), role: 'destructive', onclick: cl.confirmBypass }, { label: t('取消'), role: 'cancel', onclick: () => (cl.bypassAsk = false) }]} />
{/if}

{#if cl.prefixEdit}
  <Alert title={t('分支前缀')} message={t('新会话的 worktree 分支命名为 {prefix}/<名称>。留空表示使用 claude。', { prefix: cl.prefixEdit.value.trim() || 'claude' })} error={cl.prefixEdit.err}
    onclose={() => { if (!cl.prefixEdit.busy) cl.prefixEdit = null; }}
    actions={[{ label: cl.prefixEdit.busy ? t('保存中…') : t('保存'), role: 'default', disabled: cl.prefixEdit.busy, onclick: cl.savePrefix }, { label: t('取消'), role: 'cancel', onclick: () => (cl.prefixEdit = null) }]}>
    <TextField bind:value={cl.prefixEdit.value} placeholder="claude" autocapitalize="off" autocorrect="off" spellcheck="false" autofocus />
  </Alert>
{/if}

{#if dm.dmEdit}
  <Alert title={dm.dmEdit.title} message={dm.dmEdit.message} error={dm.dmEdit.err || ''}
    onclose={() => { if (!dm.dmEdit.busy) dm.dmEdit = null; }}
    actions={[
      { label: dm.dmEdit.busy ? t('保存中…') : t('保存'), role: 'default', disabled: dm.dmEdit.busy, onclick: dm.saveDmEdit },
      ...(dm.dmEdit.kind === 'ws' ? [{ label: t('选择文件夹…'), role: 'default', disabled: dm.dmEdit.busy, onclick: dm.pickDmFolder }] : []),
      ...(dm.dmEdit.kind === 'num' || dm.dmEdit.kind === 'text' ? [{ label: t('恢复默认'), role: 'default', disabled: dm.dmEdit.busy, onclick: dm.resetDmPref }] : []),
      { label: t('取消'), role: 'cancel', onclick: () => (dm.dmEdit = null) },
    ]}>
    {#if dm.dmEdit.multiline}
      <TextField multiline rows={5} bind:value={dm.dmEdit.value} placeholder={dm.dmEdit.placeholder || ''} autofocus />
    {:else}
      <TextField bind:value={dm.dmEdit.value} type={dm.dmEdit.password ? 'password' : 'text'} placeholder={dm.dmEdit.placeholder || ''}
        inputmode={dm.dmEdit.kind === 'num' ? 'decimal' : undefined} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" autofocus />
    {/if}
  </Alert>
{/if}

{#if dm.dmPicking}
  <ProjectPicker title={t('选择工作空间')} preferPath={ds.config?.workspace || ''}
    onPick={async (p) => { dm.dmPicking = false; if (p) await setWorkspace(p); }} onClose={() => { dm.dmPicking = false; }} />
{/if}

{#if pol.numEdit}
  <Alert title={pol.numEdit.label} message={pol.numEdit.tz ? '' : t('留空或填写 0 表示不限。')} error={pol.numEdit.err || ''}
    onclose={() => { if (!pol.numEdit.busy) pol.numEdit = null; }}
    actions={[{ label: pol.numEdit.busy ? t('保存中…') : t('保存'), role: 'default', disabled: pol.numEdit.busy, onclick: pol.saveNum }, { label: t('取消'), role: 'cancel', onclick: () => (pol.numEdit = null) }]}>
    <TextField bind:value={pol.numEdit.value} placeholder={pol.numEdit.tz ? 'Asia/Shanghai' : t('不限')} inputmode={pol.numEdit.tz ? undefined : 'decimal'} autocapitalize="off" autocorrect="off" spellcheck="false" autofocus />
  </Alert>
{/if}

{#if fb.fbOpen}
  <Sheet title={fb.fbDone ? t('感谢你的反馈') : t('提交反馈')} closeLabel={t('关闭')} confirmLabel={fb.fbDone ? t('完成') : t('提交')}
    confirmDisabled={fb.fbBusy} onclose={() => (fb.fbOpen = false)} onconfirm={fb.submitFeedback}>
    {#if fb.fbDone}
      <div class="fb-done">
        <Sym name="checkmark.circle.fill" weight={400} size={56} class="fb-done-ic" />
        <p>{fb.fbSentUp === 'queued' ? t('已提交，并将转发给 {to}。', { to: fb.fbDest.to }) : fb.fbSentUp === 'off' ? t('已提交，服务器管理员可查看。') : t('反馈已提交给开发者。')}</p>
      </div>
    {:else}
      {#if !fb.fbUp || fb.fbUp.mode === 'inbox'}<p class="fb-intro">{t('反馈将直接提交给开发者，可附加图片或视频。')}</p>{/if}
      <TextField multiline bind:value={fb.fbText} placeholder={t('描述问题或建议…')} />
      <div class="fb-atts">
        {#each fb.fbAtts as a (a)}
          <div class="fb-att">
            {#if a.kind === 'image' && a.url}<img src={a.url} alt="" />{:else}<span class="fb-att-ico">{a.kind === 'video' ? '🎬' : '📎'}</span>{/if}
            {#if a.pending}<span class="fb-att-up">{Math.round((a.progress || 0) * 100)}%</span>{/if}
            <button type="button" class="fb-att-x" onclick={() => fb.removeFbAtt(a)} aria-label={t('移除')}><Sym name="xmark.circle.fill" weight={400} size={20} /></button>
          </div>
        {/each}
        <button type="button" class="fb-add" onclick={() => fb.fbFileInput && fb.fbFileInput.click()} aria-label={t('添加图片或视频')}>
          <Sym name="photo.badge.plus" weight={400} size={24} />
        </button>
      </div>
      {#if fb.fbUp?.mode === 'push'}
        <div class="fb-up-row">
          <span class="fb-up-tx">{t('同时发送给 {to}', { to: fb.fbDest.to })}<small>{fb.fbDest.public ? t('开启后，将同时向 {to} 发送反馈文字、所在界面、版本与系统信息，不含账号名与服务器地址。此内容将公开发布，所有人可见，请勿填写隐私信息、账号或密钥。图片不公开发布，仅记录数量；视频不发送。', { to: fb.fbDest.to }) : t('开启后，将同时向 {to} 发送反馈文字、所在界面、版本与系统信息，不含账号名与服务器地址。图片最多 3 张，按原样发送，截图中的内容开发者均可见；视频不发送。', { to: fb.fbDest.to })}</small></span>
          <Toggle checked={fb.fbConsent} onchange={() => (fb.fbConsent = !fb.fbConsent)} label={t('同时发送给 {to}', { to: fb.fbDest.to })} />
        </div>
      {/if}
      {#if fb.fbUpNote}<p class="fb-up">{fb.fbUpNote}</p>{/if}
      {#if fb.fbInboxLine}<p class="fb-up" class:bad={!!fb.fbUp.lastPullError || fb.fbUp.reason === 'no-relay'}>{fb.fbInboxLine}</p>{/if}
      {#if fb.fbUp?.admin && fb.fbUp.mode !== 'inbox' && !fb.fbUp.reason}
        <div class="fb-up-row">
          <span class="fb-up-tx">{t('同时向 {to} 发送用户反馈', { to: fb.fbDest.to })}{#if fb.fbUpAdminSub}<small>{fb.fbUpAdminSub}</small>{/if}{#if fb.fbUp.pending}<small>{t('{n} 条反馈尚未发送，恢复连接后将自动补发。', { n: fb.fbUp.pending })}</small>{/if}</span>
          <Toggle checked={fb.fbUp.mode === 'push'} disabled={fb.fbUpBusy} onchange={fb.toggleFbUp} label={t('同时向 {to} 发送用户反馈', { to: fb.fbDest.to })} />
        </div>
      {/if}
      {#if fb.fbErr}<p class="fb-err">{fb.fbErr}</p>{/if}
      {#if fb.fbBusy}<p class="fb-busy">{t('提交中…')}</p>{/if}
      <input bind:this={fb.fbFileInput} type="file" accept="image/*,video/*" multiple onchange={fb.onFbFiles} hidden />
    {/if}
  </Sheet>
{/if}

{#if srv.folderEdit}
  <Alert title={t('默认文件夹')} message={t('输入服务器上文件夹的完整路径。更改后需重启服务端才能生效。')} error={srv.folderEdit.err || ''}
    onclose={() => { if (!srv.folderEdit.busy) srv.folderEdit = null; }}
    actions={[
      { label: srv.folderEdit.busy ? t('保存中…') : t('保存'), role: 'default', disabled: srv.folderEdit.busy, onclick: () => srv.saveFolder() },
      { label: t('选择文件夹…'), role: 'default', disabled: srv.folderEdit.busy, onclick: srv.pickFolder },
      { label: t('取消'), role: 'cancel', onclick: () => (srv.folderEdit = null) },
    ]}>
    <TextField bind:value={srv.folderEdit.value} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" autofocus />
  </Alert>
{/if}

{#if srv.folderPicking}
  <ProjectPicker title={t('选择默认文件夹')} preferPath={srv.vault?.saved || ''}
    onPick={(p) => srv.picked(p)} onClose={() => { srv.folderPicking = false; }} />
{/if}

{#if srv.restart === 'ask'}
  <Alert title={t('重启服务端？')} message={t('将在没有运行中的对话时重启。在线用户将短暂断开连接，服务端恢复后自动重新连接。')}
    onclose={() => (srv.restart = '')}
    actions={[{ label: t('重启'), role: 'default', onclick: srv.doRestart }, { label: t('取消'), role: 'cancel', onclick: () => (srv.restart = '') }]} />
{/if}

{#if ov.restartAsk}
  <Alert title={t('重启服务端？')} message={t('扩展已安装，重启后可用。将在没有运行中的对话时重启，服务端恢复后自动重新连接。')}
    onclose={() => (ov.restartAsk = false)}
    actions={[{ label: t('重启'), role: 'default', onclick: ov.restartServer }, { label: t('取消'), role: 'cancel', onclick: () => (ov.restartAsk = false) }]} />
{/if}

<style>
  @import './kit.css';
</style>
