// touchInk.js —— 编辑器里的触屏选字交给全站那一套（lib/selection/touch.js）：长按出墨、自绘选择柄、放大镜、bridge 的工具条，
// 不出系统的选择柄和「剪切 / 复制 / 粘贴」浮条（系统那套网页改不了样子，还和自家的格式条、菜单叠在一起）。
//
// 选区以编辑器状态为准：手势每走一步就写进状态（userEvent 'select.ink'），墨按状态在当前 DOM 里的投影来画——
// 虚拟滚动、标记显隐把节点换掉也不丢。打字替换、撤销、菜单命令改了选区，墨跟着重量；选区空了墨就收。
//
// 软键盘：长按会让浏览器把焦点给可编辑区，键盘跟着弹出来，而用户只是想选字。能用 VirtualKeyboard 接口的环境
// （手机 App、https）里把内容区设成手动：只有点一下正文（要打字）时才叫键盘。
//
// 不接管时（iOS、设置里开了「使用系统的文字选择」、读屏）全站那套在手势起点就让开，这里挂的标记不起作用，
// 系统选择柄照旧由 touchGuard.js 的护栏兜着。
import { EditorSelection } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { refreshTouchSelection, dropTouchSelection, takeoverOn } from '../selection/touch.js';
import { charCount } from '../selection/actions.js';
import { t } from '../i18n.js';

// 文档位置 → 当前 DOM 里的文本位置。domAtPos 常落在元素边界上（行首、部件旁）：side>0 往后找最近的文本节点，否则往前
const deepLast = (n) => { while (n.lastChild) n = n.lastChild; return n; };
function nextNode(n, root, enter) {   // 文档顺序的下一个节点；enter=false 时跳过 n 的后代
  if (enter && n.firstChild) return n.firstChild;
  while (n && n !== root && !n.nextSibling) n = n.parentNode;
  return n && n !== root ? n.nextSibling : null;
}
function prevNode(n, root) {          // 文档顺序的上一个节点
  if (n === root) return null;
  if (n.previousSibling) return deepLast(n.previousSibling);
  return n.parentNode && n.parentNode !== root ? n.parentNode : null;
}
function textPos(view, pos, side) {
  let d;
  try { d = view.domAtPos(pos, side); } catch { return null; }
  if (d.node.nodeType === 3) return { n: d.node, o: Math.min(d.offset, d.node.data.length) };
  const root = view.contentDOM;
  if (side > 0) {
    let n = d.node.childNodes[d.offset] || nextNode(d.node, root, false);
    while (n && n.nodeType !== 3) n = nextNode(n, root, true);
    return n ? { n, o: 0 } : null;
  }
  const child = d.node.childNodes[d.offset - 1];
  let n = child ? deepLast(child) : prevNode(d.node, root);
  while (n && n.nodeType !== 3) n = prevNode(n, root);
  return n ? { n, o: n.data.length } : null;
}

function adapter(view, opts, mark) {
  let self = false;
  const write = (sel) => {
    self = true;
    try { view.dispatch({ selection: sel, userEvent: 'select.ink' }); } finally { self = false; }
  };
  const range = () => {
    const m = view.state.selection.main;
    if (m.empty) return null;
    // 只画得出渲染着的那一段：两端按渲染视口夹住，真正的范围在 from / to 里
    const vp = view.viewport, a = Math.max(vp.from, Math.min(vp.to, m.from)), b = Math.max(vp.from, Math.min(vp.to, m.to));
    const s = textPos(view, a, 1), e = textPos(view, b, -1);
    return s && e ? { s, e, from: m.from, to: m.to } : null;
  };
  const posAt = (pt) => view.posAtDOM(pt.n, pt.o);
  return {
    get self() { return self; },
    range, posAt,
    select(s, e) {
      const from = posAt(s), to = posAt(e);
      if (from === to) return null;
      write(EditorSelection.single(Math.min(from, to), Math.max(from, to)));
      return range();
    },
    setRange(anchor, head) {
      if (anchor === head) return null;
      write(EditorSelection.single(anchor, head));
      return range();
    },
    all() {
      write(EditorSelection.single(0, view.state.doc.length));
      return range();
    },
    keep: (target) => !!target?.closest?.('.mde-pop'),
    shell: () => view.dom.parentElement || view.dom,
    on() { mark(true); },
    drop(collapse) {
      mark(false);
      const m = view.state.selection.main;
      if (collapse && !m.empty && !view.destroyed) write(EditorSelection.cursor(m.head));
    },
    items(api) {
      const ro = view.state.readOnly, m = view.state.selection.main;
      const n = charCount(view.state.sliceDoc(m.from, m.to));
      const out = [];
      if (!ro) out.push({ label: t('剪切'), act: () => { opts.clip?.cut(view); } });
      out.push({ label: t('复制'), act: () => { opts.clip?.copy(view, true); api.confirmed(t('已复制 · {n} 字', { n })); } });
      if (!ro) out.push({ label: t('粘贴'), act: () => { opts.clip?.paste(view); } });
      if (m.from > 0 || m.to < view.state.doc.length) out.push({ label: t('全选'), act: () => api.selectAll() });
      if (ro && opts.findNext) out.push({ label: t('查找下一处'), act: () => { api.clear(); opts.findNext(view); } });
      return out;
    },
  };
}

// opts：{ clip: { copy, cut, paste }, findNext }——菜单那边现成的剪贴板与查找动作（menu.js）
export function touchInk(opts = {}) {
  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      const el = (this.el = view.contentDOM);
      // 墨在的时候把浏览器自己的选区底色收掉（编辑器有焦点时 CM 会把选区写进 DOM），不然两层叠着
      this.ad = adapter(view, opts, (on) => view.dom.toggleAttribute('data-ink-on', on));
      el.__selTouch = this.ad;
      el.setAttribute('data-sel-touch', '');
      // 手动叫键盘：长按选字、命令做完还焦点都不再把键盘带出来；点一下正文才叫
      const vk = navigator.virtualKeyboard;
      this.vk = vk && typeof vk.show === 'function' && takeoverOn() ? vk : null;
      if (this.vk) {
        el.setAttribute('virtualkeyboardpolicy', 'manual');
        this.tap = (e) => {
          if (view.state.readOnly || e.target.closest?.('[contenteditable="false"]')) return;
          try { this.vk.show(); } catch {}
          // 键盘是自己叫的，浏览器不会顺手把光标滚进剩下的可见区：等视口缩完再滚一次
          const vv = window.visualViewport;
          if (!vv) return;
          const h0 = vv.height;
          const settle = () => {
            vv.removeEventListener('resize', settle);
            clearTimeout(tm);
            if (view.destroyed || !view.hasFocus || vv.height >= h0) return;
            view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest', yMargin: 48 }) });
          };
          const tm = setTimeout(() => vv.removeEventListener('resize', settle), 1200);
          vv.addEventListener('resize', settle);
        };
        el.addEventListener('click', this.tap);
      }
    }
    update(u) {
      if (this.ad.self) return;   // 自己写的那一步，手势那边已经拿到新位置了
      if (u.selectionSet || u.docChanged || u.viewportChanged || u.geometryChanged) refreshTouchSelection(this.el);
    }
    destroy() {
      dropTouchSelection(this.el);
      if (this.tap) this.el.removeEventListener('click', this.tap);
      this.el.removeAttribute('data-sel-touch');
      this.el.removeAttribute('virtualkeyboardpolicy');
      delete this.el.__selTouch;
      this.view.dom.removeAttribute('data-ink-on');
    }
  });
}
