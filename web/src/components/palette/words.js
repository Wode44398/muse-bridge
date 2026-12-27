// 范围的名字与输入框里的提示（电脑面板与手机面板共用；函数：换语言后现取）
import { t } from '../../lib/i18n.js';
export const NAME = { all: () => t('全部'), cmd: () => t('命令'), ses: () => t('会话'), file: () => t('文件'), set: () => t('设置'), help: () => t('手册') };
export const HINT = { all: () => t('搜索或输入请求'), cmd: () => t('搜索命令'), ses: () => t('搜索会话的标题与内容'), file: () => t('搜索工作空间中的文件'), set: () => t('搜索设置项'), help: () => t('搜索手册') };
