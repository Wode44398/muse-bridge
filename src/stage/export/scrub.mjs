// 脱敏：导出的剧本、素材里所有字符串过一遍规则，记下每条规则替换了几处、举几个上下文例子，写成替换清单给人审。
// 规则只增不漏：宁可多换一个无害的词，也别把真实路径、邮箱、令牌、私有域名带进片子。

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * paths：[{ from, to, why }] 绝对路径前缀（反斜杠 / 正斜杠 / JSON 转义后的写法都认，不分大小写）。
 * words：[{ from, to, why }] 需要换掉的词（用户名、成员名、私有项目名）。
 */
export function makeScrubber({ paths = [], words = [] } = {}) {
  const rules = [];
  for (const p of paths) {
    if (!p.from) continue;
    const variants = new Set([p.from, p.from.replace(/\\/g, '/'), p.from.replace(/\\/g, '\\\\')]);
    for (const v of variants) rules.push({ why: p.why || '路径', re: new RegExp(esc(v), 'gi'), to: v.includes('/') && !v.includes('\\') ? p.to.replace(/\\/g, '/') : v.includes('\\\\') ? p.to.replace(/\\/g, '\\\\') : p.to });
  }
  rules.push(
    { why: '邮箱', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, to: 'demo@example.com' },
    { why: '令牌 / 密钥', re: /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, to: '[已脱敏]' },
    { why: '私有域名', re: /\b(?:[a-z0-9-]+\.)*(?:example\.ai|workers\.dev|trycloudflare\.com|ngrok(?:-free)?\.app)\b/gi, to: 'example.com' },
    { why: 'IP 地址', re: /\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(?:\d{1,3}\.){3}\d{1,3}\b/g, to: '203.0.113.10' },
  );
  for (const w of words) if (w.from) rules.push({ why: w.why || '名称', re: new RegExp(esc(w.from), 'gi'), to: w.to });

  const stats = rules.map((r) => ({ why: r.why, pattern: r.re.source, to: r.to, count: 0, examples: [] }));

  function str(s) {
    if (typeof s !== 'string' || !s) return s;
    let out = s;
    rules.forEach((r, i) => {
      out = out.replace(r.re, (m, ...rest) => {
        const off = rest[rest.length - 2];
        const st = stats[i];
        st.count++;
        if (st.examples.length < 3) st.examples.push(out.slice(Math.max(0, off - 24), off).replace(/\s+/g, ' ') + '【' + m + ' → ' + r.to + '】' + out.slice(off + m.length, off + m.length + 24).replace(/\s+/g, ' '));
        return r.to;
      });
    });
    return out;
  }
  function deep(v) {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[str(k)] = deep(x); return o; }
    return v;
  }
  return { str, deep, stats: () => stats.filter((s) => s.count > 0), allRules: () => stats };
}
