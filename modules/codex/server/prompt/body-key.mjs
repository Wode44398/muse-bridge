// 正文的指纹：载着的线程带的是不是这一轮要的那份。没带正文（undefined）是 null，和「正文为空」不是一回事。
import { createHash } from 'node:crypto';
export const bodyKey = (text) => (typeof text === 'string' ? createHash('sha1').update(text).digest('hex') : null);
