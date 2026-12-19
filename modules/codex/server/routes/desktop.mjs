import { adminCtxOf, readJsonBody, replyJson, replyError } from './common.mjs';
import { serialize, view, configure, sync } from '../desktop/sync.mjs';

export function registerDesktopRoutes(router, identify) {
  const admin = adminCtxOf(identify);
  const root = '/api/codex/settings/desktop';
  function route(method, suffix, handler) {
    router.on(method, root + suffix, async (req,res) => {
      const ctx = admin(req,res);
      if (!ctx) return;
      const body = method === 'GET' ? {} : await readJsonBody(req,res);
      if (!body) return;
      try { replyJson(res,200,await serialize(() => handler(ctx,body))); }
      catch (e) { replyError(res,e); }
    });
  }
  route('GET','',ctx => view(ctx,false));
  route('GET','/scan',ctx => view(ctx,true));
  route('POST','',(ctx,body) => configure(ctx,body.enabled));
  route('POST','/import',(ctx,body) => {
    if (!Array.isArray(body.ids) || !body.ids.length) throw Object.assign(new Error('请选择要导入的内容'),{status:400});
    return sync(ctx,body.ids);
  });
}
