// 开发构建里地址带 &dmock 时，把假的桌面客户端桥（./mockBridge.js）装到 window 上；生产构建里这个文件是空的。
// app-main.js 里必须排在第一个 import：nativeDesktop.js、appUpdate.js、devices.svelte.js 都在加载时就取走
// window.BridgeDesktop，装晚了它们全当成网页，软件更新、本机服务器、服务器在不在本机就都看不到了。
//   ?dmock            服务器装在这台电脑上的新客户端
//   ?dmock=old        旧客户端；?dmock=-desktop.updates 只去掉一项；其余取值见 createMockBridge
// 控制台：__dmock.calls 是记下的写操作，__dmock.push('updates', { … }) 模拟客户端那边的变化
import { createMockBridge } from './mockBridge.js';

if (import.meta.env.DEV && !window.BridgeDesktop) {
  const q = new URLSearchParams(location.search);
  if (q.has('dmock')) {
    const m = createMockBridge(q.get('dmock'), { origin: location.origin });
    window.BridgeDesktop = m.bridge;
    window.__dmock = m;
    // 托盘里的提醒开关存在客户端自己的文件里，整页刷新后还在；别的几样刷新即还原
    try {
      const was = sessionStorage.getItem('dmock.notify');
      if (was) m.push('agent', { notify: was === '1' });
      m.bridge.agent?.onState?.((s) => sessionStorage.setItem('dmock.notify', s.notify ? '1' : '0'));
    } catch {}
  }
}
