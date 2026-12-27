// 分页扇上有哪几家：根页（手机）和首页（宽屏）共用。出现哪几家和左栏同一份判断，数由 state/arches.svelte.js 给。
import { manifest } from '../context.svelte.js';
import { bayOf } from '../state/arches.svelte.js';
import { rowsOf, topPages } from './rows.svelte.js';

/** 分页一组的几页 → Fan 的 items，多带一个 loc */
export const bays = () => topPages(manifest.groups.find((g) => g.id === 'agents')).flatMap((p) => rowsOf(p).map((r) => ({ id: p.mark || p.id, name: r.label, loc: r.loc, ...bayOf(p.mark || '') })));
