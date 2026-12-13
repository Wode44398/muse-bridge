// 外框入口。?kit=frame 时不画外框，整页换成舞台本身（检测脚本和「纯净看」用）。
import { mount } from 'svelte';
import Shell from './Shell.svelte';

export function bootShell(config) {
  const q = new URLSearchParams(location.search);
  if (q.get('kit') === 'frame') { openBare(); return; }
  mount(Shell, { target: document.getElementById('app'), props: { config } });
}

function openBare() {
  if (window.__kitFrameUrl) { location.replace(window.__kitFrameUrl + location.search); return; }
  // 解析途中 document.open 不生效（脚本嵌套层级 > 0 时规范要求忽略），等解析完再整页换掉；同一个 window，地址栏参数还在
  const go = () => { document.open(); document.write(String(window.__kitFrameHtml || '')); document.close(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true });
  else go();
}
