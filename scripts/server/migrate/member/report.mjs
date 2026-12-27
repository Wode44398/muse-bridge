// 迁移清单：给管理员核对，也随数据放进 move-in/report.md，成员自己看得到。
const size = n => (n >= 2 ** 30 ? (n / 2 ** 30).toFixed(2) + ' GB' : n >= 2 ** 20 ? (n / 2 ** 20).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB');
const some = (list, n = 20) => list.slice(0, n).map(s => '- ' + s).concat(list.length > n ? ['- 另有 ' + (list.length - n) + ' 项'] : []);

export function report({ pack, items, drops, notes, facts, links, unreadable, renames, broken, changed, lost, account, shared }) {
  const by = Object.entries(Object.groupBy(items.filter(i => !i.gone), i => i.kind)), why = Object.entries(Object.groupBy(drops, d => d.why)), out = [];
  const section = (title, list) => { if (list.length) out.push('', '## ' + title, '', ...list); };
  out.push('# 迁移清单 · ' + pack.account.name, '', '导出时间 ' + new Date(pack.exportedAt).toLocaleString('zh-CN') + '，共 ' + pack.files + ' 个文件、' + size(pack.bytes) + '。');
  section('数量', ['| 项目 | 数量 |', '|---|---|', ...Object.entries(pack.counts).filter(([, n]) => n).map(([k, n]) => `| ${k} | ${n} |`)]);
  section('会搬过去的文件', ['| 类别 | 文件数 |', '|---|---|', ...by.map(([k, l]) => `| ${k} | ${l.length} |`)]);
  section('不搬的', why.map(([k, l]) => `- ${k}：${l.length} 个文件`));
  section('需要成员重新设置', ['- 模型 Key、Claude 与 Codex 等账号登录、连接器授权、设备与手机登录', ...(facts.routinesOn ? ['- ' + facts.routinesOn + ' 个定时任务已设为暂停，核对后自行启用'] : [])]);
  const Q = account?.quota, C = account?.consents;
  section('随账号带过去的设置', shared ? ['- 个人额度：' + (Q ? Object.entries(Q).map(([k, v]) => k + ' ' + v).join('，') : '跟随服务器默认'), '- 允许管理员：' + ([['view', '查看对话'], ['assist', '代为发送'], ['device', '操作电脑']].filter(([k]) => C?.[k] === true).map(([, v]) => v).join('、') || '均未允许'), '- 原来的档位是' + (pack.account.tier === 'user' ? '普通' : '完全信任') + '。新服务器上的档位与可用分页由管理员在导入时指定，不沿用'] : []);
  section('搬过去以后会开始生效的配置', !shared && facts.hooks.length ? ['以下文件原来不生效，搬过去后会被读取，其中的命令多半是按 Windows 写的，请先核对：', ...some(facts.hooks)] : []);
  section('没有搬正文的 Codex 对话', facts.codexLost.length ? ['只能查看文字，不能续聊，其中生成的图片也没有搬：', ...some(facts.codexLost.map(id => id + (facts.codexForeign.includes(id) ? '（正文不属于该成员，或读不出归属）' : '（找不到正文）')))] : []);
  section('名字像凭据、没有搬的文件', facts.secretive.length ? ['如果其中有需要的，请单独转交：', ...some(facts.secretive, 100)] : []);
  section('没能放进包的', some(lost.map(l => l.to + '（' + l.why + '）'), 100));
  section('指向成员目录之外的位置', some([...facts.outside]));
  section('改短的文件名', some(renames.map(([a, b]) => a + ' → ' + b)));
  section('没有搬的链接', some(links));
  section('读不懂、按原样搬的', some(broken));
  section('打包期间有改动', some(changed));
  section('其他', some(notes.map(n => n.text)));
  const odd = items.filter(i => i.kind === '未归位');
  section('不认识的文件', odd.length ? ['放在 move-in/unplaced 下：', ...some(odd.map(i => i.at.slice(17)))] : []);
  return out.join('\n') + '\n';
}
