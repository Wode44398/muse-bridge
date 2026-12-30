// i18n-ignore-file（开发专用，不翻译）
// 给拨测脚本（web/scripts/settings-qa/）的把手，挂在 window.__settingsQa。只在开发构建里有。
// 脚本自己 import('/src/…') 拿到的可能是另一份模块：vite 热更新会给地址加 ?t=，状态对不上。从这里拿的和界面用的是同一份。
import { me, ui } from '../../lib/state.svelte.js';
import { openSettings } from '../../lib/settingsNav.svelte.js';
import { openPluginDetail } from '../../lib/extensionsNav.svelte.js';
import { openPageGrants } from '../../lib/pageGrantsNav.svelte.js';
import { openServerAdmin, sa } from '../../lib/serverAdmin.svelte.js';
import { chooseShell } from '../flag.svelte.js';
import { host, knowsPlace, requestCloseSettings, whereLanded } from '../host.svelte.js';

window.__settingsQa = {
  ui, me, sa, host, open: openSettings, close: requestCloseSettings, choose: chooseShell,
  admin: openServerAdmin, landed: whereLanded, knows: knowsPlace,
  grants: openPageGrants, detail: openPluginDetail,   // 应用页里那两个入口调的就是它们
  /** 清单、条件、写入口的那一半：引了整个新外壳，用到才取，免得一打开开发页就把它下载下来 */
  plan: () => import('./plan.js'),
  /** 把样例页加进清单，在真的外壳里打开（?settings-window&sampler 是单开的） */
  sampler: () => import('./sampler.js').then(() => true),
  /** 当作这几页已经搬完：只看外壳怎么对待它们，里面没有内容 @param {string[]} ids */
  unlegacy: (ids) => import('./plan.js').then((m) => m.unlegacy(ids)),
  restart: () => import('../restart.svelte.js').then((m) => { m.askRestart(); }),
};
