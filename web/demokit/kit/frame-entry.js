// 舞台包的入口：样稿组件和配置都在这里，跑在 iframe 里（或 ?kit=frame 时独占整页）。
import config from '@demo/config';
import Scene from '@demo/scene';
import { bootFrame } from './frame/runtime.js';

bootFrame(config, Scene);
