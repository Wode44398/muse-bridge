// 菜单、工具条里的命令做完，把焦点还给编辑器——电脑上键盘才能接着打。
// 触屏上编辑器本来没有焦点时不去抢：一聚焦软键盘就弹出来，用户只是选了几个字点「加粗」，并没有要打字。
// 用户点正文落光标走的是浏览器自己的聚焦，不经过这里。
import { lastPointerTouch } from '../touchSelection.js';

export function refocus(view) {
  if (view.hasFocus || !lastPointerTouch()) view.focus();
}
