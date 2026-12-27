<script>
  // 没有哪一行认领的确认（节标题旁的小动作、浮起的动作、别处叫的重新启动），由外壳用弹层画
  import { t } from '../../lib/i18n.js';
  import { AskBody, Pop } from '../ui.js';
  import { closeAsk, looseAsk, openAsks } from '../ask.svelte.js';
  import { closeDialog, dialog } from '../restart.svelte.js';
  import RestartAsk from './RestartAsk.svelte';
  $effect(openAsks);
</script>

<Pop what={looseAsk()} role="alertdialog" width={360} label={looseAsk()?.q ?? ''} onclose={closeAsk}>{#snippet children(ask)}<div class="lk-sheet">{#key ask}<AskBody {ask} onclose={closeAsk} />{/key}</div>{/snippet}</Pop>
<Pop what={dialog.open && !dialog.at ? dialog : null} role="alertdialog" width={400} label={t('重新启动服务器？')} onclose={closeDialog}>{#snippet children()}<div class="lk-sheet"><RestartAsk /></div>{/snippet}</Pop>
