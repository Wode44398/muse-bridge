// 提交反馈的表单：正文、附件、是否同时发给开发者。没有界面，新旧设置外壳共用。
import { ui } from '../../lib/state.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { api } from '../../lib/api.js';
import { filesFromInput, removeAttachment, uploadAttachment } from '../../lib/attachments.js';
import { compressImage } from '../../lib/settings/common.js';
import { createFeedbackUpstream } from '../../lib/settings/common.svelte.js';

export function createFeedback() {
  // —— 反馈（表单页）——
  let fbOpen = $state(false), fbText = $state(''), fbBusy = $state(false), fbDone = $state(false), fbErr = $state('');
  let fbAtts = $state([]), fbFileInput = $state();
  // 反馈去向（/api/feedback/upstream）：默认只留在这台服务器上。管理员在这张表单里主动打开「把用户反馈同时发给 bridge 开发者」
  // （默认关）之后，提交的人还要自己勾「这条也发给 bridge 开发者」（fbConsent，每次打开表单都是不勾）才发。
  // 没配中继地址（reason=no-relay）、不是正式实例时不出开关；开发者自己那台（mode=inbox）是汇总端，不出提示也不出开关。
  const up = createFeedbackUpstream();   // 去向开关、提示文案：两套外壳共用（lib/settings/common.svelte.js）
  let fbSentUp = $state(''), fbConsent = $state(false);
  function toggleFbUp() {
    if (up.fbUpBusy || !up.fbUp) return;
    return up.setFbUp(up.fbUp.mode !== 'push', (m) => { fbErr = m; });
  }
  function openFeedback() { fbText = ''; fbErr = ''; fbDone = false; fbAtts = []; fbSentUp = ''; fbConsent = false; fbOpen = true; up.loadFbUp(); }
  async function uploadFb(file, att) {
    return await api.uploadBlob(file.name, file, {
      onProgress: (p) => { if (att) att.progress = p; },
    });
  }
  async function onFbFiles(e) {
    const files = filesFromInput(e);
    for (const raw of files) {
      const isImg = (raw.type || '').startsWith('image/'), isVid = (raw.type || '').startsWith('video/');
      if (!isImg && !isVid) { fbErr = t('仅支持添加图片或视频'); continue; }
      const f = isImg ? await compressImage(raw) : raw;
      await uploadAttachment(fbAtts, f, {
        draft: { name: f.name, kind: isImg ? 'image' : 'video', url: isImg ? URL.createObjectURL(f) : null, path: null, pending: true, progress: 0 },
        upload: uploadFb,
        applyResult: (att, result) => { att.path = result.path; att.pending = false; att.progress = 1; },
        onError: () => { fbErr = t('{name} 上传失败，请检查网络后重试', { name: raw.name }); },
      });
    }
  }
  function removeFbAtt(a) { removeAttachment(fbAtts, a); }
  async function submitFeedback() {
    if (fbDone) { fbOpen = false; return; }
    if (fbAtts.some((a) => a.pending)) { fbErr = t('附件仍在上传，请稍候'); return; }
    const text = fbText.trim();
    if (!text && !fbAtts.length) { fbErr = t('请输入内容或添加图片、视频'); return; }
    fbBusy = true; fbErr = '';
    try {
      const attachments = fbAtts.filter((a) => a.path).map((a) => ({ path: a.path, name: a.name, kind: a.kind }));
      // shareWithDeveloper：提交的人自己勾了「这条也发给 bridge 开发者」才带 true，服务端才推（没带的只落本机）
      const r = await api.post('/api/feedback', { text, screen: ui.screen, attachments, shareWithDeveloper: up.fbUp?.mode === 'push' && fbConsent === true });
      if (r && r.ok === false) throw new Error(r.error || 'fail');
      fbSentUp = (r && r.upstream) || '';
      fbDone = true; fbText = ''; fbAtts = [];
    } catch (e) {
      const msg = e && (e.body?.error || e.message);
      fbErr = t('提交失败：{reason}', { reason: msg ? tr(msg) : t('无法连接服务器') });
    }
    finally { fbBusy = false; }
  }
  return {
    get fbOpen() { return fbOpen; }, set fbOpen(v) { fbOpen = v; }, get fbText() { return fbText; }, set fbText(v) { fbText = v; },
    get fbBusy() { return fbBusy; }, get fbDone() { return fbDone; }, get fbErr() { return fbErr; }, get fbAtts() { return fbAtts; },
    get fbFileInput() { return fbFileInput; }, set fbFileInput(v) { fbFileInput = v; },
    get fbUp() { return up.fbUp; }, get fbUpBusy() { return up.fbUpBusy; }, get fbDest() { return up.fbDest; },
    get fbUpNote() { return up.fbUpNote; }, get fbUpAdminSub() { return up.fbUpAdminSub; }, get fbInboxLine() { return up.fbInboxLine; },
    get fbSentUp() { return fbSentUp; }, get fbConsent() { return fbConsent; }, set fbConsent(v) { fbConsent = v; },
    openFeedback, toggleFbUp, onFbFiles, removeFbAtt, submitFeedback, loadFbUp: up.loadFbUp,
  };
}
