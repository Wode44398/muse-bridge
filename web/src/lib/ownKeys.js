// 成员自己的 API Key 停用时的那一句话：模型中心、Media Studio、dimensio 的服务列表共用。
// own = 服务端给的 { ok, why, text, boxed }（src/runtime/own-keys.mjs）。
import { t, tr } from './i18n.js';

/** 填 Key 的地方写明谁看得到：没有沙箱时，有命令行的成员也读得到服务器上的文件。老服务端没有 own → 不写。 */
export const keyNote = (own) => (!own ? '' : own.boxed
  ? t('API Key 仅供你本人使用，并加密保存。管理员在技术上可读取服务器中的文件，并可查看你使用自己 Key 的总用量，但看不到 Key 与明细。')
  : t('API Key 仅供你本人使用，并加密保存。此服务器未隔离各成员，管理员和可使用命令行的成员在技术上可读取服务器中的文件。'));
/** 同一句话，凭据是一份文件的（Google 服务账号）。 */
export const fileNote = (own) => (!own ? '' : own.boxed
  ? t('凭据仅供你本人使用，并加密保存。管理员在技术上可读取服务器中的文件，并可查看你使用自己凭据的总用量，但看不到凭据内容与明细。')
  : t('凭据仅供你本人使用，并加密保存。此服务器未隔离各成员，管理员和可使用命令行的成员在技术上可读取服务器中的文件。'));
/** 服务端给的原因去掉句末的标点，好接进别的句子里。 */
export const bareText = (s) => tr(s || '').replace(/[。.]$/, '');
/** 服主停用了成员自己的 Key：都留着，重新启用就恢复。 */
export const closedNote = (own) => t('{why}。已添加的服务暂停使用，重新启用后恢复。', { why: bareText(own?.text) });
