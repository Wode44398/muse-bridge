import './lib/devDesktopMock.js';   // 必须最先：dev ?fdmock 伪装桌面壳（prod 构建为空模块）
import './lib/staleGuard.js';       // 构建漂移自愈：新部署后旧页面懒加载 404 → 自动刷新一次
import './app.css';
import './visuals/fonts.css';   // 原版字体（web/src/visuals/，vite 收进产物）
import './visuals/glass.css';   // 玻璃图层的 url 变量 --ov-*
import './lib/fileIcons.css';   // 工作空间文件图标的颜色与类（lib/fileIcons.js 出结构）
import { initI18n } from './lib/i18n.js';

// 界面语言先定、英文字典先到，再加载整个 app（app-main.js）——所有业务模块都在字典就绪后才求值，
// 模块顶层常量里的 t() 也拿得到英文。中文（默认）时 initI18n 不发任何请求，几乎零等待。
export default initI18n().then(() => import('./app-main.js')).then((m) => m.default);
