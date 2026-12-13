// 返回层栈——纯逻辑，接线在 lib/nav.js。
//
// 规则只有一条：谁最后打开，谁先被返回关掉；不在当前这一屏上的层不算数。
//
// 「层」= 盖在上面、或者往里走了一级的任何东西（菜单、弹层、sheet、抽屉、子页、工作区、搜索态、多选态……）。
// 它打开时登记、关掉 / 卸载时注销，栈里的先后就是打开的先后，所以返回的顺序永远等于人一路点进来的逆序，
// 不用在某处维护一张「设置在登录上面、登录在抽屉上面」的固定名单。
//
// 分页是保活的：切走只是休眠，组件不卸载，里面开着的层还在栈里。登记时带上 screen 的层只在那一屏上算数，
// 人在别的屏上按返回时直接跳过它，不会出现「按了没反应」（其实关掉了一个看不见的东西）。
//
// 一层可以管好几步：处理函数自己决定这一下是往回退一格还是整层收掉（文件夹一级级往上、表单先回上一步）。
// 它什么都不用返回；只有「这一下不归我管」时才返回 PASS，交给下面那一层。
//
// 容器层（工作区、设置这类里面还会再开层的）：它打开的那一拍里，里面本来就开着的东西（上次留下的子页、直达时带进来的详情）
// 会和它一起登记，而且往往抢在它前面——框架先跑子组件的副作用、后跑父组件的。照登记先后排，容器就压在了自己的内容上面，
// 按返回先把整个容器收了。所以容器登记时垫到「同一拍里、同一作用域」那几层的下面。

export const PASS = Symbol('nav.pass');

const scopeKey = (s) => (s ? [].concat(s).join('|') : '');

/** tick()：此刻是哪一拍（同一轮同步更新里回同一个值）。不给 = 每次登记都算新的一拍（容器不下沉）。 */
export function createBackStack({ tick = null } = {}) {
  const layers = [];   // 先开的在前；{ fn, screen, name, tick }
  let auto = 0;
  const live = (l, screen) => !l.screen || (Array.isArray(l.screen) ? l.screen.includes(screen) : l.screen === screen);
  return {
    /**
     * 登记一层，回注销函数（可重复调）。
     * screen：只在这一屏上算数（分页里的层都该给；同一个页面挂在几个屏名下就给数组）；
     *   不给 = 哪一屏都算（盖在所有分页上面的全局浮层）。
     * name：给这层起个名字，top() / has() / trace() 里认它。
     * container：容器层，见文件头。
     */
    push(fn, { screen = null, name = '', container = false } = {}) {
      const layer = { fn, screen: screen || null, name: name || '', tick: tick ? tick() : --auto };
      let i = layers.length;
      if (container) {
        const key = scopeKey(layer.screen);
        while (i > 0 && layers[i - 1].tick === layer.tick && scopeKey(layers[i - 1].screen) === key) i--;
      }
      layers.splice(i, 0, layer);
      return () => { const j = layers.indexOf(layer); if (j >= 0) layers.splice(j, 1); };
    },
    /** 当前这一屏上最上面的那层（没有为 null）：{ name, screen } */
    top(screen) {
      for (let i = layers.length - 1; i >= 0; i--) {
        if (live(layers[i], screen)) return { name: layers[i].name, screen: layers[i].screen };
      }
      return null;
    },
    /** 这一屏上有没有叫这个名字的层开着 */
    has(name, screen) { return layers.some((l) => l.name === name && live(l, screen)); },
    /** 系统返回：从上往下找这一屏上的层，交给第一个肯管的。有人管了回 true，没人管回 false。 */
    back(screen) {
      // 先抄一份：处理函数里关层会当场改栈
      const order = layers.filter((l) => live(l, screen)).reverse();
      for (const l of order) {
        if (!layers.includes(l)) continue;   // 上一层的处理函数顺手把它也关了
        let r;
        try { r = l.fn(); } catch { r = undefined; }   // 关层出错也算管过了：不能让一次异常把人直接送回主页
        if (r !== PASS) return true;
      }
      return false;
    },
    /** 这一屏上还有几层 */
    count(screen) { return layers.filter((l) => live(l, screen)).length; },
    /** 排查用：从上到下列出全部层，带上此刻算不算数 */
    trace(screen) {
      return layers.map((l) => ({ name: l.name || '(未命名)', screen: scopeKey(l.screen) || '*', live: live(l, screen) })).reverse();
    },
  };
}
