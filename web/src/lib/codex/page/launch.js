// 首页发第一句时页面这一半的动效（输入栏在 .cx 根上发 cx-launch，这里接）：
//   按下发送、首页还在：标志原地换成影子开始收（chrome/hero.js captureHero）；
//   这一轮的前沿（.front）画出来以后：影子沿缓弧飞过去、落成那颗思考小球（landHero）。
// 你的话、插的话都在自己的位置上原地升起（Turn / LogRow 自己演），不再从输入框斜着飞过去。
// 系统开了「减少动态效果」时什么都不画。

import { reduced } from '../motion.js';
import { captureHero, landHero, abortHero } from '../chrome/hero.js';

/** 等某个元素出现（下一帧起最多等 ms 毫秒），拿不到给 null。 */
function waitFor(find, ms = 900) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const step = () => {
      const el = find();
      if (el) return resolve(el);
      if (performance.now() - t0 > ms) return resolve(null);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

export function wireLaunch(root) {
  if (!root) return () => {};
  let cap = null;
  const onLaunch = () => {
    if (reduced()) return;
    if (cap) abortHero(cap);
    cap = captureHero(root);
    if (!cap) return;
    const mine = cap;
    waitFor(() => root.querySelector('.cx-col .turn:last-child .front')).then((front) => {
      if (cap !== mine) return;
      cap = null;
      if (front) landHero(root, mine, front);
      else abortHero(mine);
    });
  };
  root.addEventListener('cx-launch', onLaunch);
  return () => {
    root.removeEventListener('cx-launch', onLaunch);
    if (cap) abortHero(cap);
  };
}
