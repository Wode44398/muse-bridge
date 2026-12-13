// 长按 / 右键的 action 挪到了核心 lib/longPress.js（主页的协作通览也用它；留在这里会让扩展源码混进核心包）。
// 这里只转导出，Antigravity 页自己的引用不用改。
export * from '../longPress.js';
