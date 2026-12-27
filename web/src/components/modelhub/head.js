// 外框告诉里面页名写什么：{ on 手机且从新外壳打开, title, sub, logo, logoName }，都写成 getter，变了跟着变
import { getContext, setContext } from 'svelte';
const KEY = Symbol('hub-head');
export const provideHead = (head) => setContext(KEY, head);
export const useHead = () => getContext(KEY) || null;
