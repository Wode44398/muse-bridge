// 同一个页面里换了登录的人。退出后换另一个账号登录不一定整页重载（lib/account.js 只在缓存库不同时重载），
// 内存里还留着上一个人的服务名、地址、Key 尾号：各数据面在这里挂一个，把自己那一份清掉。
import { untrack } from 'svelte';
import { me } from './state.svelte.js';

const whoNow = () => (me.kind === 'none' ? '' : me.kind + ':' + (me.user || ''));
/**
 * 登录的人一变就 clear()；之前读过、或正在读（seen()）的，等有人登录了再 load() 一份——随登录一起挂出来的组件，
 * 它的第一次读取可能先发出去、再被 clear() 作废。只在模块顶层用：页面开多久它挂多久。
 */
export function onWhoChange(seen, clear, load) {
  $effect.root(() => {
    let last = untrack(whoNow), due = false;
    $effect(() => {
      const w = whoNow();
      if (w === last) return;
      last = w;
      untrack(() => { due ||= !!seen(); clear(); if (w && due) { due = false; load(); } });
    });
  });
}
