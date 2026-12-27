// 直播轮挂在一份过期的历史后面时，把中间缺的几轮并进去。不碰视图，便于单测。
// 只补不删：取回来的记录可能比屏上旧（请求在路上时又收了一轮），屏上有、记录里没有的轮一律留着，
// 真正的取舍等收轮后的整份对账。

// 按轮分组：一条用户消息 + 它后面直到下一条用户消息之前的内容。开头可能有一组没有用户消息（记录只回最近若干条）。
function turnsOf(list) {
  const out = [];
  for (const m of list) {
    if (m.role === 'user' || !out.length) out.push({ user: m.role === 'user' ? m : null, body: m.role === 'user' ? [] : [m] });
    else out[out.length - 1].body.push(m);
  }
  return out;
}

// have = 屏上当前这一轮之前的消息；next = 记录里这一轮开跑之前的消息。
// fp：消息指纹；busy(m)：这条里还有任务在跑，它的进度帧认的是屏上这个对象，不能换；
// lastOpen：当前这一轮没有自己的用户消息，记录会把它的内容并进上一轮的回答，所以最后一轮的正文不能用。
// 返回合并后的消息列表（没动的沿用 have 里的原对象）；null = 不用动。
export function mergeTurns(have, next, { fp, busy = () => false, lastOpen = false }) {
  const H = turnsOf(have), N = turnsOf(next).filter((t) => t.user);
  if (!N.length) return null;
  const bodyFp = (t) => t.body.map(fp).join('\n');
  const hf = H.map(bodyFp), nf = N.map(bodyFp);
  const hu = H.map((t) => (t.user ? fp(t.user) : '')), nu = N.map((t) => fp(t.user));
  // 用户消息认 uuid，有一边没有才比文字；「继续」这类重复的话靠回答是否一致区分，所以回答也一样的配对分更高
  const score = (i, j) => {
    const a = H[i].user, b = N[j].user;
    if (!a) return 0;
    if (a.uuid && b.uuid) return a.uuid === b.uuid ? 3 : 0;
    return hu[i] !== nu[j] ? 0 : hf[i] === nf[j] ? 3 : 1;
  };
  const best = Array.from({ length: H.length + 1 }, () => new Array(N.length + 1).fill(0));
  for (let i = H.length - 1; i >= 0; i--) for (let j = N.length - 1; j >= 0; j--) {
    const s = score(i, j);
    best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s ? s + best[i + 1][j + 1] : 0);
  }
  const out = [];
  let i = 0, j = 0, changed = false;
  const put = (t) => { if (t.user) out.push(t.user); out.push(...t.body); };
  while (i < H.length || j < N.length) {
    const s = i < H.length && j < N.length ? score(i, j) : 0;
    if (s && best[i][j] === s + best[i + 1][j + 1]) {
      // 同一轮：记录里的更完整（缓存停在半截）才换正文，反过来就是记录取早了
      const fuller = nf[j].length > hf[i].length && !(lastOpen && j === N.length - 1) && !H[i].body.some(busy);
      if (fuller) { out.push(H[i].user, ...N[j].body); changed = true; } else put(H[i]);
      i++; j++;
    } else if (i < H.length && (j >= N.length || best[i][j] === best[i + 1][j])) put(H[i++]);
    else {
      // 缺的恰是最后一轮、正文又混着当前轮的内容：先只补用户消息，正文留给收轮后的对账
      if (lastOpen && j === N.length - 1) out.push(N[j].user); else put(N[j]);
      j++; changed = true;
    }
  }
  return changed ? out : null;
}

// 从记录里切出「当前这一轮开跑之前」的部分。from = 开跑时刻；user = 屏上当前这一轮的用户气泡（没有就是 null）。
// 停着的进程接住别的会话发来的消息时，那条记录先落盘、轮后开，时刻早于 from：尾部没有回答、又和当前气泡是同一条的，算当前轮的。
export function beforeTurn(raw, from, user) {
  const out = raw.filter((x) => !x.ts || x.ts < from);
  const z = out[out.length - 1];
  if (z && user && z.role === 'user' && z.ts > from - 60_000
    && (z.uuid && user.uuid ? z.uuid === user.uuid : (z.text || '') === (user.text || ''))) out.pop();
  return out;
}
