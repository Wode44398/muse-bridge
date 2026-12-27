// 写到一半的反馈：换页、关掉设置都不丢，换了账号才扔掉。
import { whoKey } from '../who.js';
import { createFeedback } from './feedback.svelte.js';

let form = /** @type {ReturnType<typeof createFeedback> | null} */ (null), who = '', stop = () => {};
export function feedbackForm() {
  if (form && who === whoKey()) return form;
  stop(); who = whoKey();
  // 放在自己的根里：在面板里建的话，面板一卸载里面的派生值就停了
  stop = $effect.root(() => { form = createFeedback(); });
  return /** @type {ReturnType<typeof createFeedback>} */ (form);
}
