<script>
  // 工作空间（手机 FilesPanel）传输列表（从顶栏传输环长出来的那块玻璃）里的内容：每一行自己走进度。
  // P 是外壳（FilesPanel.svelte）交出来的状态与动作视图；样式在 panel.css（.xpop / .xrow：这块内容被 MorphMenu 挂在别处）。
  import { t } from '../../../lib/i18n.js';
  import { clearFinishedDownloads, openDownload, retryDownload } from '../../../lib/downloads.svelte.js';
  import { clearFinishedUploads, retryUpload } from '../../../lib/uploads.svelte.js';
  import { folderIcon } from '../../../lib/fileIcons.js';
  import { fileIcon, ln, pctOf, xferDetail, xferState } from './panelLook.js';

  const { P } = $props();
  const sub = (tk) => [xferState(tk), xferDetail(tk)].filter(Boolean).join(' · ');
</script>

<div class="xpop">
  <div class="xhead"><h3>{t('传输')}</h3>{#if P.xfers.some((x) => x.status !== 'up')}<button type="button" onclick={() => { P.tasks = P.tasks.filter((x) => x.status === 'up'); clearFinishedUploads(); clearFinishedDownloads(); }}>{t('清除已完成')}</button>{/if}</div>
  {#if !P.xfers.length}
    <div class="xnone">{t('暂无传输任务')}</div>
  {:else}
    <div class="xlist">
      {#each P.xfers as task (task.id)}
        <div class="xrow" class:done={task.status !== 'up'} class:err={task.status === 'error'}>
          <span class="xi">{@html task.kind === 'dir' ? folderIcon({ size: 28 }) : fileIcon(task.name, { size: 28 })}</span>
          <span class="xt">
            <b>{task.name}</b>
            <small>{sub(task) || ' '}</small>
            <i class="xbar"><i style:transform="scaleX({task.status === 'done' ? 1 : pctOf(task) / 100})"></i></i>
          </span>
          {#if task.status === 'up'}
            <button type="button" class="xc" aria-label={task.up ? t('取消上传') : t('取消下载')} onclick={() => P.cancelTask(task)}>{@html ln('close', 13, 2.2)}</button>
          {:else if task.dl && task.native && task.status === 'done'}
            <!-- 下好的文件在手机「下载」文件夹里：点「打开」交给系统选 app 打开 -->
            <button type="button" class="xgo" onclick={() => { if (!openDownload(task.id)) P.toast(t('无法打开此文件')); }}>{t('打开')}</button>
          {:else if task.status === 'error' && task.retry}
            <button type="button" class="xgo" onclick={() => (typeof task.retry === 'function' ? task.retry() : task.up ? retryUpload(task.id) : retryDownload(task.id))}>{t('重试')}</button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
