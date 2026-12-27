// 此刻是谁在用。探针的结果、未保存的草稿都按它分开：换了账号，上一个人的不能留给下一个人。
import { me } from '../lib/state.svelte.js';
export const whoKey = () => me.kind + ':' + (me.uid || me.user || '');
