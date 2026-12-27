<script>
  // 更新日志：列表是几套外壳共用的那一份，这里只给皮肤和安卓 App 装着的是哪一版（标「当前」「未安装」）
  import ChangelogList from '../../components/settings/ChangelogList.svelte';
  import { nativeInfo } from '../../lib/appUpdate.js';
  import { inAndroidApp } from '../../lib/pluginPanels.svelte.js';
</script>

<ChangelogList skin="look" installed={inAndroidApp() ? nativeInfo()?.code || 0 : 0} />
