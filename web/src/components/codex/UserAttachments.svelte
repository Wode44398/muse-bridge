<script>
  import VideoThumb from './VideoThumb.svelte';
  import Icon from './Icon.svelte';
  import { codexArtifactUrl, openPreview, kindOf } from '../../lib/preview.svelte.js';
  import { openQuoted, parseChatRefName } from '../../lib/sessionRef.svelte.js';
  let { attachments, sid, openOwn, compact = false } = $props();

  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
  const atts = $derived((attachments || []).filter((a) => a?.path && a.kind !== 'voice').map((a) => {
    // 引用的对话：侧车里记着 kind:'chat' + 来源；没记的老消息按存盘名认回来（<ts>-chatref-<agent>~<id>--<标题>.md，旧格式算 Codex 自己的）
    const ref = a.kind === 'chat' && a.quoteId ? null : parseChatRefName(a.path, 'codex');
    if (a.kind === 'chat' || ref) {
      return {
        ...a, kind: 'chat',
        quoteId: a.quoteId || ref?.id || '', quoteAgent: a.quoteAgent || ref?.agent || 'codex',
        name: String((a.kind === 'chat' && a.name) || ref?.title || a.name || baseName(a.path)),
      };
    }
    const name = String(a.name || baseName(a.path));
    // 引用的文件夹（侧栏项目拖进输入栏）：不按名字猜类型
    const k = a.kind === 'folder' ? 'folder' : kindOf(name, a.mime);
    return { ...a, name, kind: k === 'other' ? a.kind || 'other' : k };
  }));
  function openAtt(a) {
    const files = atts.filter((x) => x.kind !== 'chat');
    const items = files.map((x) => ({ origin: 'codex', id: sid, path: x.path, name: x.name, kind: x.kind, size: x.size, mime: x.mime }));
    openPreview(items, Math.max(0, files.indexOf(a)));
  }
  // 对话卡：本页的线程照常打开，别家的去那一家的分页打开（认不出会话 id 的老卡就当文件预览那份记录）
  function openChat(a) {
    if (a.quoteId) openQuoted(a, 'codex', openOwn);
    else openPreview([{ origin: 'codex', id: sid, path: a.path, name: a.name, kind: 'text', size: a.size, mime: a.mime }], 0);
  }
</script>

  {#if atts.length}
    <div class="u-atts" class:compact>
      {#each atts as a}
        {#if a.kind === 'image'}
          <button class="u-img sq" onclick={() => openAtt(a)} title={a.name}><img src={codexArtifactUrl(sid, a.path, { thumb: 'grid' })} alt={a.name} loading="lazy" /></button>
        {:else if a.kind === 'video'}
          <button class="u-img sq" onclick={() => openAtt(a)} title={a.name} aria-label={a.name}>
            <VideoThumb {sid} file={a} />
          </button>
        {:else if a.kind === 'chat'}
          <!-- 引用的对话：点了去被引的那段对话（任何一家） -->
          <button class="u-file sq" onclick={() => openChat(a)} title={a.name}><Icon name="msg" size={16} /><span>{a.name}</span></button>
        {:else if a.kind === 'folder'}
          <!-- 引用的文件夹：只是一个路径，没有可预览的内容 -->
          <span class="u-file dir sq" title={a.path}><Icon name="folder" size={16} /><span>{a.name}</span></span>
        {:else}
          <button class="u-file sq" onclick={() => openAtt(a)} title={a.name}><Icon name="file" size={16} /><span>{a.name}</span></button>
        {/if}
      {/each}
    </div>
  {/if}

<style>
  .u-atts { align-self: flex-end; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; max-width: min(80%, 560px); margin-bottom: -4px; }
  .u-img { --r: 12px; overflow: hidden; border: 1px solid var(--line2); background: var(--fill1); }
  .u-img img { display: block; width: 72px; height: 72px; object-fit: cover; }
  .u-file { display: inline-flex; align-items: center; gap: 6px; height: 32px; max-width: 240px; padding: 0 10px; --r: 10px; background: var(--fill2); color: var(--fg2); font-size: 12.5px; transition: background-color var(--d-2); }
  .u-file:hover { background: var(--fill3); }
  .u-file.dir:hover { background: var(--fill2); }
  .u-file span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .u-atts.compact { margin-bottom: 0; max-width: 100%; }
</style>
