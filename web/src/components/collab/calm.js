// 通览里「动效演不演」只在这里判（方案 5.4）：系统开了「减少动态效果」，或用户在设置里关了转场（prefs.noEnterAnim），
// 任一成立——不演飞滴、珠子、敲一下，行与卡的长出、离场、换位不走位移（过渡给 1ms），状态直接到位；
// 原地的变化（环变色、环的转动、卡的材质聚散）照旧。Overview / Row / FxLayer 都调它，别再各自只看 reduced()。
import { prefs } from '../../lib/state.svelte.js';
import { reduced } from '../../lib/motion.js';
import { calmOf } from './shape.js';

/** 现在不演动效。读了 prefs.noEnterAnim（响应式）：写在模板 / $derived 里，用户改了设置当场生效。 */
export const calm = () => calmOf(reduced(), prefs);
