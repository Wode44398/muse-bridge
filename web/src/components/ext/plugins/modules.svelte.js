// 分页扩展（Media Studio / Codex / Antigravity / dimensio）的数据与动作（/api/modules*、/api/agents，总线 modules.job）；
// 呈现在 ModuleTiles.svelte（「分页扩展」一节，装没装都在那里）。
// 兜底轮询由 load() 之后自己排下一次：有在装的、或第一次查 GitHub 还没回时才排，总线断了也看得到进度和结果。
// mutate：面板把它换成 FLIP 包装，数据一变，卡片和行从旧位置滑到新位置。
import { api, authHeaders } from '../../../lib/api.js';
import { apiUrl } from '../../../lib/server.js';
import { t, tr } from '../../../lib/i18n.js';
import { latestRead } from '../../../lib/latestRead.js';

export const MODULE_DESC = {
  studio: t('Media Studio 分页：使用自有服务与 API Key 生成图像、视频、配音与音乐，并提供 Claude 媒体工具'),
  codex: t('Codex 分页：含 Codex 程序'),
  agy: t('Antigravity 分页：基于 Google 官方 CLI，支持多模型对话与工作区'),
  dimensio: t('dimensio 分页：独立的多模型 agent 框架'),
};

const errMsg = (e) => tr((e?.body && typeof e.body === 'object' ? e.body.error : typeof e?.body === 'string' ? e.body : '') || e?.message || String(e));
export const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
export const jobOn = (j) => !!j && j.phase !== 'error';
export const pct = (j) => (j.total ? Math.min(100, Math.floor((j.received / j.total) * 100)) : 0);
export function jobText(j) {
  if (j.phase === 'download') return j.total ? t('下载中 {p}%', { p: pct(j) }) : t('下载中…');
  if (j.phase === 'install') return t('安装中…');
  return t('正在准备…');
}
// 不能从 GitHub 装的理由（服务端回 code，按 code 出译文；不认识的 code 原样显示服务端那句）
export function whyText(r) {
  switch (r.code) {
    case 'source': return t('源码部署：分页扩展随主程序一同更新，无需单独安装');
    case 'feed-off': return t('更新源已关闭，请上传离线包');
    case 'feed-custom': return t('更新源不是 GitHub 发布仓库，请上传离线包');
    case 'not-found': return t('GitHub 上未找到此版本的公开发布，请上传离线包');
    case 'offline': return t('无法连接 GitHub，请稍后重试，或上传离线包');
    case 'mismatch': return t('GitHub 上此版本的发布与本机并非同一次构建，请上传离线包');
    case 'bad-manifest': return t('GitHub 上此版本的发布清单无法解析，请上传离线包');
    case 'absent': return t('此版本的发布中不含该扩展');
    case 'untrusted': return t('发布清单中缺少 GitHub 下载地址');
    case 'not-offered': return t('当前发行版不提供该扩展');
    case 'remove': return t('已排队等待卸载，请撤销后再安装。');
    default: return tr(r.reason || '');
  }
}

export class Modules {
  data = $state(null);
  loadErr = $state('');
  busy = $state({});          // id → POST 还没回
  upPct = $state(-1);         // -1 没在传；0~100 上传中；100 之后是服务端解包校验
  #waiting = new Set();       // 这台设备发起、还在后台装的（装完由这台提示一句）
  #poll = 0;
  #checks = 0;
  #read = latestRead();
  mutate = (fn) => fn();

  constructor({ toast = () => {}, confirm = async () => true } = {}) { this.toast = toast; this.confirm = confirm; }

  get list() { return this.data?.modules || []; }
  get restartNeeded() { return !!this.data?.restartNeeded; }
  get pendingCount() { return this.list.filter((m) => m.pending).length; }

  async load(refresh = false) {
    await this.#read(() => api.get('/api/modules' + (refresh ? '?refresh=1' : '')), (r) => {
      if (!this.data) this.data = r; else this.mutate(() => { this.data = r; });
      this.loadErr = '';
      this.#settle();
    }, (e) => { this.loadErr = errMsg(e); });
    this.#schedule();
  }
  // 兜底轮询：有在装的（总线断了也能看到进度和结果）；第一次查 GitHub 还没回（服务端先回 checking）
  #schedule() {
    clearTimeout(this.#poll);
    if (!this.data) return;
    const active = this.list.some((m) => jobOn(m.job));
    const checking = !!this.data.release?.checking && this.#checks < 6;
    if (!active && !checking) return;
    this.#poll = setTimeout(() => { if (checking) this.#checks++; this.load(); }, active ? 1500 : 2500);
  }
  stop() { clearTimeout(this.#poll); }
  // 后台装的那些结束了没有：job 没了（装完，看 pending）或报错
  #settle() {
    if (!this.#waiting.size) return;
    for (const m of this.list) {
      if (!this.#waiting.has(m.id) || jobOn(m.job)) continue;
      this.#waiting.delete(m.id);
      if (m.job?.phase === 'error') this.toast(tr(m.job.error || '') || t('安装失败'), true);
      else if (m.pending?.action === 'install') this.toast(t('「{name}」已下载，重启后生效', { name: m.label }));
    }
  }
  /** 总线 modules.job：进度原地更新（不走 FLIP），结束了重拉 */
  onJob(ev) {
    const m = this.list.find((x) => x.id === ev.id);
    if (!m) return;
    if (ev.phase === 'done' || ev.phase === 'error') { this.load(); return; }
    m.job = { phase: ev.phase, received: ev.received, total: ev.total, version: ev.version };
  }

  async install(m) {
    this.busy[m.id] = true;
    try {
      const r = await api.post('/api/modules/install', { id: m.id });
      if (r.overview) this.mutate(() => { this.data = r.overview; });
      if (r.started) this.#waiting.add(m.id);
      else this.toast(t('「{name}」已排队安装，重启后生效', { name: m.label }));
      this.#schedule();
    } catch (e) { this.toast(errMsg(e), true); this.load(); }
    finally { this.busy[m.id] = false; }
  }
  async cancel(m) {
    try { const r = await api.post('/api/modules/cancel', { id: m.id }); this.mutate(() => { this.data = r.overview || this.data; }); }
    catch (e) { this.toast(errMsg(e), true); }
  }
  async uninstall(m) {
    const ok = await this.confirm({ title: t('卸载「{name}」？', { name: m.label }), desc: t('重启 Bridge 后将删除其程序文件。会话记录与数据将保留，重新安装后恢复。'), yes: t('卸载'), danger: true });
    if (!ok) return;
    try { const r = await api.post('/api/modules/uninstall', { id: m.id }); this.mutate(() => { this.data = r.overview || this.data; }); }
    catch (e) { this.toast(errMsg(e), true); }
  }
  /** 开关 = 这个扩展撑着的 agent 的总开关（/api/agents，即时生效） */
  async toggle(m) {
    const on = !m.enabled;
    this.busy[m.id] = true;
    try {
      for (const a of m.agents) await api.post('/api/agents', { id: a, enabled: on });
      await this.load();
    } catch (e) { this.toast(errMsg(e), true); }
    finally { this.busy[m.id] = false; }
  }
  /** 上传离线包：XHR（要上行进度：Codex 包好几百 MB）→ 排进待生效 */
  upload(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) { this.toast(t('离线包须为 .zip 文件'), true); return; }
    this.upPct = 0;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl('/api/modules/upload?name=' + encodeURIComponent(file.name)));
    for (const [k, v] of Object.entries(authHeaders())) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) this.upPct = Math.min(100, Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      this.upPct = -1;
      let r = null; try { r = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && r?.ok) {
        if (r.overview) this.mutate(() => { this.data = r.overview; });
        const name = r.overview?.modules?.find((m) => m.id === r.id)?.label || r.id;
        this.toast(t('「{name}」已排队安装，重启后生效', { name }));
      } else {
        this.toast(tr(r?.error || '') || t('安装失败（HTTP {code}）', { code: xhr.status }), true);
      }
    };
    xhr.onerror = () => { this.upPct = -1; this.toast(t('上传中断，请重试'), true); };
    xhr.send(file);
  }
}

// 理由只在用户可能想装的时候显示（没装 / 装了但用不了）；内置、已排队的不显示
export const showWhy = (m) => !!(m.remote && !m.remote.action && !m.remote.checking && m.remote.code && m.remote.code !== 'builtin'
  && !m.builtin && !m.pending && !jobOn(m.job) && (!m.installed || m.error));
