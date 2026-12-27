// 绕开 Svelte 5.56 的一处漏。组件的属性写成带调用、带箭头函数的式子（back={up ? text(up.title) : ''}）时，会先算成一个 $derived；
// 子组件只在初始化时读它一次、以后不再读的话，式子里用到的 $derived（up）会登记到它依赖的全局信号名下（layout、清单、适配层），卸载时没有人把它去掉，
// 连着的整棵界面就一直留在内存里：开一次设置留一份。让一个 effect 真的读着它们，卸载时才会跟着去掉。
// 查有没有新的：反复开关设置，看 Performance.getMetrics 的 Nodes 涨不涨（settings-qa/shell.mjs 的 leak）。
/** 在组件初始化里调 @param {() => unknown} read 把那几个 $derived 都读一遍 */
export function keep(read) { $effect(() => { read(); }); }
