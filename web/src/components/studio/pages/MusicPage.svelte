<script>
  // 音乐：一句话描述风格与情绪；负面提示等只在模型的 ParamSpec 里有才出现。画布是一行一件的音频墙（wall/AudioWall）。
  // 素材里有「改这首」（Lyria 4 接着改）时，输入框写的是怎么改、发送钮写「改这首」。
  import { t } from '../../../lib/i18n.js';
  import CreateFrame from '../CreateFrame.svelte';
  import AudioWall from '../wall/AudioWall.svelte';
  import { editingNow } from '../../../modules/studio/media.svelte.js';

  let { active = false, sideOpen = false, wide = false } = $props();
  const editing = $derived(editingNow('music'));
</script>

{#snippet canvas()}
  <AudioWall page="music" {active} />
{/snippet}

<CreateFrame page="music" {active} {wide} title={t('音乐')} placeholder={editing ? t('描述要怎么改') : t('描述音乐')} sendLabel={editing ? t('改这首') : t('生成音乐')} {canvas} />
