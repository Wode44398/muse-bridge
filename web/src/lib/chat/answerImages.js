// Claude 回答正文里的 markdown 图片（![说明](路径)）写的是本机路径时，换成本会话的产物地址显示出来。
//
// 模型交付截图最常写的是 ![x](<E:\…\预览\a.jpg>) 或相对路径 ![x](预览/a.jpg)。marked 把路径原样
// encodeURI 进 <img src>：浏览器把「E:」当成协议、相对路径按页面地址去解析，必定裂图——只剩一个
// 破图标加 alt 文字（12-04 维护者截图）。链接靠点击委托（onMdClick）能拦进应用内预览，<img> 是浏览器
// 自己去取的，拦不到，只能在 DOM 上把地址换掉。
//
// 换成 /api/claude/artifact?id=&path=&thumb=preview：服务端按该轮 cwd 解析相对路径、过交付根守卫，
// 与附件卡同一条路由（1280 缩略档，原图几 MB 的截图在正文里不必整张拉）。原路径留在 data-lpath，
// 点击按产物链接解析（Thread.onAnswerClick）、复制成 markdown 时还原（selection/markdown.js），
// 带 token 的地址不会被复制出去。渲染结果缓存（md.js renderMarkdown）不受影响：只改 DOM、不改 HTML 串。
//
// 盘符路径 / 无协议相对路径一挂上就换（必裂、不必先试）；以 / 开头的绝对路径（Linux 上的服务端）
// 可能是同源地址，先让浏览器试，加载失败再换。
import { claudeArtifactUrl } from '../preview.svelte.js';

const DRIVE = /^[a-z]:(?:[\\/]|%5c)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// src 属性 → 本机路径；不是路径式地址返回 ''。eager=false 时只认「试过失败」才换的那类（/ 开头）。
function localPathOf(src, eager) {
  let s = String(src || '').trim();
  if (!s || s.startsWith('#') || s.startsWith('//')) return '';
  if (/^file:/i.test(s)) s = s.replace(/^file:\/*(?:localhost\/)?/i, '').replace(/^(?![a-z]:)/i, '/');
  else if (DRIVE.test(s)) { /* 盘符路径 */ }
  else if (SCHEME.test(s)) return '';                 // http / data / blob 等真地址
  else if (s.startsWith('/')) { if (eager || s.startsWith('/api/')) return ''; }
  try { s = decodeURIComponent(s); } catch {}
  return s;
}

function swap(img, path, sid) {
  img.dataset.lpath = path;
  img.setAttribute('src', claudeArtifactUrl(sid, path, { media: true }) + '&thumb=preview');
}

/** Svelte action：node 是一段回答正文的容器；getSid() 返回当前会话 id（新会话首轮可能暂时还没有）。 */
export function answerImages(node, getSid) {
  let sidOf = getSid;
  const sid = () => { try { return (sidOf && sidOf()) || ''; } catch { return ''; } };
  const scan = () => {
    const id = sid();
    if (!id) return;
    for (const img of node.querySelectorAll('img:not([data-lpath])')) {
      const p = localPathOf(img.getAttribute('src'), true);
      if (p) swap(img, p, id);
    }
  };
  // 资源错误不冒泡，捕获阶段才收得到；只接还没换过的（换过还失败交给全局 mediaHeal：LAN→隧道 / 换 token / 重试）
  const onError = (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.lpath || !node.contains(img)) return;
    const id = sid();
    const p = id && localPathOf(img.getAttribute('src'), false);
    if (p) swap(img, p, id);
  };
  // {@html} 每次重渲（流式末块、切会话重挂）都是新节点；MutationObserver 回调在微任务里，
  // 赶在盘符地址的加载失败任务之前把 src 换掉
  const mo = new MutationObserver(scan);
  mo.observe(node, { childList: true, subtree: true });
  node.addEventListener('error', onError, true);
  scan();
  return {
    update(next) { sidOf = next; scan(); },
    destroy() { mo.disconnect(); node.removeEventListener('error', onError, true); },
  };
}
