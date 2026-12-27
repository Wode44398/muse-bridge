// 代发草稿：按（成员、会话）分开存，避免写给甲的内容留在乙的输入框里。

// 用账号 id 当键：登录名可以修改，也可能被别的账号重新使用。没有 id 的老账号只能用名字。
export const memberKey = (u) => (u.name === 'admin' ? 'admin' : 'u:' + (u.id || u.name));

export function createDrafts() {
  const byMember = new Map();   // 成员键 → Map(会话 id 或 '' → 草稿)
  const lastLeft = new Map();   // 成员键 → 最后离开的会话
  return {
    put(member, sid, text) {
      const id = sid || '';
      lastLeft.set(member, id);
      if (!byMember.has(member)) byMember.set(member, new Map());
      if (String(text || '').trim()) byMember.get(member).set(id, text);
      else byMember.get(member).delete(id);
    },
    // 取出即移除：此后以输入框为准，发送后不会再冒出旧草稿
    take(member, sid) {
      const m = byMember.get(member);
      const text = m?.get(sid || '') || '';
      m?.delete(sid || '');
      return text;
    },
    // 切回某成员时回到哪个会话：离开时那里留有草稿才回去，否则停在新会话
    resume(member) {
      const id = lastLeft.get(member);
      return id && byMember.get(member)?.has(id) ? id : null;
    },
  };
}
