// 外框包的入口：只读样稿的配置（标题、版本、动作、说明、参数），不碰样稿组件本身，样稿的全局样式也就不会漏到外框上。
import config from '@demo/config';
import { bootShell } from './shell/boot.js';

bootShell(config);
