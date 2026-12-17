// 「回滚到此」完成后用户气泡下的那行结果（POST /api/claude/rewind 的回包 → 一句话）。
// files.skipped / skippedBackup：文件回退时原样留下的文件数与其中备份失败的数（CLI 的 skippedLinks /
// skippedForFailedBackup，服务端 agents/claude-rewind.mjs rewindSkips）。旧服务端没有这两个字段 = 0，照旧只说回滚了几个。
// t / tr 由调用方传入（i18n 的 t 与 tr），本文件不碰界面状态，node 单测直接跑。

export function rewindNote(r, t, tr) {
  const f = (r && r.files && typeof r.files === 'object') ? r.files : null;
  const skipped = f && f.ok ? Math.max(0, Number(f.skipped) || 0) : 0;
  const backup = Math.min(skipped, Math.max(0, Number(f && f.skippedBackup) || 0));
  let head;
  if (r && r.note) head = tr(r.note);
  else if (f && f.ok) head = (f.changed > 0 || !skipped) ? t('已回滚 {n} 个文件', { n: f.changed }) : '';
  else head = t('已回滚');
  if (!skipped) return { text: head, partial: false };
  const other = skipped - backup;
  const tail = !other ? t('{n} 个文件未回滚：备份失败', { n: skipped })
    : !backup ? t('{n} 个文件未回滚：为链接文件或路径已变更', { n: skipped })
      : t('{n} 个文件未回滚：{a} 个备份失败，{b} 个为链接文件或路径已变更', { n: skipped, a: backup, b: other });
  // 两句时每句带句号（ZH-STYLE 3.4）；英文字典里的句子自带标点，只在中文时补
  const zh = (s) => /[一-鿿]/.test(s);
  const end = (s) => (/[。.!?！？]$/.test(s) ? s : s + (zh(s) ? '。' : '.'));
  return { text: head ? end(head) + (zh(head) ? '' : ' ') + end(tail) : tail, partial: true };
}
