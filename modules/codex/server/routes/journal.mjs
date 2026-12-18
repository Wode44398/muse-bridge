import { readJsonBody, replyJson, replyError } from './common.mjs';
import { queryJournal } from '../journal/query.mjs';
import { projectGit } from '../journal/git.mjs';

export function registerJournal(router, codexCtx, homeOfSession) {
  for (const kind of ['history','git']) {
    router.on('POST','/api/codex/journal/'+kind, async (req,res) => {
      const ctx = codexCtx(req,res);
      if (!ctx) return;
      const body = await readJsonBody(req,res);
      if (!body) return;
      try {
        const data = kind === 'git' ? await projectGit(ctx, body)
          : await queryJournal(ctx, body, homeOfSession, () => res.destroyed);
        if (!res.destroyed) replyJson(res,200,data);
      } catch (e) {
        replyError(res, e.status ? e : new Error('无法读取项目记录'));
      }
    });
  }
}
